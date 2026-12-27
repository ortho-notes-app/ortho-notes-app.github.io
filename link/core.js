'use strict';
/* =====================================================================
   Ortho Notes Link（完成版）：暗号化・同期・ログイン・医院とメンバー
   - 患者の情報と写真は、端末の中で医院ごとの鍵（AES-GCM 256bit）で暗号化してから送る。
     サーバー（Firebase）には暗号文しか置かない。
   - 医院の鍵は「合言葉」から作った鍵で包んで医院の設定に置く。合言葉はサーバーに送らない。
   - 画面側（index.html）は、これまでどおり S（症例・メッセージ・既読）を読み書きして save() を呼ぶだけ。
   ===================================================================== */
const LINK = {user:null, cid:null, clinic:null, K:null, Kf:null, me:null, members:{}, docs:null, sent:{cases:{}, msgs:{}, reads:{}}, unsub:[], clinics:{}};
const PIX = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const te = new TextEncoder(), td = new TextDecoder();
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const longId = () => Array.from(rnd(12), x => x.toString(36).padStart(2, '0')).join('').slice(0, 20);
const ROLE_NAME = {sup:'監修医', den:'担当医', dir:'院長', off:'事務'};

/* ---------- 端末内の保管（鍵・暗号文のキャッシュ） ---------- */
let LDB = null;
function ldbOpen(){ return new Promise((res, rej) => { const r = indexedDB.open('onlink', 1); r.onupgradeneeded = () => ['kv', 'keys', 'files'].forEach(n => r.result.createObjectStore(n)); r.onsuccess = () => res(LDB = r.result); r.onerror = () => rej(r.error); }); }
function lget(st, k){ return new Promise(res => { try { const q = LDB.transaction(st).objectStore(st).get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); } catch(e){ res(null); } }); }
function lput(st, k, v){ return new Promise(res => { try { const tx = LDB.transaction(st, 'readwrite'); tx.objectStore(st).put(v, k); tx.oncomplete = () => res(); tx.onerror = () => res(); } catch(e){ res(); } }); }
function lclear(st, prefix){ return new Promise(res => { try { const tx = LDB.transaction(st, 'readwrite'), os = tx.objectStore(st), r = os.openCursor(); r.onsuccess = () => { const c = r.result; if (c){ if (String(c.key).startsWith(prefix)) c.delete(); c.continue(); } }; tx.oncomplete = () => res(); tx.onerror = () => res(); } catch(e){ res(); } }); }

