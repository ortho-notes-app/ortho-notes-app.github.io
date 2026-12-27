/* テスト用の偽サーバー（?mock=sup / tanaka / suzuki / dir のときだけ動く）。
   Firebaseと同じ使い方で、このブラウザの中だけにデータを置く。タブ同士はBroadcastChannelで同期。本番では読み込まれても何もしない。 */
(function(){
  const q = new URLSearchParams(location.search);
  if (!q.has('mock')) return;
  const USERS = {
    sup:{uid:'u_sup', email:'sup@example.com', name:'監修 太郎'},
    tanaka:{uid:'u_tanaka', email:'tanaka@example.com', name:'田中 一郎'},
    suzuki:{uid:'u_suzuki', email:'suzuki@example.com', name:'鈴木 花子'},
    dir:{uid:'u_dir', email:'dir@example.com', name:'院長 次郎'},
    new:{uid:'u_new', email:'new@example.com', name:'新人 三郎'},
  };
  let me = USERS[q.get('mock')] || null, authCb = null;
  const DB = new Map(), FILES = new Map(), subs = new Set();
  const bc = new BroadcastChannel('onlink-mock');
  let idb = null;
  const ready = new Promise(res => { const r = indexedDB.open('onlink-mock', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { idb = r.result; const t = idb.transaction('kv').objectStore('kv').openCursor(); t.onsuccess = () => { const c = t.result; if (c){ (c.key.startsWith('file:') ? FILES : DB).set(c.key.replace(/^file:/, ''), c.value); c.continue(); } else res(); }; }; });
  const put = (k, v) => { const tx = idb.transaction('kv', 'readwrite'); v === undefined ? tx.objectStore('kv').delete(k) : tx.objectStore('kv').put(v, k); };
  const parent = p => p.split('/').slice(0, -1).join('/');
  const test = (d, w) => (w || []).every(([f, op, v]) => op === '==' ? d[f] === v : op === '>' ? (d[f] || 0) > v : true);
  const docSubs = new Set();
  function emit(p, d){ for (const w of docSubs) if (w.p === p) w.cb(d ? JSON.parse(JSON.stringify(d)) : null); for (const s of subs) if (parent(p) === s.col){ const id = p.split('/').pop(), had = s.seen.has(id); if (d && test(d, s.w)){ s.seen.add(id); s.cb([{id, data:d, removed:false, pending:false}]); } else if (had){ s.seen.delete(id); s.cb([{id, data:d || {}, removed:true}]); } } }
  bc.onmessage = e => { const {p, d} = e.data; d ? DB.set(p, d) : DB.delete(p); emit(p, d); };
  const lag = () => new Promise(r => setTimeout(r, 5));
  const fix = d => { const o = {}; for (const [k, v] of Object.entries(d)) o[k] = v === TS ? Date.now() : v; return o; };
  const TS = {__ts:1};
  window.BE = {
    kind:'mock', TS,
    onAuth(cb){ authCb = cb; ready.then(() => cb(me)); },
    async signInGoogle(){ me = USERS[q.get('mock')] || USERS.sup; authCb && authCb(me); },
    async sendLink(){ },
    isLink(){ return false; },
    async finishLink(){ },
    async signOut(){ me = null; authCb && authCb(null); },
    async get(p){ await ready; await lag(); const d = DB.get(p); return d ? JSON.parse(JSON.stringify(d)) : null; },
    async list(p, w){ await ready; return [...DB.entries()].filter(([k, d]) => parent(k) === p && test(d, w)).map(([k, d]) => ({id:k.split('/').pop(), data:JSON.parse(JSON.stringify(d))})); },
    async set(p, d, merge){ await ready; const v = fix(merge ? Object.assign({}, DB.get(p), d) : d); if (merge && d && typeof d === 'object') for (const [k, x] of Object.entries(d)) if (x && typeof x === 'object' && !Array.isArray(x) && DB.get(p) && typeof DB.get(p)[k] === 'object') v[k] = Object.assign({}, DB.get(p)[k], x);
      DB.set(p, v); put(p, v); bc.postMessage({p, d:v}); emit(p, v); },
    async del(p){ await ready; DB.delete(p); put(p); bc.postMessage({p, d:null}); emit(p, null); },
    listen(col, w, cb){ const s = {col, w, cb, seen:new Set()}; subs.add(s);
      ready.then(() => { const ch = []; for (const [k, d] of DB) if (parent(k) === col && test(d, w)){ s.seen.add(k.split('/').pop()); ch.push({id:k.split('/').pop(), data:d, removed:false, pending:false}); } cb(ch); });
      return () => subs.delete(s); },
    watchDoc(p, cb){ const w = {p, cb}; docSubs.add(w); return () => docSubs.delete(w); },
    async delFile(p){ await ready; FILES.delete(p); put('file:' + p); },
    async upload(p, u){ await ready; FILES.set(p, u); put('file:' + p, u); },
    async download(p){ await ready; await lag(); let u = FILES.get(p);
      if (!u) u = await new Promise(res => { const t = idb.transaction('kv').objectStore('kv').get('file:' + p); t.onsuccess = () => res(t.result); t.onerror = () => res(null); });
      if (!u) throw new Error('not found ' + p); return u; },
  };
})();
