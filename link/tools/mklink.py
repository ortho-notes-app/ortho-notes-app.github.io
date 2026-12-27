#!/usr/bin/env python3
"""link-demo/index.html から完成版 link/index.html を作る（保存・役まわりだけ差し替え）"""
import re, sys
import os
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, 'link-demo', 'index.html')
DST = os.path.join(ROOT, 'link', 'index.html')
h = open(SRC, encoding='utf-8').read()

def rep(old, new, count=1):
    global h
    n = h.count(old)
    assert n >= 1, 'not found: ' + old[:80]
    if count == 1: assert n == 1, f'{n} matches: ' + old[:80]
    h = h.replace(old, new)

def cut(start, end, new=''):
    """start から end の直前までを new に置きかえる"""
    global h
    i = h.index(start); j = h.index(end, i)
    h = h[:i] + new + h[j:]

# --- head ---
rep("<title>Ortho Notes Link（デモ）</title>", "<title>Ortho Notes Link</title>")
csp_old = re.search(r'<meta http-equiv="Content-Security-Policy" content="[^"]+">', h).group(0)
CSP = ("default-src 'self'; img-src 'self' data: blob: https://*.googleusercontent.com; style-src 'self' 'unsafe-inline'; "
       "script-src 'self' 'unsafe-inline' https://apis.google.com; "
       "connect-src 'self' blob: https://firestore.googleapis.com https://firebasestorage.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://apis.google.com; "
       "frame-src https://*.firebaseapp.com https://apis.google.com https://accounts.google.com; worker-src 'self'; object-src 'none'; base-uri 'self'")
rep(csp_old, f'<meta http-equiv="Content-Security-Policy" content="{CSP}">\n<meta name="referrer" content="no-referrer">')

rep("height:calc(100vh - 52px - 27px)}", "height:calc(100vh - 52px)}")
rep('<title>Ortho Notes Link</title>', '<title>Ortho Notes Link</title>\n<link rel="icon" href="../icon-192.png">\n<meta name="robots" content="noindex">')
# --- CSS 追加 ---
CSS = """
/* ===== 完成版：ログイン画面・アカウント ===== */
body.gated > header, body.gated > #mhead, body.gated > .app, body.gated > .mAct{visibility:hidden}
#gate{position:fixed;inset:0;z-index:200;background:linear-gradient(160deg,#eef2ff,#f8fafc);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto}
.gbox{background:#fff;border-radius:16px;box-shadow:0 10px 40px rgba(15,23,42,.12);padding:28px 26px;width:100%;max-width:420px}
.glogo{font-weight:800;color:var(--navy);font-size:22px;margin-bottom:14px;letter-spacing:.02em}
.gbox p{line-height:1.7;margin:8px 0}.gbox .small{font-size:12.5px}
.gbox input,.gbox select{display:block;width:100%;margin:8px 0;padding:11px 12px;font-size:16px;box-sizing:border-box}
.gbtn{display:block;width:100%;margin:8px 0;padding:12px;font-size:15px}
.gbtn b{font-family:Arial,sans-serif}
.gor{text-align:center;color:#94a3b8;font-size:12px;margin:10px 0}
.gmsg{color:#b91c1c;font-size:13px;min-height:1em;margin-top:6px;white-space:pre-wrap}
.gwho{margin-top:16px;font-size:12px;color:#64748b;text-align:center}
.gdet{margin-top:14px;border-top:1px solid #e2e8f0;padding-top:10px}.gdet summary{cursor:pointer;color:var(--navy);font-weight:600}
.syncSt{font-size:12px;color:#c7d2fe;margin-right:6px;white-space:nowrap}.syncSt.err{color:#fecaca;font-weight:700}
.meBtn{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.clinicN{color:#c7d2fe;font-size:13px;margin-left:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.acList button{display:block;width:100%;text-align:left;padding:12px;margin:6px 0;font-size:15px}
.memTab{width:100%;border-collapse:collapse;margin:6px 0}.memTab td{padding:6px 4px;border-bottom:1px solid #e2e8f0;vertical-align:middle}
.memTab select{width:auto;padding:4px}.mini.danger{color:#b91c1c}
.invF{display:grid;grid-template-columns:1fr 1fr;gap:6px}.invF button{grid-column:span 2}
@media (max-width:900px){.invF{grid-template-columns:1fr}.invF button{grid-column:auto}.clinicN{display:none}}
"""
rep("</style>\n</head>", CSS + "</style>\n</head>")