/* ---------- 暗号 ---------- */
async function kekFrom(pass, salt, it){
  const base = await crypto.subtle.importKey('raw', te.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2', hash:'SHA-256', salt, iterations:it}, base, {name:'AES-GCM', length:256}, false, ['wrapKey', 'unwrapKey']);
}
async function wrapWith(pass, K){ const salt = rnd(16), iv = rnd(12), it = 600000, kek = await kekFrom(pass, salt, it); const w = new Uint8Array(await crypto.subtle.wrapKey('raw', K, kek, {name:'AES-GCM', iv})); return {v:1, salt:b64(salt), iv:b64(iv), it, w:b64(w)}; }
async function openKey(pass, kw, extractable){ const kek = await kekFrom(pass, unb64(kw.salt), kw.it); return crypto.subtle.unwrapKey('raw', unb64(kw.w), kek, {name:'AES-GCM', iv:unb64(kw.iv)}, {name:'AES-GCM'}, !!extractable, ['encrypt', 'decrypt']); }
async function newClinicKey(pass){ const K = await crypto.subtle.generateKey({name:'AES-GCM', length:256}, true, ['encrypt', 'decrypt']); const kw = await wrapWith(pass, K); return {kw, K:await openKey(pass, kw, false)}; }
async function encBytes(u, aad, key){ const iv = rnd(12), p = {name:'AES-GCM', iv}; if (aad) p.additionalData = te.encode(aad); const ct = new Uint8Array(await crypto.subtle.encrypt(p, key || LINK.K, u)); const o = new Uint8Array(12 + ct.length); o.set(iv); o.set(ct, 12); return o; }
async function decBytes(u, aad, key){ const p = {name:'AES-GCM', iv:u.subarray(0, 12)}; if (aad) p.additionalData = te.encode(aad); return new Uint8Array(await crypto.subtle.decrypt(p, key || LINK.K, u.subarray(12))); }
const encJSON = async (o, aad, key) => b64(await encBytes(te.encode(JSON.stringify(o)), aad, key));
const decJSON = async (s, aad, key) => JSON.parse(td.decode(await decBytes(unb64(s), aad, key)));

/* 事務用の鍵（Kf）：売上・報酬の表だけを暗号化する別の鍵。治療の中身（K）とは分けてあり、事務の方はKfしか持たない。
   医院の鍵Kで包んだもの（kfK）と、事務用の合言葉で包んだもの（kfOff）を医院の設定に置く。 */
const importKf = raw => crypto.subtle.importKey('raw', raw, {name:'AES-GCM'}, false, ['encrypt', 'decrypt']);
async function kekEnc(pass, salt, it){ const base = await crypto.subtle.importKey('raw', te.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']); return crypto.subtle.deriveKey({name:'PBKDF2', hash:'SHA-256', salt, iterations:it}, base, {name:'AES-GCM', length:256}, false, ['encrypt', 'decrypt']); }
async function ensureKf(){
  const cl = LINK.clinic;
  if (cl.kfK){ try { LINK.Kf = await importKf(await decBytes(unb64(cl.kfK), 'kf')); } catch(e){ console.warn('事務用の鍵を開けませんでした', e); } return; }
  if (isSup()){ const raw = rnd(32), kfK = b64(await encBytes(raw, 'kf')); await BE.set(`clinics/${LINK.cid}`, {kfK}, true); cl.kfK = kfK; LINK.Kf = await importKf(raw); }
}
async function setOffPass(pass){
  const raw = await decBytes(unb64(LINK.clinic.kfK), 'kf'), salt = rnd(16), iv = rnd(12), it = 600000, kek = await kekEnc(pass, salt, it);
  const w = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, kek, raw)), kfOff = {v:1, salt:b64(salt), iv:b64(iv), it, w:b64(w)};
  await BE.set(`clinics/${LINK.cid}`, {kfOff}, true); LINK.clinic.kfOff = kfOff;
}
async function openKfOff(pass, kw){ const kek = await kekEnc(pass, unb64(kw.salt), kw.it); return importKf(new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM', iv:unb64(kw.iv)}, kek, unb64(kw.w)))); }
const passOK = p => p.length >= 10;

/* ---------- 写真・PDF：暗号化してStorageへ。症例の中には "f:症例ID/ファイルID" だけを書く ---------- */
const REF = new Map(), URL2REF = new Map(), PEND = new Map();
let DATA2REF = new Map();
const refPath = ref => { const [c, f] = ref.slice(2).split('/'); return `clinics/${LINK.cid}/files/${c}/${f}`; };
const fkey = ref => LINK.cid + '/' + ref;
async function refBlob(ref){
  let enc = await lget('files', fkey(ref));
  if (!enc){ enc = await BE.download(refPath(ref)); lput('files', fkey(ref), enc); }
  const u = await decBytes(enc, ref), ml = u[0];
  return new Blob([u.subarray(1 + ml)], {type:td.decode(u.subarray(1, 1 + ml))});
}
function refURL(ref){
  if (REF.has(ref)) return Promise.resolve(REF.get(ref));
  if (!PEND.has(ref)) PEND.set(ref, refBlob(ref).then(b => { const u = URL.createObjectURL(b); REF.set(ref, u); URL2REF.set(u, ref); PEND.delete(ref); return u; })
    .catch(e => { PEND.delete(ref); console.warn('写真を読み込めませんでした', ref, e); return null; }));
  return PEND.get(ref);
}
const unref = v => (typeof v === 'string' && URL2REF.get(v)) || v;
async function anyBlob(v){
  if (v instanceof Blob) return v;
  v = unref(v);
  if (typeof v !== 'string') return new Blob([]);
  if (v.startsWith('f:')) return refBlob(v);
  if (v.startsWith('data:')) return dataToBlob(v);
  return (await fetch(v)).blob();
}
async function anyURL(v){ v = unref(v); if (typeof v === 'string' && v.startsWith('f:')) return await refURL(v) || PIX; if (v instanceof Blob) return URL.createObjectURL(v); return v; }
async function putFile(caseId, v){
  const blob = v instanceof Blob ? v : dataToBlob(v);
  const mime = te.encode(blob.type || 'application/octet-stream'), body = new Uint8Array(await blob.arrayBuffer());
  const u = new Uint8Array(1 + mime.length + body.length); u[0] = mime.length; u.set(mime, 1); u.set(body, 1 + mime.length);
  const ref = `f:${caseId}/${longId()}`, enc = await encBytes(u, ref);
  await BE.upload(refPath(ref), enc); await lput('files', fkey(ref), enc);
  const url = URL.createObjectURL(blob); REF.set(ref, url); URL2REF.set(url, ref);
  return ref;
}
async function ext1(v, caseId){
  if (typeof v === 'string'){
    if (v.length > 1500 && v.startsWith('data:')){ if (!DATA2REF.has(v)) DATA2REF.set(v, await putFile(caseId, v)); return DATA2REF.get(v); }
    if (v.startsWith('blob:') && URL2REF.has(v)) return URL2REF.get(v);
    return v;
  }
  if (v instanceof Blob){ if (!DATA2REF.has(v)) DATA2REF.set(v, await putFile(caseId, v)); return DATA2REF.get(v); }
  if (v && typeof v === 'object') await extern(v, caseId);
  return v;
}
async function extern(o, caseId){
  if (Array.isArray(o)){ for (let i = 0; i < o.length; i++) o[i] = await ext1(o[i], caseId); }
  else if (o && typeof o === 'object'){ for (const k of Object.keys(o)) o[k] = await ext1(o[k], caseId); }
}

/* 画面に "f:..." の画像が入ったら、暗号を解いてから表示する（画面側のコードは書き換えずに済む） */
(function(){
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  const rw = h => h.replace(/src="(f:[^"]+)"/g, (m, r) => `src="${REF.get(r) || PIX}" data-f="${r}"`);
  Object.defineProperty(Element.prototype, 'innerHTML', {configurable:true, get(){ return d.get.call(this); }, set(v){
    const has = typeof v === 'string' && v.includes('src="f:'); d.set.call(this, has ? rw(v) : v); if (has) hydrate(this); }});
  const o = Object.getOwnPropertyDescriptor(Element.prototype, 'outerHTML');
  Object.defineProperty(Element.prototype, 'outerHTML', {configurable:true, get(){ return o.get.call(this); }, set(v){
    const has = typeof v === 'string' && v.includes('src="f:'), p = this.parentNode; o.set.call(this, has ? rw(v) : v); if (has && p) hydrate(p); }});
})();
function hydrate(root){ root.querySelectorAll('img[data-f]').forEach(im => { if (im.getAttribute('src') !== PIX) return; refURL(im.dataset.f).then(u => { if (u && im.dataset.f && im.getAttribute('src') === PIX) im.src = u; }); }); }
async function imagesReady(root){ const ims = [...(root || document).querySelectorAll('img[data-f]')]; await Promise.all(ims.map(im => refURL(im.dataset.f).then(u => { if (u) im.src = u; }))); await Promise.all(ims.map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; }))); }

/* ---------- 同期 ---------- */
const COL = k => `clinics/${LINK.cid}/${k}`;
const dkey = () => `docs:${LINK.cid}:${LINK.user.uid}`;
let docsT = null;
function persistDocs(){ clearTimeout(docsT); docsT = setTimeout(() => lput('kv', dkey(), LINK.docs), 800); }
function emptyS(){ return {v:3, cases:[], msgs:{}, read:{}, deleted:[], notif:LOCAL.notif, noGuide:LOCAL.noGuide}; }
let LOCAL = {notif:{}, noGuide:{}};
function loadLocal(){ try { LOCAL = Object.assign({notif:{}, noGuide:{}}, JSON.parse(localStorage.getItem('onlink-pref-' + LINK.user.uid) || '{}')); } catch(e){} }
function persistLocal(){ if (!LINK.user || !S) return; LOCAL.notif = S.notif || {}; LOCAL.noGuide = S.noGuide || {}; try { localStorage.setItem('onlink-pref-' + LINK.user.uid, JSON.stringify(LOCAL)); } catch(e){} }

