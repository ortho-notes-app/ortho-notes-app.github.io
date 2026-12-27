# Ortho Notes Link（完成版）

一般歯科の先生（担当医）が矯正の相談資料を出し、監修医が診断・指導し、院長が状況を見るためのWebアプリ。
URL: https://ortho-notes-app.github.io/link/ （デモは /link-demo/、データはブラウザ内だけ）

## 構成
| ファイル | 役割 |
|---|---|
| `index.html` | 画面。`tools/mklink.py` で `link-demo/index.html` から作る（保存・役まわりだけ差し替え）。画面の変更はデモ側に入れてから再生成する |
| `core.js` | 暗号化・同期・ログイン・医院とメンバー管理・合言葉 |
| `fb.js` | Firebaseとのつなぎ（`window.BE`）。SDKは `vendor/`（firebase 12.11.0、npmの公式パッケージから取り出し、整合性を確認済み） |
| `mock.js` | テスト用の偽サーバー。`?mock=sup|tanaka|suzuki|dir|new` のときだけ動く |
| `config.js` | Firebaseの設定（firebaseConfig） |
| `firebase/` | セキュリティルール、索引、Storageのcors設定 |

## データの置き方（Firebase、東京リージョン）
- `users/{uid}`：`{clinics:{cid:医院名}}`
- `invites/{email}` と `clinics/{cid}/invites/{email}`：招待（`cid, clinicName, role, name`）
- `clinics/{cid}`：`{name, owner, kw}`。`kw` は合言葉で包んだ医院の鍵（PBKDF2-SHA256 60万回 → AES-GCM で wrap）
- `clinics/{cid}/members/{uid}`：`{role: sup|den|dir, name, email}`
- `clinics/{cid}/cases/{id}`：`{den, enc, u, del?}`。`enc` は症例JSONの暗号文（AADに `cases/{id}`）
- `clinics/{cid}/msgs/{id}`：`{case, den, by, enc, u}`（`enc` は `{c:症例ID, m:メッセージ}`）
- `clinics/{cid}/reads/{症例ID}__{key}`：`{case, den, key, t, u}`（既読）
- `clinics/{cid}/fin/{症例ID}`：`{den, sum, off, u}`。売上・報酬の表。`sum`（患者名・日付・方針の治療費）は担当医・監修医が書き、`off`（治療費・検査代の手直し、メモ）は事務・監修医が書く。どちらも**事務用の鍵Kf**で暗号化
- 医院の設定 `kfK`（KfをKで暗号化）・`kfOff`（Kfを事務用の合言葉で包む）・`finSet`（検査代・歩合）。事務はKを持たないので症例の中身は開けない
- Storage `clinics/{cid}/files/{症例ID}/{fid}`：写真・PDFの暗号文（先頭1バイト＝MIMEの長さ、MIME、本体 をまとめて暗号化。AADに参照文字列）
- 症例・メッセージの中の画像は `f:{症例ID}/{fid}` という参照に置きかえて保存。画面に出すときは `innerHTML` の差し込みで復号して blob URL にする

## 同期
- 端末内（IndexedDB `onlink`）に暗号文の控えを持ち、`u > 最後に受け取った時刻 − 2分` の差分だけ受け取る（読み取り回数を減らす）
- 担当医は `den == 自分` で絞る（索引 `den + u` が必要。無ければ全件で受け取る）
- 保存は `save()`→症例ごとにJSONを比べて変わったものだけ暗号化して送る。同時に編集された場合は、id付き配列を合わせる（`mergeDeep`）
- ログアウトで、その端末の鍵・控え・写真キャッシュを消す

## 決めたこと（2026/12）
- Firebase（東京）、持ち主はユーザー本人のGoogleアカウント。将来ほかの医院にも広げられるよう医院ごとに分ける
- ログイン：Google＋メールリンク（パスワードなし）
- 3Dスキャン（STL）は扱わない。終わった症例は削除せず保管し続ける
- 無料枠に収めるため、写真は端末で縮小（長辺1600px程度）してから保存
- 新しい医院を作れるのは `firestore.rules` の `isCreator()` に書いたアカウント（hy814899@gmail.com）だけ

## 役割
- sup 監修医／den 担当医／dir 院長（全症例を閲覧、自分の症例は担当医と同じく相談できる）／off 事務（売上・報酬の画面だけ）

## これから
- アプリを閉じていても届く通知（FCM＋Cloud Functions）
- メンバーを外したときの鍵の入れ替え（いまは合言葉変更のみ）
- Ortho Notes本体からの診断資料の取り込み
- 年1回のまとめてダウンロード（暗号化バックアップ）