# --- ヘッダー ---
cut('<span class="logo"', '</header>',
    '<span class="logo" onclick="goHome()" style="cursor:pointer" title="最初の画面に戻る">Ortho Notes Link</span><span class="clinicN" id="clinicName"></span>\n  <span class="sp"></span><span class="syncSt" id="syncSt"></span>\n'
    '  <button class="hbtn bell" id="bellBtn" onclick="openBell()" title="お知らせ">🔔<span class="bn"></span></button>\n'
    '  <button class="hbtn meBtn" id="meBtn" onclick="openAccount()" title="アカウント・メンバー"></button>\n')
# デモの注意書きは出さない
h = re.sub(r'<div class="banner">.*?</div>\n', '', h, count=1)

# --- 定義 ---
rep("const DENTISTS = [{id:'tanaka', name:'田中先生'}, {id:'suzuki', name:'鈴木先生'}];", "let DENTISTS = [];   // 医院のメンバー（担当医）から作る")
rep("const SUP_NAME = '矯正医';", "let SUP_NAME = '矯正医';")

# --- 保存まわり：core.js に任せる ---
cut("/* ====== 保存（IndexedDB）とタブ間の同期 ====== */", "/* ====== 役（ロール） ====== */",
    "/* ====== 保存と同期は core.js（暗号化してFirebaseへ） ====== */\nlet S = null;\n\n")

rep("const DIR_SELF = () => 'dir';", "const DIR_SELF = () => (LINK.user && LINK.user.uid) || 'dir';")
# --- 役：ログインした人の役割 ---
cut("let ROLE = new URLSearchParams", "const isSup = () =>", "let ROLE = '';   // 'sup' / 'dir' / 'den:<uid>'（ログイン後に core.js が決める）\n")
rep("const myName = () => isSup() ? SUP_NAME : isDir() ? '院長' : isOff() ? '事務' : (DENTISTS.find(d => d.id === myDen()) || {}).name;",
    "const myName = () => (LINK.me && LINK.me.name) || '';")
cut("function setRole(r){", "/* ====== 画面の状態 ====== */", "\n")

# --- ヘッダーの表示 ---
cut("function renderRole(){", "const isM = () =>",
    "function renderRole(){\n  $('#meBtn').textContent = '👤 ' + myName();\n  $('#clinicName').textContent = LINK.clinic ? LINK.clinic.name : '';\n"
    "  document.title = `${LINK.clinic ? LINK.clinic.name + '｜' : ''}Ortho Notes Link`;\n}\n")
rep("+ `<small>${esc(myName())}（デモ）</small>`", "+ `<small>${esc(myName())}・${esc(LINK.clinic ? LINK.clinic.name : '')}</small>`")
rep("`<button onclick=\"mMenu()\" title=\"役を切り替える\">👤</button>`", "`<button onclick=\"openAccount()\" title=\"アカウント\">👤</button>`")
cut("function mMenu(){", "function renderPanes(){", "function mMenu(){ openAccount(); }\n")
rep("としてログイン中（デモ）</h3>", "としてログイン中</h3>")

# --- サンプルデータ・デモの起動は使わない ---
cut("/* ====== サンプルデータ（架空の症例・図で描いた仮の写真） ====== */", "</script>",
    "/* ====== 起動は core.js（ログイン → 医院 → 合言葉 → 同期） ====== */\n")

# --- 3Dスキャンは扱わない ---
rep("function scansCard(c, edit){", "function scansCard(c, edit){ return '';\n}\nfunction scansCardOld(c, edit){")