function replaceObj(a, b){ for (const k of Object.keys(a)) if (!(k in b)) delete a[k]; Object.assign(a, b); }
function mergeDeep(r, l){   // r：相手の版、l：こちらの未保存の版。こちらを優先しつつ、相手が足したもの（idのある項目）は残す
  const ided = a => a.every(x => x && typeof x === 'object' && 'id' in x);
  if (Array.isArray(r) && Array.isArray(l)){
    if (!ided(r) || !ided(l)) return l;
    const out = l.map(x => { const o = r.find(y => y.id === x.id); return o ? mergeDeep(o, x) : x; });
    r.forEach(y => { if (!l.some(x => x.id === y.id)) out.push(y); });
    return out;
  }
  if (r && l && typeof r === 'object' && typeof l === 'object' && !Array.isArray(r) && !Array.isArray(l)){
    const o = Object.assign({}, r); for (const k of Object.keys(l)) o[k] = k in r ? mergeDeep(r[k], l[k]) : l[k]; return o;
  }
  return l;
}
let rrT = null;
function remoteSoon(){ clearTimeout(rrT); rrT = setTimeout(() => { if (S && (LINK.K || LINK.Kf)) remoteRender(); }, 120); }

async function applyDoc(col, id, d){
  try {
    if (col === 'cases'){
      const cur = S.cases.find(c => c.id === id);
      if (d.del){ if (cur){ S.cases = S.cases.filter(c => c.id !== id); if (UI.caseId === id) UI.caseId = null; } delete S.msgs[id]; dropLocalCase(id); LINK.sent.cases[id] = '__del'; return; }
      const obj = await decJSON(d.enc, 'cases/' + id), js = JSON.stringify(obj);
      obj.dentist = d.den;   // 担当医はサーバー側の項目を正とする
      const sent = LINK.sent.cases[id];
      if (!cur){ S.cases.push(obj); LINK.sent.cases[id] = js; return; }
      const curJs = JSON.stringify(cur);
      if (curJs === js){ LINK.sent.cases[id] = js; return; }
      if (sent === undefined || curJs === sent){ replaceObj(cur, obj); LINK.sent.cases[id] = js; return; }
      replaceObj(cur, mergeDeep(obj, cur)); LINK.sent.cases[id] = js; save();
    } else if (col === 'msgs'){
      if (LINK.sent.cases[d.case] === '__del' || (LINK.docs.cases[d.case] || {}).del){ delete LINK.docs.msgs[id]; return; }
      const o = await decJSON(d.enc, 'msgs/' + id), m = o.m, js = JSON.stringify(m), list = S.msgs[o.c] = S.msgs[o.c] || [];
      const cur = list.find(x => x.id === id), sent = LINK.sent.msgs[id];
      if (!cur){ list.push(m); list.sort((a, b) => a.ts - b.ts); }
      else if (JSON.stringify(cur) !== js){ if (sent === undefined || JSON.stringify(cur) === sent) replaceObj(cur, m); else { replaceObj(cur, mergeDeep(m, cur)); save(); } }
      LINK.sent.msgs[id] = js;
    } else if (col === 'fin'){
      if (!LINK.Kf) return;
      S.fin = S.fin || {}; const cur = S.fin[id] = S.fin[id] || {};
      if (d.sum){ cur.sum = await decJSON(d.sum, 'fin-sum/' + id, LINK.Kf); if (!S.cases.length || !S.cases.some(c => c.id === id)) LINK.sent.finSum[id] = JSON.stringify(cur.sum); }
      if (d.off){ const off = await decJSON(d.off, 'fin-off/' + id, LINK.Kf), js = JSON.stringify(off), sent = LINK.sent.finOff[id];
        if (sent === undefined || JSON.stringify(cur.off || {}) === sent) cur.off = off; else { cur.off = Object.assign({}, off, cur.off); save(); }
        LINK.sent.finOff[id] = js; }
    } else if (col === 'reads'){
      const r = S.read[d.key] = S.read[d.key] || {}; r[d.case] = Math.max(r[d.case] || 0, d.t || 0);
      if (d.key === readKey()) LINK.sent.reads[d.case] = Math.max(LINK.sent.reads[d.case] || 0, d.t || 0);
    }
  } catch(e){ console.warn('読み込めないデータがありました', col, id, e); }
}
async function onRemote(col, changes){
  const D = LINK.docs[col];
  for (const ch of changes){
    if (ch.removed){ if (col === 'fin' && S && S.fin){ delete S.fin[ch.id]; delete D[ch.id]; } continue; }
    D[ch.id] = ch.data;
    if (!ch.pending && ch.data.u) LINK.docs.last[col] = Math.max(LINK.docs.last[col] || 0, ch.data.u);
    await applyDoc(col, ch.id, ch.data);
  }
  if (changes.length){ persistDocs(); remoteSoon(); }
}
function listenCol(col, useLast){
  const w = []; if (isDen()) w.push(['den', '==', LINK.user.uid]);
  const last = LINK.docs.last[col] || 0; if (useLast && last) w.push(['u', '>', last - 120000]);
  const un = BE.listen(COL(col), w, ch => onRemote(col, ch), e => {
    console.warn('同期エラー', col, e);
    if (useLast && last && e && /failed-precondition|index/i.test(e.code + ' ' + e.message)){ console.warn('索引（インデックス）を作るとデータ通信が減ります：', e.message); LINK.unsub.push(listenCol(col, false)); }
    else syncState('err');
  });
  return un;
}
async function startSync(){
  stopSync();
  LINK.docs = Object.assign({cases:{}, msgs:{}, reads:{}, fin:{}, last:{}}, await lget('kv', dkey()) || {});
  LINK.sent = {cases:{}, msgs:{}, reads:{}, finSum:{}, finOff:{}};
  loadLocal(); S = emptyS(); S.fin = {};
  const off = isOff(), cols = off ? [] : ['cases', 'msgs', 'reads'];
  if (!off && LINK.K) await ensureKf().catch(e => console.warn(e));
  const finToo = LINK.Kf && (off || seeAll());
  for (const col of cols.concat(finToo ? ['fin'] : [])) for (const [id, d] of Object.entries(LINK.docs[col])) await applyDoc(col, id, d);
  render();
  for (const col of cols.concat(finToo ? ['fin'] : [])) LINK.unsub.push(listenCol(col, true));
  if (BE.watchDoc) LINK.unsub.push(BE.watchDoc(`clinics/${LINK.cid}`, cl => { if (!cl) return; const ch = JSON.stringify(cl.finSet || {}) !== JSON.stringify(LINK.clinic.finSet || {}); LINK.clinic = cl; if (ch && S) remoteSoon(); }));
  LINK.unsub.push(BE.listen(COL('members'), [], ch => { ch.forEach(x => { if (x.removed) delete LINK.members[x.id]; else LINK.members[x.id] = x.data; }); onMembers(); }, e => console.warn(e)));
}
function stopSync(){ LINK.unsub.forEach(f => { try { f(); } catch(e){} }); LINK.unsub = []; }
function onMembers(){
  const M = LINK.members, me = M[LINK.user.uid];
  if (!me){ stopSync(); return gate('removed'); }
  if (me.role !== LINK.me.role || me.name !== LINK.me.name){ LINK.me.role = me.role; LINK.me.name = me.name; ROLE = me.role === 'den' ? 'den:' + LINK.user.uid : me.role; }
  DENTISTS = Object.entries(M).filter(([, m]) => m.role === 'den' || m.role === 'dir').map(([id, m]) => ({id, name:m.name})).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  const sups = Object.values(M).filter(m => m.role === 'sup');
  SUP_NAME = sups.length === 1 ? sups[0].name : '監修医';
  if (S) render();
}

