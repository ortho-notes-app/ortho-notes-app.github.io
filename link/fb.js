/* Ortho Notes Link：Firebaseとのつなぎ（ログイン・データ・ファイル）
   アプリ本体はここで用意する window.BE だけを使う。Firebaseの部品は vendor/ に同梱（外部から読み込まない）。 */
const cfg = window.LINK_CONFIG && window.LINK_CONFIG.firebase;
if (!window.BE && cfg && cfg.apiKey){
  const [{initializeApp}, A, F, ST] = await Promise.all([
    import('./vendor/firebase-app.js'), import('./vendor/firebase-auth.js'),
    import('./vendor/firebase-firestore.js'), import('./vendor/firebase-storage.js')]);
  const app = initializeApp(cfg);
  const auth = A.getAuth(app);
  const db = F.initializeFirestore(app, {});
  const st = ST.getStorage(app);
  const conv = v => v instanceof F.Timestamp ? v.toMillis() : v;
  const norm = d => { const o = {}; for (const [k, v] of Object.entries(d || {})) o[k] = conv(v); return o; };
  const mk = ([f, op, v]) => F.where(f, op, f === 'u' && typeof v === 'number' ? F.Timestamp.fromMillis(v) : v);
  const user = u => u && {uid:u.uid, email:(u.email || '').toLowerCase(), name:u.displayName || '', verified:!!u.emailVerified};
  window.BE = {
    kind:'firebase',
    TS:F.serverTimestamp(),
    onAuth(cb){ A.onAuthStateChanged(auth, u => cb(user(u))); },
    signInGoogle(){ const p = new A.GoogleAuthProvider(); p.setCustomParameters({prompt:'select_account'}); return A.signInWithPopup(auth, p); },
    sendLink(email){ return A.sendSignInLinkToEmail(auth, email, {url:location.origin + location.pathname, handleCodeInApp:true}); },
    isLink(){ return A.isSignInWithEmailLink(auth, location.href); },
    async finishLink(email){ await A.signInWithEmailLink(auth, email, location.href); history.replaceState(null, '', location.pathname); },
    signOut(){ return A.signOut(auth); },
    async get(p){ const s = await F.getDoc(F.doc(db, p)); return s.exists() ? norm(s.data()) : null; },
    async list(p, w){ const s = await F.getDocs(F.query(F.collection(db, p), ...(w || []).map(mk))); return s.docs.map(d => ({id:d.id, data:norm(d.data())})); },
    set(p, d, merge){ return F.setDoc(F.doc(db, p), d, merge ? {merge:true} : {}); },
    del(p){ return F.deleteDoc(F.doc(db, p)); },
    listen(p, w, cb, err){
      return F.onSnapshot(F.query(F.collection(db, p), ...(w || []).map(mk)), s => cb(s.docChanges().map(ch => ({
        id:ch.doc.id, removed:ch.type === 'removed', pending:ch.doc.metadata.hasPendingWrites,
        data:norm(ch.doc.data({serverTimestamps:'estimate'}))}))), e => err && err(e));
    },
    watchDoc(p, cb){ return F.onSnapshot(F.doc(db, p), s => cb(s.exists() ? norm(s.data()) : null), e => console.warn(e)); },
    async upload(p, u){ await ST.uploadBytes(ST.ref(st, p), u, {contentType:'application/octet-stream'}); },
    async download(p){ return new Uint8Array(await ST.getBytes(ST.ref(st, p))); },
    async delFile(p){ try { await ST.deleteObject(ST.ref(st, p)); } catch(e){ if (e.code !== 'storage/object-not-found') throw e; } },
  };
}
window.dispatchEvent(new Event('be-ready'));