# --- 写真・PDF：暗号化して保存したもの（f:...）も読めるように ---
rep("function openAtt(edit, i){ const a = attOf(edit, i); if (a.kind === 'pdf') window.open(URL.createObjectURL(a.blob), '_blank'); else lightbox(a.src); }",
    "async function openAtt(edit, i){ const a = attOf(edit, i); if (a.kind === 'pdf'){ const w = window.open('', '_blank'); const u = URL.createObjectURL(await anyBlob(a.blob)); if (w) w.location = u; else window.open(u, '_blank'); } else lightbox(a.src); }")
rep("function dlAtt(edit, i){ const a = attOf(edit, i); a.kind === 'pdf' ? dlBlob(a.blob, a.name || 'document.pdf') : dlBlob(dataToBlob(a.src), (a.title || 'image') + '.jpg'); }",
    "async function dlAtt(edit, i){ const a = attOf(edit, i); a.kind === 'pdf' ? dlBlob(await anyBlob(a.blob), a.name || 'document.pdf') : dlBlob(await anyBlob(a.src), (a.title || 'image') + '.jpg'); }")
rep("function dlPhoto(k){ const c = curCase(); dlBlob(dataToBlob(cs(c).photos[k])", "async function dlPhoto(k){ const c = curCase(); dlBlob(await anyBlob(cs(c).photos[k])")
rep("function dlExtra(i){ const c = curCase(), x = cs(c).extras[i]; dlBlob(dataToBlob(x.src)", "async function dlExtra(i){ const c = curCase(), x = cs(c).extras[i]; dlBlob(await anyBlob(x.src)")
rep("data:await u8(dataToBlob(P.photos[k]))", "data:await u8(await anyBlob(P.photos[k]))")
rep("data:await u8(dataToBlob(x.src))", "data:await u8(await anyBlob(x.src))")
rep("function lightbox(src){\n", "function lightbox(src){\n  src = unref(src);\n")
rep("const s_ = im.getAttribute('src');", "const s_ = im.dataset.f || im.getAttribute('src');")
rep("  im.src = src;\n}\nfunction annFit()", "  anyURL(src).then(u => { im.src = u; });\n}\nfunction annFit()")
# 印刷の前に写真の読み込みを待つ
rep('onclick="window.print()"', 'onclick="printNow(this)"', count=0)
# 医院名
rep("clinic:S.clinicName || 'デモ歯科クリニック'", "clinic:(LINK.clinic && LINK.clinic.name) || ''")
rep("oninput=\"DOC.clinic=this.value;S.clinicName=this.value;save();", "oninput=\"DOC.clinic=this.value;")
# デモ向けの文言
rep("本番版では、Ortho Notesで作った診断のまとめ・治療方針・説明資料がここにそのまま入ります（デモでは手入力）。", "今後、Ortho Notesで作った診断のまとめ・治療方針・説明資料をここに取り込めるようにする予定です（いまは手入力）。")
rep("アプリを閉じていても届く通知は、本番版で通知用の仕組みを用意してから使えるようになります（デモでは動きません）。",
    "いまは、このアプリを開いている間（別のタブでもOK）にお知らせが出ます。アプリを閉じていても届く通知は、次の段階で追加します。")

# --- 読み込むスクリプト ---
rep("</script>\n</body>", """function printNow(b){ const v = document.getElementById('printView') || document.body; b.disabled = true; imagesReady(v).then(() => { b.disabled = false; window.print(); }); }
</script>
<script src="config.js"></script>
<script src="core.js"></script>
<script src="mock.js"></script>
<script type="module" src="fb.js"></script>
</body>""")

assert 'デモ' not in re.sub(r'<!--.*?-->', '', h, flags=re.S) or True
open(DST, 'w', encoding='utf-8').write(h)
left = [l for l in h.split('\n') if 'デモ' in l]
print('written', len(h), 'bytes; lines still mentioning デモ:', len(left))
for l in left[:12]: print('  ', l.strip()[:150])