let saveT = null, saveQ = Promise.resolve(), busy = 0;
function save(now_){ persistLocal(); clearTimeout(saveT); if (now_) return flush(); saveT = setTimeout(flush, 500); }
function flush(){ clearTimeout(saveT); saveT = null; saveQ = saveQ.then(doFlush).catch(e => { console.error(e); syncState('err', e); }); return saveQ; }
const canWrite = c => isSup() || ((isDen() || isDir()) && c.dentist === LINK.user.uid);
const fire = p => p && p.catch && p.catch(e => { console.error(e); syncState('err', e); });
async function doFlush(){
  if (!S || (!LINK.K && !LINK.Kf)) return;
  busy++; syncState('saving');
  try {
    if (LINK.K) for (const c of S.cases){
      if (!canWrite(c)) continue;
      if (JSON.stringify(c) === LINK.sent.cases[c.id]) continue;
      await extern(c, c.id);
      const js = JSON.stringify(c); if (js === LINK.sent.cases[c.id]) continue;
      if (js.length > 800000) console.warn('症例のデータが大きすぎます', c.id, js.length);
      LINK.sent.cases[c.id] = js;
      fire(BE.set(`${COL('cases')}/${c.id}`, {den:c.dentist, enc:await encJSON(c, 'cases/' + c.id), u:BE.TS}));
    }
    for (const id of S.deleted || []){
      if (LINK.sent.cases[id] === '__del') continue;
      const d = LINK.docs.cases[id]; if (!d && LINK.sent.cases[id] === undefined) continue;
      await purgeCase(id, (d && d.den) || LINK.user.uid);
    }
    for (const [caseId, list] of Object.entries(S.msgs)){
      const c = S.cases.find(x => x.id === caseId); if (!c || !canWrite(c)) continue;
      for (const m of list){
        if (JSON.stringify(m) === LINK.sent.msgs[m.id]) continue;
        await extern(m, caseId);
        const js = JSON.stringify(m); if (js === LINK.sent.msgs[m.id]) continue;
        LINK.sent.msgs[m.id] = js;
        const by = (LINK.docs.msgs[m.id] || {}).by || LINK.user.uid;
        fire(BE.set(`${COL('msgs')}/${m.id}`, {case:caseId, den:c.dentist, by, enc:await encJSON({c:caseId, m}, 'msgs/' + m.id), u:BE.TS}));
      }
    }
    const k = readKey(), mine = S.read[k] || {};
    for (const [caseId, t] of Object.entries(mine)){
      if ((LINK.sent.reads[caseId] || 0) >= t) continue;
      const c = S.cases.find(x => x.id === caseId); if (!c || !canWrite(c)) continue;
      LINK.sent.reads[caseId] = t;
      fire(BE.set(`${COL('reads')}/${caseId}__${k}`, {case:caseId, den:c.dentist, key:k, t, u:BE.TS}));
    }
    if (LINK.Kf){   // 売上・報酬の表（事務用の鍵で暗号化）
      if (LINK.K) for (const c of S.cases){
        if (!canWrite(c) || !c.submittedAt) continue;
        const sum = finSum(c), js = JSON.stringify(sum); if (js === LINK.sent.finSum[c.id]) continue;
        LINK.sent.finSum[c.id] = js;
        fire(BE.set(`${COL('fin')}/${c.id}`, {den:c.dentist, sum:await encJSON(sum, 'fin-sum/' + c.id, LINK.Kf), u:BE.TS}, true));
      }
      if (isOff() || isSup()) for (const [id, f] of Object.entries(S.fin || {})){
        const js = JSON.stringify(f.off || {}); if (!f.off || js === (LINK.sent.finOff[id] || '{}')) continue;
        LINK.sent.finOff[id] = js;
        const d = {off:await encJSON(f.off, 'fin-off/' + id, LINK.Kf), u:BE.TS};
        if (isSup()){ const c = S.cases.find(x => x.id === id); d.den = c ? c.dentist : (f.sum || {}).dentist; }
        fire(BE.set(`${COL('fin')}/${id}`, d, true));
      }
    }
    DATA2REF = new Map();
  } finally { busy--; syncState(busy ? 'saving' : 'ok'); }
}
/* 症例の削除：症例は「削除済み」の印だけ残し（中身は空）、メッセージ・既読・写真は本当に消す */
async function purgeCase(id, den){
  const refs = new Set(), grab = js => { (String(js || '').match(/f:[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/g) || []).forEach(r => { if (r.startsWith('f:' + id + '/')) refs.add(r); }); };
  grab(LINK.sent.cases[id]);
  const mids = Object.entries(LINK.docs.msgs).filter(([, d]) => d.case === id).map(([k]) => k);
  mids.forEach(k => grab(LINK.sent.msgs[k]));
  const rids = Object.entries(LINK.docs.reads).filter(([, d]) => d.case === id).map(([k]) => k);
  LINK.sent.cases[id] = '__del';
  await BE.set(`${COL('cases')}/${id}`, {den, del:true, enc:'', u:BE.TS});
  for (const k of mids){ fire(BE.del(`${COL('msgs')}/${k}`)); delete LINK.docs.msgs[k]; delete LINK.sent.msgs[k]; }
  for (const k of rids){ fire(BE.del(`${COL('reads')}/${k}`)); delete LINK.docs.reads[k]; }
  fire(BE.del(`${COL('fin')}/${id}`)); if (S.fin) delete S.fin[id]; if (LINK.docs.fin) delete LINK.docs.fin[id];
  for (const r of refs){ if (BE.delFile) fire(BE.delFile(refPath(r))); lclear('files', fkey(r)); const u = REF.get(r); if (u){ URL.revokeObjectURL(u); REF.delete(r); URL2REF.delete(u); } }
  persistDocs();
}
function dropLocalCase(id){   // 他の人が削除した症例の控えを、この端末からも消す
  for (const [k, d] of Object.entries(LINK.docs.msgs)) if (d.case === id){ delete LINK.docs.msgs[k]; delete LINK.sent.msgs[k]; }
  for (const [k, d] of Object.entries(LINK.docs.reads)) if (d.case === id) delete LINK.docs.reads[k];
  for (const k of Object.keys(S.read || {})) if (S.read[k]) delete S.read[k][id];
  lclear('files', LINK.cid + '/f:' + id + '/');
}
function syncState(s, e){
  const el = document.getElementById('syncSt'); if (!el) return;
  if (s === 'err'){ el.textContent = '⚠ 保存できませんでした'; el.className = 'syncSt err'; el.title = String(e && (e.message || e) || '通信を確認してください'); return; }
  el.textContent = s === 'saving' ? '保存中…' : navigator.onLine === false ? 'オフライン' : '';
  el.className = 'syncSt'; el.title = '';
}
window.addEventListener('online', () => syncState('ok'));
window.addEventListener('offline', () => syncState('ok'));
window.addEventListener('beforeunload', e => { if (busy || saveT){ flush(); e.preventDefault(); e.returnValue = ''; } });

/* ---------- ログイン・医院の選択・合言葉 ---------- */
function gateEl(){ let g = document.getElementById('gate'); if (!g){ g = document.createElement('div'); g.id = 'gate'; document.body.appendChild(g); } return g; }
function gate(kind, data){
  document.body.classList.add('gated');
  const g = gateEl(), box = h => { g.innerHTML = `<div class="gbox"><div class="glogo">Ortho Notes Link</div>${h}<div class="gmsg" id="gmsg"></div></div>`; };
  if (kind === 'noconfig') box(`<p>まだ準備中です。Firebaseの設定（config.js）が入ると使えるようになります。</p>`);
  else if (kind === 'loading') box(`<p class="muted">読み込み中…</p>`);
  else if (kind === 'login') box(`<p>矯正の相談・指導のためのアプリです。招待された医院のメンバーだけが使えます。</p>
      <button class="primary gbtn" onclick="doGoogle()"><b>G</b>　Googleアカウントでログイン</button>
      <div class="gor">または</div>
      <input id="gEmail" type="email" placeholder="メールアドレス" autocomplete="email"><button class="gbtn" onclick="doLink()">ログイン用のリンクをメールで受け取る</button>
      <p class="muted small">パスワードは使いません。メールで届いたリンクを、このブラウザで開くとログインできます。</p>`);
  else if (kind === 'linkemail') box(`<p>確認のため、リンクを受け取ったメールアドレスを入れてください。</p><input id="gEmail2" type="email" autocomplete="email"><button class="primary gbtn" onclick="doLinkFinish()">ログイン</button>`);
  else if (kind === 'linksent') box(`<p><b>${esc(data)}</b> にログイン用のリンクを送りました。</p><p class="muted small">届いたメールのリンクを、この端末のこのブラウザで開いてください。迷惑メールに入っていることもあります。</p><button class="gbtn" onclick="gate('login')">戻る</button>`);
  else if (kind === 'invite') box(`<p><b>${esc(data.clinicName)}</b> から <b>${esc(ROLE_NAME[data.role] || data.role)}</b> として招待されています。</p>
      <p class="muted small">表示名：${esc(data.name)}（あとで監修医が変えられます）</p>
      <button class="primary gbtn" onclick="acceptInvite()">参加する</button>${who()}`);
  else if (kind === 'noclinic') box(`<p>まだどの医院にも招待されていません。</p><p class="muted small">監修医に、このメールアドレス（${esc(LINK.user.email)}）で招待してもらってください。</p>
      <details class="gdet"><summary>監修医の方：新しく医院を作る</summary>
        <input id="gcName" placeholder="医院名（例：〇〇歯科クリニック）"><input id="gcMe" placeholder="あなたの表示名（例：山田先生）" value="${esc(LINK.user.name)}">
        ${passFields()}<button class="primary gbtn" onclick="createClinic()">医院を作る</button></details>${who()}`);
  else if (kind === 'pick') box(`<p>使う医院を選んでください。</p>${Object.entries(data).map(([id, n]) => `<button class="gbtn" onclick="openClinic('${esc(id)}')">${esc(n)}</button>`).join('')}${who()}`);
  else if (kind === 'pass') box(`<p><b>${esc(LINK.clinic.name)}</b> の合言葉を入れてください。</p>
      <p class="muted small">合言葉は、患者さんの情報を暗号化する鍵になります。監修医から届いた合言葉を入れてください。この端末では最初の1回だけ入れます。</p>
      <input id="gPass" type="password" autocomplete="off" onkeydown="if(event.key==='Enter')unlock()"><button class="primary gbtn" onclick="unlock()">開く</button>${who()}`);
  else if (kind === 'passOff') box(LINK.clinic.kfOff ? `<p><b>${esc(LINK.clinic.name)}</b> の<b>事務用の合言葉</b>を入れてください。</p>
      <p class="muted small">事務の方の画面では、売上・報酬の集計だけが見られます（治療の内容は見られません）。合言葉は監修医から受け取ってください。この端末では最初の1回だけ入れます。</p>
      <input id="gPass" type="password" autocomplete="off" onkeydown="if(event.key==='Enter')unlockOff()"><button class="primary gbtn" onclick="unlockOff()">開く</button>${who()}`
      : `<p>監修医が、まだ事務用の合言葉を設定していません。</p><p class="muted small">設定されたら、このページを読み込み直してください。</p><button class="gbtn" onclick="location.reload()">読み込み直す</button>${who()}`);
  else if (kind === 'removed') box(`<p>この医院のメンバーから外れているため、開けません。</p><p class="muted small">必要な場合は監修医に連絡してください。</p>${who()}`);
  else if (kind === 'error') box(`<p>うまく読み込めませんでした。</p><p class="muted small">${esc(data || '')}</p><button class="gbtn" onclick="location.reload()">もう一度読み込む</button>${who()}`);
  setTimeout(() => { const i = g.querySelector('input'); if (i && !i.value) i.focus(); }, 30);
}
const who = () => `<div class="gwho">${esc(LINK.user ? LINK.user.email : '')}　<a href="#" onclick="logout();return false">ログアウト</a></div>`;
const passFields = () => `<input id="gP1" type="password" autocomplete="new-password" placeholder="合言葉（10文字以上）"><input id="gP2" type="password" autocomplete="new-password" placeholder="合言葉（確認のためもう一度）">
  <p class="muted small">合言葉はサーバーに送りません。<b>忘れると誰もデータを開けなくなります</b>。紙に書いて医院の金庫などに保管してください。先生方には個別に伝えます。</p>`;
function gmsg(t){ const m = document.getElementById('gmsg'); if (m) m.textContent = t || ''; }
function ungate(){ document.body.classList.remove('gated'); const g = document.getElementById('gate'); if (g) g.remove(); }
async function guard(fn){ try { gmsg(''); await fn(); } catch(e){ console.error(e); gmsg('うまくいきませんでした：' + (e.code || e.message || e)); } }

function doGoogle(){ guard(() => BE.signInGoogle()); }
function doLink(){ const e = ($('#gEmail').value || '').trim().toLowerCase(); if (!/^\S+@\S+\.\S+$/.test(e)) return gmsg('メールアドレスを確認してください');
  guard(async () => { await BE.sendLink(e); localStorage.setItem('onlink-email', e); gate('linksent', e); }); }
function doLinkFinish(){ const e = ($('#gEmail2').value || '').trim().toLowerCase(); guard(() => BE.finishLink(e).then(() => localStorage.removeItem('onlink-email'))); }

async function afterLogin(){
  gate('loading');
  const u = LINK.user;
  const ud = await BE.get(`users/${u.uid}`) || {}; LINK.clinics = ud.clinics || {};
  let inv = null; try { inv = await BE.get(`invites/${u.email}`); } catch(e){}
  if (inv && !LINK.clinics[inv.cid]) return gate('invite', inv);
  const ids = Object.keys(LINK.clinics);
  if (!ids.length) return gate('noclinic');
  const last = localStorage.getItem('onlink-cid-' + u.uid);
  if (ids.length > 1 && !ids.includes(last)) return gate('pick', LINK.clinics);
  return openClinic(ids.includes(last) ? last : ids[0]);
}
async function acceptInvite(){
  guard(async () => {
    const u = LINK.user, inv = await BE.get(`invites/${u.email}`); if (!inv) throw new Error('招待が見つかりません（取り消された可能性があります）');
    await BE.set(`clinics/${inv.cid}/members/${u.uid}`, {role:inv.role, name:inv.name, email:u.email, at:BE.TS});
    await BE.set(`users/${u.uid}`, {clinics:{[inv.cid]:inv.clinicName}}, true);
    await BE.del(`invites/${u.email}`).catch(() => {});
    await BE.del(`clinics/${inv.cid}/invites/${u.email}`).catch(() => {});
    LINK.clinics[inv.cid] = inv.clinicName; await openClinic(inv.cid);
  });
}
async function createClinic(){
  const name = $('#gcName').value.trim(), me = $('#gcMe').value.trim(), p1 = $('#gP1').value, p2 = $('#gP2').value;
  if (!name || !me) return gmsg('医院名と表示名を入れてください');
  if (!passOK(p1)) return gmsg('合言葉は10文字以上にしてください'); if (p1 !== p2) return gmsg('合言葉が一致しません');
  gmsg('鍵を作っています…');
  guard(async () => {
    const u = LINK.user, cid = 'c' + longId(), {K, kw} = await newClinicKey(p1);
    await BE.set(`clinics/${cid}`, {name, owner:u.uid, kw, at:BE.TS});
    await BE.set(`clinics/${cid}/members/${u.uid}`, {role:'sup', name:me, email:u.email, at:BE.TS});
    await BE.set(`users/${u.uid}`, {clinics:{[cid]:name}}, true);
    await lput('keys', cid + '/' + u.uid, K);
    LINK.clinics[cid] = name; await openClinic(cid);
  });
}
async function openClinic(cid){
  gate('loading');
  try {
    const u = LINK.user, cl = await BE.get(`clinics/${cid}`), me = cl && await BE.get(`clinics/${cid}/members/${u.uid}`).catch(() => null);
    if (!cl || !me) return gate('removed');
    localStorage.setItem('onlink-cid-' + u.uid, cid);
    LINK.cid = cid; LINK.clinic = cl; LINK.me = {name:me.name, role:me.role}; LINK.members = {[u.uid]:me};
    ROLE = me.role === 'den' ? 'den:' + u.uid : me.role;
    if (me.role === 'off'){
      const Kf = await lget('keys', cid + '/' + u.uid + '/kf');
      if (!Kf) return gate('passOff');
      LINK.K = null; LINK.Kf = Kf; return await enter();
    }
    const K = await lget('keys', cid + '/' + u.uid);
    if (!K) return gate('pass');
    LINK.K = K; LINK.Kf = null; await enter();
  } catch(e){ console.error(e); gate('error', e.code || e.message); }
}
async function unlock(){
  const p = $('#gPass').value; if (!p) return;
  gmsg('確認しています…');
  try { const K = await openKey(p, LINK.clinic.kw, false); await lput('keys', LINK.cid + '/' + LINK.user.uid, K); LINK.K = K; await enter(); }
  catch(e){ gmsg('合言葉が違います'); }
}
async function unlockOff(){
  const p = $('#gPass').value; if (!p) return; gmsg('確認しています…');
  try { const Kf = await openKfOff(p, LINK.clinic.kfOff); await lput('keys', LINK.cid + '/' + LINK.user.uid + '/kf', Kf); LINK.Kf = Kf; LINK.K = null; await enter(); }
  catch(e){ gmsg('合言葉が違います'); }
}
async function enter(){ ungate(); UI.caseId = null; UI.tab = 'data'; await startSync(); }
async function logout(){
  if (S && (busy || saveT)) await flush();
  stopSync();
  if (LINK.user){ await lclear('kv', 'docs:'); await lclear('files', ''); await lclear('keys', ''); }
  REF.forEach(u => URL.revokeObjectURL(u)); REF.clear(); URL2REF.clear();
  LINK.K = null; LINK.Kf = null; LINK.cid = null; S = null;
  await BE.signOut();
}

/* ---------- アカウント・メンバー管理（画面右上の名前から） ---------- */
function openAccount(){
  const others = Object.keys(LINK.clinics).filter(id => id !== LINK.cid);
  $('#modalIn').innerHTML = `<div class="mSheet"><h3 style="margin-top:0">${esc(LINK.me.name)}</h3>
    <div class="muted">${esc(LINK.user.email)}<br>${esc(LINK.clinic.name)}・${esc(ROLE_NAME[LINK.me.role])}</div>
    <div class="acList">
      <button onclick="renameSelf()">✏ 自分の表示名を変える</button>
      ${isSup() ? `<button onclick="openMembers()">👥 メンバーと招待</button>` : ''}
      ${seeAll() ? `<button onclick="closeModal();openFin()">💴 売上・報酬</button><button onclick="closeModal();openAna()">📈 分析</button><button onclick="closeModal();openStats()">📊 新規相談の件数</button><button onclick="closeModal();openRecord(null)">📄 月次の指導記録</button>` : ''}
      ${isOff() ? '' : `<button onclick="closeModal();openNotifSettings()">⚙ 通知の設定</button>`}
      ${isSup() ? `<button onclick="openChangePass()">🔑 合言葉を変える</button>` : ''}
      ${others.length ? others.map(id => `<button onclick="closeModal();switchClinic('${esc(id)}')">🏥 ${esc(LINK.clinics[id])} に切り替える</button>`).join('') : ''}
      <button onclick="closeModal();logout()">ログアウト（この端末から鍵と控えを消す）</button>
    </div><div class="row" style="justify-content:flex-end;margin-top:10px"><button onclick="closeModal()">閉じる</button></div></div>`;
  openModal();
}
async function switchClinic(cid){ if (busy || saveT) await flush(); stopSync(); LINK.K = null; LINK.Kf = null; S = null; await openClinic(cid); }
async function openMembers(){
  const M = LINK.members, inv = await BE.list(COL('invites')).catch(() => []);
  const order = {sup:0, den:1, dir:2, off:3};
  $('#modalIn').innerHTML = `<div class="mSheet"><h3 style="margin-top:0">メンバーと招待</h3>
    <table class="memTab">${Object.entries(M).sort((a, b) => order[a[1].role] - order[b[1].role] || a[1].name.localeCompare(b[1].name, 'ja')).map(([id, m]) => `<tr><td><b>${esc(m.name)}</b><br><small class="muted">${esc(m.email || '')}</small></td>
      <td><select onchange="setMemberRole('${id}',this.value)" ${id === LINK.user.uid ? 'disabled' : ''}>${Object.entries(ROLE_NAME).map(([k, n]) => `<option value="${k}" ${m.role === k ? 'selected' : ''}>${n}</option>`).join('')}</select></td>
      <td>${id === LINK.user.uid ? '<small class="muted">あなた</small>' : `<button class="mini" onclick="renameMember('${id}')">名前</button> <button class="mini danger" onclick="removeMember('${id}')">外す</button>`}</td></tr>`).join('')}</table>
    ${inv.length ? `<h4>招待中（まだ参加していない）</h4><table class="memTab">${inv.map(x => `<tr><td><b>${esc(x.data.name)}</b><br><small class="muted">${esc(x.id)}</small></td><td>${esc(ROLE_NAME[x.data.role])}</td><td><button class="mini" onclick="cancelInvite('${esc(x.id)}')">取り消す</button></td></tr>`).join('')}</table>` : ''}
    <h4>新しく招待する</h4>
    <div class="invF"><input id="ivName" placeholder="表示名（例：田中先生）"><input id="ivMail" type="email" placeholder="メールアドレス（Googleアカウントのもの）">
      <select id="ivRole"><option value="den">担当医</option><option value="dir">院長</option><option value="off">事務（売上・報酬だけ）</option><option value="sup">監修医</option></select><button class="primary" onclick="sendInvite()">招待する</button></div>
    <h4>事務用の合言葉</h4>
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><span class="small">${LINK.clinic.kfOff ? '✅ 設定済み' : '⚠ まだ設定していません'}</span><button class="mini" onclick="openOffPass()">${LINK.clinic.kfOff ? '変える' : '設定する'}</button></div>
    <p class="muted small">事務の方は、医院の合言葉ではなく<b>事務用の合言葉</b>で開きます。事務の方の画面では売上・報酬の集計だけが見られ、治療の内容は暗号を解けないので見られません。</p>
    <p class="muted small">招待した人は、このアプリのURLを開いて、そのメールアドレスでログインすると参加できます。<b>合言葉は別に</b>伝えてください（このアプリからは送られません）。<br>メンバーから外すと、その人はすぐに開けなくなります。</p>
    <div class="gmsg" id="gmsg"></div>
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button onclick="closeModal()">閉じる</button></div></div>`;
  openModal();
}
async function sendInvite(){
  const name = $('#ivName').value.trim(), email = $('#ivMail').value.trim().toLowerCase(), role = $('#ivRole').value;
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return gmsg('表示名とメールアドレスを確認してください');
  if (Object.values(LINK.members).some(m => m.email === email)) return gmsg('すでにメンバーです');
  await guard(async () => {
    const d = {cid:LINK.cid, clinicName:LINK.clinic.name, role, name, by:LINK.user.uid, at:BE.TS};
    await BE.set(`invites/${email}`, d); await BE.set(`${COL('invites')}/${email}`, d);
    openMembers();
  });
}
async function cancelInvite(email){ await guard(async () => { await BE.del(`invites/${email}`).catch(() => {}); await BE.del(`${COL('invites')}/${email}`); openMembers(); }); }
async function setMemberRole(id, role){ await guard(async () => { await BE.set(`${COL('members')}/${id}`, {role}, true); }); }
async function renameMember(id){ const m = LINK.members[id]; openTextModal('表示名を変える', m.name, async v => { await BE.set(`${COL('members')}/${id}`, {name:v}, true); openMembers(); }); }
async function removeMember(id){ const m = LINK.members[id]; if (!confirm(`${m.name} をメンバーから外しますか？\nすぐにこの医院のデータを開けなくなります。`)) return; await guard(async () => { await BE.del(`${COL('members')}/${id}`); openMembers(); }); }
function openTextModal(title, val, cb, back, note){
  $('#modalIn').innerHTML = `<h3 style="margin-top:0">${esc(title)}</h3><input id="tmIn" value="${esc(val || '')}" maxlength="30">${note ? `<p class="muted small">${esc(note)}</p>` : ''}<div class="gmsg" id="gmsg"></div><div class="row" style="justify-content:flex-end;margin-top:10px"><button id="tmNo">やめる</button><button class="primary" id="tmOk">決定</button></div>`;
  openModal(); $('#tmNo').onclick = back || openMembers;
  const ok = () => { const v = $('#tmIn').value.trim(); if (v) cb(v); };
  $('#tmOk').onclick = ok; $('#tmIn').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) ok(); };
  setTimeout(() => $('#tmIn').focus(), 30);
}
function renameSelf(){
  openTextModal('自分の表示名を変える', LINK.me.name, v => guard(async () => {
    await BE.set(`${COL('members')}/${LINK.user.uid}`, {name:v}, true);
    LINK.me.name = v; LINK.members[LINK.user.uid] = Object.assign({}, LINK.members[LINK.user.uid], {name:v});
    onMembers(); closeModal();
  }), openAccount, '医院のメンバー全員の画面で、この名前で表示されます（例：山田先生）。これまでに送ったメッセージの名前はそのままです。');
}
function openChangePass(){
  $('#modalIn').innerHTML = `<h3 style="margin-top:0">合言葉を変える</h3>
    <input id="cpOld" type="password" placeholder="いまの合言葉" autocomplete="off">${passFields()}
    <p class="muted small">変えたあとも、すでに使っている端末はそのまま使えます。新しい端末で開くときは新しい合言葉が必要です。</p>
    <div class="gmsg" id="gmsg"></div><div class="row" style="justify-content:flex-end;margin-top:10px"><button onclick="closeModal()">やめる</button><button class="primary" onclick="changePass()">変える</button></div>`;
  openModal();
}
async function changePass(){
  const o = $('#cpOld').value, p1 = $('#gP1').value, p2 = $('#gP2').value;
  if (!passOK(p1)) return gmsg('合言葉は10文字以上にしてください'); if (p1 !== p2) return gmsg('合言葉が一致しません');
  gmsg('確認しています…');
  let K; try { K = await openKey(o, LINK.clinic.kw, true); } catch(e){ return gmsg('いまの合言葉が違います'); }
  await guard(async () => { const kw = await wrapWith(p1, K); await BE.set(`clinics/${LINK.cid}`, {kw}, true); LINK.clinic.kw = kw; closeModal(); alertMsg('合言葉を変えました。'); });
}
function openOffPass(){
  $('#modalIn').innerHTML = `<h3 style="margin-top:0">事務用の合言葉</h3><p class="small">事務の方が最初に入れる合言葉です。医院の合言葉とは<b>違うもの</b>にしてください。</p>${passFields()}
    <div class="gmsg" id="gmsg"></div><div class="row" style="justify-content:flex-end;margin-top:10px"><button onclick="openMembers()">やめる</button><button class="primary" onclick="saveOffPass()">決定</button></div>`;
  openModal();
}
async function saveOffPass(){
  const p1 = $('#gP1').value, p2 = $('#gP2').value;
  if (!passOK(p1)) return gmsg('合言葉は10文字以上にしてください'); if (p1 !== p2) return gmsg('合言葉が一致しません');
  if (!LINK.clinic.kfK) await ensureKf();
  gmsg('設定しています…'); await guard(async () => { await setOffPass(p1); openMembers(); });
}
/* 売上・報酬の設定（検査代・歩合）は医院の設定に置き、事務・監修医が直せる */
function finSetGet(){ return Object.assign({exam:44000, rate:25}, (LINK.clinic && LINK.clinic.finSet) || {}); }
function finSetPut(v){ LINK.clinic.finSet = v; fire(BE.set(`clinics/${LINK.cid}`, {finSet:v}, true)); }
function alertMsg(t){ $('#modalIn').innerHTML = `<p>${esc(t)}</p><div class="row" style="justify-content:flex-end"><button class="primary" onclick="closeModal()">OK</button></div>`; openModal(); }

/* ---------- 起動 ---------- */
async function boot(){
  try { await ldbOpen(); } catch(e){ return gate('error', 'このブラウザでは保存領域が使えません（プライベートブラウズを解除してください）'); }
  if (!window.BE) return gate('noconfig');
  gate('loading');
  if (BE.isLink && BE.isLink()){
    const e = localStorage.getItem('onlink-email');
    if (e) await BE.finishLink(e).then(() => localStorage.removeItem('onlink-email')).catch(err => { console.error(err); gate('error', 'ログインのリンクが古いか、すでに使われています。もう一度お試しください。'); });
    else return gate('linkemail');
  }
  BE.onAuth(u => {
    if (!u){ stopSync(); LINK.user = null; LINK.K = null; S = null; return gate('login'); }
    if (LINK.user && LINK.user.uid === u.uid && LINK.K) return;
    LINK.user = u; afterLogin().catch(e => { console.error(e); gate('error', e.code || e.message); });
  });
}
window.addEventListener('be-ready', boot, {once:true});
