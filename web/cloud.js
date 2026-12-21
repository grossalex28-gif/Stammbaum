/* Online-Modus des Familienstammbaums: Anmeldung, Familien, Einladungen und Live-Abgleich über Firebase.
   Wird nur aktiv, wenn firebase-config.js eine Konfiguration enthält. Ohne sie läuft die App wie bisher nur lokal. */
import {
  initializeApp, initializeAppCheck, ReCaptchaEnterpriseProvider,
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, browserPopupRedirectResolver, connectAuthEmulator,
  onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, sendSignInLinkToEmail, isSignInWithEmailLink,
  signInWithEmailLink, signOut,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache, connectFirestoreEmulator, doc, collection,
  getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, onSnapshot, query, where, serverTimestamp, arrayUnion,
  arrayRemove, deleteField, Timestamp, terminate, clearIndexedDbPersistence
} from './vendor/firebase.js';

const cfg = window.FIREBASE_CONFIG;
const Cloud = window.Cloud = {active:false, treeId:null, role:null};
const ROLE = {owner:'Verwalter', editor:'Bearbeiten', viewer:'Nur ansehen'};
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const stable = o => JSON.stringify(o, Object.keys(o).sort());
const randomCode = () => { const a = new Uint8Array(18); crypto.getRandomValues(a); return Array.from(a, b => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[b % 57]).join('') + '_' + Date.now().toString(36); };
const appUrl = () => location.origin + location.pathname;

let auth, db, user = null, unsubs = [], synced = null, meta = null, pushTimer = null, renderTimer = null;

// Fremdes / geteiltes Gerät: nichts dauerhaft speichern (Anmeldung nur bis zum Schließen des Tabs, keine Offline-Kopie)
const SHARED = (() => { try { return sessionStorage.getItem('fs_shared') === '1'; } catch(_){ return false; } })();
function init(){
  const app = initializeApp(cfg);
  // App Check: nur Anfragen von dieser Web-App werden angenommen (aktiv, sobald ein reCAPTCHA-Schlüssel eingetragen ist)
  if (cfg.appCheckKey && !cfg.emulator && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)){
    try { initializeAppCheck(app, {provider:new ReCaptchaEnterpriseProvider(cfg.appCheckKey), isTokenAutoRefreshEnabled:true}); }
    catch(e){ console.warn('App Check nicht aktiv:', e); }
  }
  auth = initializeAuth(app, {persistence:SHARED ? [browserSessionPersistence] : [indexedDBLocalPersistence, browserLocalPersistence], popupRedirectResolver:browserPopupRedirectResolver});
  db = initializeFirestore(app, cfg.emulator || SHARED ? {localCache:memoryLocalCache()} : {localCache:persistentLocalCache({tabManager:persistentMultipleTabManager()})});
  if (cfg.emulator){
    const h = cfg.emulatorHost || location.hostname;
    connectAuthEmulator(auth, `http://${h}:9099`, {disableWarnings:true});
    connectFirestoreEmulator(db, h, 8080);
  }
  // Einladungslink merken (…#join=FAMILIE~CODE), auch über die Anmeldung hinweg
  const m = location.hash.match(/join=([A-Za-z0-9_-]+)~([A-Za-z0-9_-]+)/);
  if (m){ localStorage.setItem('fs_join', m[1] + '~' + m[2]); history.replaceState(null, '', appUrl()); }
  // Rückkehr über den E-Mail-Anmeldelink
  if (isSignInWithEmailLink(auth, location.href)){
    let email = localStorage.getItem('fs_email');
    if (!email) email = prompt('Zur Bestätigung bitte deine E-Mail-Adresse eingeben:');
    if (email) signInWithEmailLink(auth, email, location.href)
      .then(() => { localStorage.removeItem('fs_email'); history.replaceState(null, '', appUrl()); })
      .catch(() => alert('Der Anmeldelink ist ungültig oder abgelaufen. Bitte einen neuen anfordern.'));
  }
  Cloud.configured = true;
  $('#bAccount').onclick = () => user ? openAccount() : showLogin(true);
  let wasIn = false;
  onAuthStateChanged(auth, u => {
    // in einem anderen Tab abgemeldet: neu laden, damit keine Familiendaten sichtbar bleiben und die Offline-Kopie gelöscht werden kann
    if (!u && wasIn && !signingOut) return location.reload();
    wasIn = !!u;
    user = u; Cloud.signedIn = !!u;
    $('#bAccount').hidden = false;
    $('#bAccount').textContent = u ? '☁ ' + firstName(u) : '☁ Anmelden';
    $('#bAccount').title = u ? 'Konto, Familien und Mitglieder' : 'Anmelden, um Stammbäume online zu speichern und zu teilen';
    if (u) afterLogin();
    else { closeTree(); showLogin(); }
  });
}
/* Eintrag „Einladen & Zugriffe“ im Teilen-Menü bzw. Hinweis im lokalen Modus */
Cloud.shareClick = () => Cloud.active ? openMembers() : user ? openFamilies() : showLogin(true);
const firstName = u => ((u.displayName || u.email || 'Konto').split(/[\s@]/)[0]).slice(0, 18);
const myEntry = () => ({role:'', name:(user.displayName || '').slice(0, 120), email:(user.email || '').slice(0, 200)});

/* ---------- Anmeldung ---------- */
async function localInfo(){
  try { const last = await store.get('last'), d = last && await store.get('tree:' + last); return d && d.persons && d.persons[d.rootId] ? d : null; } catch(_){ return null; }
}
/* closable = aus dem lokalen Modus aufgerufen: Schließen führt zurück zum lokalen Stammbaum */
function showLogin(closable = false){
  const pend = localStorage.getItem('fs_join');
  const m = openModal(`<h2>Familienstammbaum</h2>
    ${pend ? '<p class="info"><b>Du wurdest zu einer Familie eingeladen.</b> Melde dich an, um beizutreten.</p>' : ''}
    <p>Melde dich an, um Stammbäume <b>online zu speichern</b> und mit deiner Familie zu teilen. Nur Personen, die du einlädst, haben Zugriff.</p>
    <div class="acts" style="justify-content:flex-start;position:static;margin-top:10px"><button type="button" class="btn primary" id="lgGoogle">Mit Google anmelden</button></div>
    <form id="lgMailF" style="margin-top:16px"><label>Oder Anmeldelink per E-Mail<input type="email" id="lgMail" required placeholder="name@beispiel.de" autocomplete="email" style="display:block;width:100%;margin-top:3px;border:1px solid var(--line);border-radius:7px;padding:7px 9px;font-size:14px"></label>
      <button class="btn" style="margin-top:8px">Link senden</button><p class="hint-s" id="lgMsg"></p></form>
    <label class="ck" style="display:flex;gap:8px;align-items:flex-start;margin-top:14px;font-size:13.5px"><input type="checkbox" id="lgShared"${SHARED ? ' checked' : ''} style="margin-top:3px"> <span><b>Fremdes oder geteiltes Gerät</b><br><small>Nichts auf diesem Gerät speichern. Die Anmeldung endet, wenn du den Tab schließt.</small></span></label>
    <p class="hint-s" id="lgLocalInfo"></p>
    <div class="acts">${closable ? '<button type="button" class="btn" data-close>Abbrechen</button>' : '<button type="button" class="btn left" id="lgLocal">Ohne Anmeldung nur auf diesem Gerät</button>'}</div>`, {closable});
  const cl = m.querySelector('[data-close]'); if (cl) cl.onclick = closeModal;
  localInfo().then(d => { const el = m.querySelector('#lgLocalInfo'); if (d && el) el.innerHTML = `Auf diesem Gerät gibt es einen nur lokal gespeicherten Stammbaum: <b>${esc(d.title || 'Stammbaum')}</b> (${Object.keys(d.persons).length} Personen). Nach der Anmeldung kannst du ihn als Online-Familie übernehmen.`; });
  // Umschalten braucht einen Neustart der Verbindung, deshalb wird die Seite neu geladen (vor der Anmeldung, es geht nichts verloren)
  m.querySelector('#lgShared').onchange = e => { try { e.target.checked ? sessionStorage.setItem('fs_shared', '1') : sessionStorage.removeItem('fs_shared'); } catch(_){} location.reload(); };
  m.querySelector('#lgGoogle').onclick = async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); }
    catch(e){
      if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') signInWithRedirect(auth, new GoogleAuthProvider());
      else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') alert('Anmeldung fehlgeschlagen: ' + (e.code || e.message));
    }
  };
  m.querySelector('#lgMailF').onsubmit = async e => {
    e.preventDefault(); const email = m.querySelector('#lgMail').value.trim(), msg = m.querySelector('#lgMsg');
    try {
      await sendSignInLinkToEmail(auth, email, {url:appUrl(), handleCodeInApp:true});
      localStorage.setItem('fs_email', email);
      msg.textContent = 'Link gesendet. Öffne die E-Mail auf diesem Gerät und tippe auf den Link (auch im Spam-Ordner nachsehen).';
    } catch(err){ msg.textContent = 'Konnte keinen Link senden: ' + (err.code || err.message); }
  };
  const lo = m.querySelector('#lgLocal'); if (lo) lo.onclick = () => { closeModal(); Cloud.active = false; Cloud.localMode = true; window.startLocal(); };
}

async function afterLogin(){
  closeModal();
  checkAdmin();
  const pend = localStorage.getItem('fs_join');
  if (pend){ localStorage.removeItem('fs_join'); const [t, c] = pend.split('~'); return join(t, c); }
  // Anmeldung aus dem lokalen Modus: den geöffneten Stand online übernehmen?
  const wasLocal = Cloud.localMode; Cloud.localMode = false;
  if (wasLocal && S && !Cloud.active && Object.keys(S.persons).length && confirm(`„${S.title}“ (${Object.keys(S.persons).length} Personen) jetzt als gemeinsame Familie online speichern?\n\nDann kannst du andere einladen. „Abbrechen“ lässt ihn nur auf diesem Gerät.`))
    return createFamily(serialize());
  const last = localStorage.getItem('fs_last_' + user.uid);
  if (last && await openTree(last, true)) return;
  openFamilies(true);
}
function openAccount(){
  const m = openModal(`<h2>Konto</h2><p>Angemeldet als <b>${esc(user.displayName || '')}</b> ${esc(user.email || '')}</p>
    <div class="dz" style="border:none;padding-top:0"><button class="btn" id="acFam">Meine Familien…</button>${isAdmin ? `<button class="btn${Cloud.pendingRequests ? ' primary' : ''}" id="acReq">Familien-Anfragen${Cloud.pendingRequests ? ' (' + Cloud.pendingRequests + ')' : ''}…</button>` : ''}${Cloud.active ? '<button class="btn" id="acMem">Mitglieder &amp; Einladen…</button>' : ''}<button class="btn danger" id="acOut">Abmelden</button></div>
    <p class="hint-s">Die Daten liegen geschützt in eurer Firebase-Datenbank. Nur eingeladene Mitglieder einer Familie können sie lesen.</p>
    <div class="acts"><button type="button" class="btn" data-close>Schließen</button></div>`);
  m.querySelector('[data-close]').onclick = closeModal;
  m.querySelector('#acFam').onclick = () => openFamilies();
  if (isAdmin) m.querySelector('#acReq').onclick = openRequests;
  if (Cloud.active) m.querySelector('#acMem').onclick = openMembers;
  m.querySelector('#acOut').onclick = logout;
}
/* Abmelden: Anmeldung beenden und die Offline-Kopie der Familiendaten in diesem Browser löschen */
let signingOut = false;
async function logout(){
  signingOut = true; closeModal();
  openModal('<h2>Abmelden…</h2><p>Die Familiendaten werden von diesem Gerät entfernt.</p>');
  try { localStorage.removeItem('fs_last_' + user.uid); localStorage.removeItem('fs_email'); } catch(_){}
  try { closeTree(); } catch(_){}
  await signOut(auth).catch(() => {});
  let ok = SHARED;
  await terminate(db).catch(() => {});
  // andere offene Tabs laden nach der Abmeldung neu und geben die Datenbank frei, deshalb mehrfach versuchen
  for (let i = 0; i < 8 && !ok; i++){
    try { await clearIndexedDbPersistence(db); ok = true; } catch(_){ await new Promise(r => setTimeout(r, 500)); }
  }
  if (!ok) alert('Abgemeldet. Die Offline-Kopie konnte nicht vollständig gelöscht werden, weil der Stammbaum noch in einem anderen Fenster geöffnet ist. Bitte alle Fenster schließen und dich dort ebenfalls abmelden.');
  try { sessionStorage.removeItem('fs_shared'); } catch(_){}
  location.reload();
}

/* ---------- Familien ---------- */
async function openFamilies(required){
  let list = [];
  try { list = (await getDocs(query(collection(db, 'trees'), where('memberIds', 'array-contains', user.uid)))).docs; }
  catch(e){ alert('Familien konnten nicht geladen werden: ' + (e.code || e.message)); }
  list.sort((a, b) => (a.data().title || '').localeCompare(b.data().title || ''));
  const m = openModal(`<h2>Meine Familien</h2>
    ${list.length ? list.map(d => { const t = d.data(), r = (t.members[user.uid] || {}).role;
      return `<button type="button" class="btn savedrow" data-id="${esc(d.id)}" style="display:block;width:100%;text-align:left;margin-top:8px;padding:10px 12px">
        <b>${esc(t.title || 'Familie')}</b>${d.id === Cloud.treeId ? ' <small>(geöffnet)</small>' : ''}<br><small>${ROLE[r] || ''} · ${(t.memberIds || []).length} Mitglied${(t.memberIds || []).length === 1 ? '' : 'er'}</small></button>`; }).join('')
      : `<p class="empty">Du bist noch in keiner Familie. ${isAdmin ? 'Lege eine neue an' : 'Beantrage eine neue Familie'} oder lass dir einen Einladungslink schicken.</p>`}${isAdmin ? `<p class="hint-s" style="margin-top:12px"><a href="#" id="fmReq">Familien-Anfragen verwalten${Cloud.pendingRequests ? ' (' + Cloud.pendingRequests + ' offen)' : ''}</a></p>` : ''}
    <div class="acts">${required && !Cloud.active ? '' : '<button type="button" class="btn" data-close>Schließen</button>'}<button type="button" class="btn primary" id="fmNew">＋ Neue Familie</button></div>`, {closable:!required || Cloud.active});
  const c = m.querySelector('[data-close]'); if (c) c.onclick = closeModal;
  m.querySelectorAll('.savedrow').forEach(b => b.onclick = () => { closeModal(); openTree(b.dataset.id); });
  m.querySelector('#fmNew').onclick = () => newFamilyClick();
  const fr = m.querySelector('#fmReq'); if (fr) fr.onclick = e => { e.preventDefault(); openRequests(); };
}
Cloud.openFamilies = () => openFamilies();

function openNewFamily(a){
  const ap = a && a.status === 'approved' ? a : null;
  const m = openModal(`<form><h2>Neue Familie anlegen</h2>
    ${ap ? `<p class="info">Deine Anfrage für <b>„${esc(ap.title)}“</b> wurde freigegeben. Du kannst jetzt eine Familie anlegen.</p>` : ''}
    <label>Name der Familie<input type="text" name="title" required placeholder="z. B. Familie Muster" value="${ap ? esc(ap.title) : ''}"></label>
    <label>Wurzelperson (älteste Person, mit der der Baum beginnt)<input type="text" name="root" placeholder="Vor- und Nachname"></label>
    <p class="hint-s">Oder einen vorhandenen Stand übernehmen:</p>
    <div class="dz" style="border:none;padding-top:0"><button type="button" class="btn" id="nfFile">Aus Datei (.html / .json)…</button><button type="button" class="btn" id="nfLocal">Aus diesem Browser…</button></div>
    <div class="err"></div>
    <div class="acts"><button type="button" class="btn" data-back>Zurück</button><button class="btn primary">Anlegen</button></div></form>`, {closable:Cloud.active});
  m.querySelector('[data-back]').onclick = () => openFamilies();
  m.querySelector('#nfFile').onclick = () => $('#fileOpen').click();
  m.querySelector('#nfLocal').onclick = pickLocalState;
  m.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const title = m.querySelector('[name=title]').value.trim(), root = m.querySelector('[name=root]').value.trim();
    if (!root){ m.querySelector('.err').textContent = 'Bitte die Wurzelperson eintragen.'; return; }
    const pid = uid('p');
    createFamily({title, rootId:pid, persons:{[pid]:{id:pid, name:root, gender:'', birth:'', death:'', birthPlace:'', notes:'', photo:null, dx:0, dy:0}}, unions:[], settings:{}, photos:{}});
  };
}
async function pickLocalState(){
  const keys = ((await store.keys()) || []).filter(k => /^tree:/.test(k));
  const trees = (await Promise.all(keys.map(k => store.get(k)))).filter(d => d && d.persons && d.persons[d.rootId]);
  const m = openModal(`<h2>Stand aus diesem Browser übernehmen</h2>
    ${trees.length ? trees.map((d, i) => `<button type="button" class="btn savedrow" data-i="${i}" style="display:block;width:100%;text-align:left;margin-top:8px;padding:10px 12px"><b>${esc(d.title || 'Stammbaum')}</b><br><small>${Object.keys(d.persons).length} Personen</small></button>`).join('') : '<p class="empty">In diesem Browser ist kein Stand gespeichert.</p>'}
    <div class="acts"><button type="button" class="btn" data-back>Zurück</button></div>`, {closable:Cloud.active});
  m.querySelector('[data-back]').onclick = openNewFamily;
  m.querySelectorAll('.savedrow').forEach(b => b.onclick = () => createFamily(trees[+b.dataset.i]));
}
/* ---------- Freigabe neuer Familien (damit der Speicher nicht ausufert) ---------- */
let isAdmin = false;
async function checkAdmin(){
  try { isAdmin = (await getDoc(doc(db, 'admins', user.uid))).exists(); } catch(_){ isAdmin = false; }
  Cloud.isAdmin = isAdmin;
  if (isAdmin) refreshRequests();
}
async function refreshRequests(){
  try {
    const n = (await getDocs(query(collection(db, 'approvals'), where('status', '==', 'pending')))).size;
    Cloud.pendingRequests = n;
    $('#bAccount').textContent = '☁ ' + firstName(user) + (n ? ` · ${n} Anfrage${n === 1 ? '' : 'n'}` : '');
    if (n) status(`${n} offene Familien-Anfrage${n === 1 ? '' : 'n'}: unter „☁ Konto“ freigeben`);
  } catch(_){}
}
async function myApproval(){
  try { const d = await getDoc(doc(db, 'approvals', user.uid)); return d.exists() ? d.data() : null; } catch(_){ return null; }
}
const fmtDay = ts => ts && ts.toDate ? ts.toDate().toLocaleDateString('de-DE') : '';
async function newFamilyClick(){
  if (isAdmin) return openNewFamily();
  const a = await myApproval();
  if (a && a.status === 'approved') return openNewFamily(a);
  if (a && a.status === 'pending') return showPending(a);
  openRequest(a);
}
function showPending(a){
  const m = openModal(`<h2>Anfrage wartet auf Freigabe</h2>
    <p>Deine Anfrage für <b>„${esc(a.title)}“</b>${fmtDay(a.at) ? ' vom ' + fmtDay(a.at) : ''} ist noch nicht freigegeben. Schau später wieder vorbei, die Freigabe erscheint dann hier.</p>
    <p class="hint-s">In der Zwischenzeit kannst du über einen Einladungslink einer bestehenden Familie beitreten.</p>
    <div class="acts"><button type="button" class="btn danger left" id="rqDel">Anfrage zurückziehen</button><button type="button" class="btn" data-back>Zurück</button></div>`, {closable:Cloud.active});
  m.querySelector('[data-back]').onclick = () => openFamilies();
  m.querySelector('#rqDel').onclick = async () => {
    if (!confirm('Anfrage zurückziehen?')) return;
    await deleteDoc(doc(db, 'approvals', user.uid)).catch(e => alert('Fehler: ' + (e.code || e.message)));
    openFamilies();
  };
}
function openRequest(prev, title){
  const m = openModal(`<form><h2>Neue Familie beantragen</h2>
    <p>Neue Familien werden vom Betreiber freigegeben, damit der Speicher nicht überlastet wird. Nach der Freigabe kannst du die Familie hier anlegen${S && Object.keys(S.persons).length > 1 ? ' und deinen Stand aus diesem Browser übernehmen' : ''}.</p>
    ${prev && prev.status === 'rejected' ? `<p class="info">Deine letzte Anfrage („${esc(prev.title)}“) wurde nicht freigegeben.</p>` : ''}
    <label>Name der Familie<input type="text" name="title" required maxlength="200" placeholder="z. B. Familie Muster" value="${esc(title || '')}"></label>
    <label>Kurze Nachricht (optional)<textarea name="note" rows="3" maxlength="500" placeholder="Wer bist du, für wen ist der Stammbaum?"></textarea></label>
    <div class="err"></div>
    <div class="acts"><button type="button" class="btn" data-back>Zurück</button><button class="btn primary">Anfrage senden</button></div></form>`, {closable:Cloud.active});
  m.querySelector('[data-back]').onclick = () => openFamilies();
  m.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const t = m.querySelector('[name=title]').value.trim().slice(0, 200), note = m.querySelector('[name=note]').value.trim().slice(0, 500);
    if (!t) return;
    const data = {email:user.email || '', name:(user.displayName || '').slice(0, 120), title:t, note, at:serverTimestamp(), status:'pending'};
    try { await setDoc(doc(db, 'approvals', user.uid), data); }
    catch(err){ m.querySelector('.err').textContent = 'Anfrage konnte nicht gesendet werden: ' + (err.code || err.message); return; }
    status('Anfrage gesendet ✓');
    showPending({...data, at:null});
  };
}
async function openRequests(){
  let docs = [];
  try { docs = (await getDocs(collection(db, 'approvals'))).docs; }
  catch(e){ alert('Anfragen konnten nicht geladen werden: ' + (e.code || e.message)); return; }
  const byAt = (a, b) => ((b.data().at && b.data().at.toMillis()) || 0) - ((a.data().at && a.data().at.toMillis()) || 0);
  const pend = docs.filter(d => d.data().status === 'pending').sort(byAt), appr = docs.filter(d => d.data().status === 'approved').sort(byAt);
  const used = docs.filter(d => d.data().status === 'used').length, rej = docs.filter(d => d.data().status === 'rejected').length;
  const who = a => `<b>${esc(a.title)}</b><br><small>${esc(a.name || '')}${a.name ? ' · ' : ''}${esc(a.email || '')} · ${fmtDay(a.at)}</small>${a.note ? `<br><small style="white-space:pre-wrap">„${esc(a.note)}“</small>` : ''}`;
  const m = openModal(`<h2>Familien-Anfragen</h2>
    ${pend.length ? pend.map(d => `<div class="memrow"><div class="who">${who(d.data())}</div><button class="btn small primary" data-ok="${esc(d.id)}">Freigeben</button><button class="btn small" data-no="${esc(d.id)}">Ablehnen</button></div>`).join('') : '<p class="empty">Keine offenen Anfragen.</p>'}
    ${appr.length ? `<h3>Freigegeben, noch nicht angelegt</h3>${appr.map(d => `<div class="memrow"><div class="who">${who(d.data())}</div><button class="btn small" data-no="${esc(d.id)}">Zurücknehmen</button></div>`).join('')}` : ''}
    <p class="hint-s">Eine Freigabe erlaubt genau eine Familie. Bisher angelegt: ${used}, abgelehnt: ${rej}. Weitere Admins trägst du in der Firebase-Konsole in der Sammlung „admins“ ein.</p>
    <div class="acts"><button type="button" class="btn" data-close>Schließen</button></div>`);
  m.querySelector('[data-close]').onclick = closeModal;
  const decide = (id, st) => updateDoc(doc(db, 'approvals', id), {status:st, decidedAt:serverTimestamp()})
    .then(() => { status(st === 'approved' ? 'Freigegeben ✓' : 'Abgelehnt'); refreshRequests(); openRequests(); })
    .catch(e => alert('Fehler: ' + (e.code || e.message)));
  m.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => decide(b.dataset.ok, 'approved'));
  m.querySelectorAll('[data-no]').forEach(b => b.onclick = () => { if (confirm('Anfrage ablehnen bzw. Freigabe zurücknehmen?')) decide(b.dataset.no, 'rejected'); });
}
Cloud.openRequests = () => openRequests();

Cloud.importFamily = data => {
  if (!confirm(`„${data.title || 'Stammbaum'}“ als neue gemeinsame Familie anlegen?\n\nDie Daten werden in eure geschützte Online-Datenbank übertragen.`)) return;
  createFamily(data);
};

/* Datenbank-Darstellung einer Person / Beziehung (nur bekannte Felder) */
const personDoc = p => ({name:String(p.name || '').slice(0, 200), gender:['', 'm', 'f', 'd'].includes(p.gender) ? p.gender : '', birth:String(p.birth || '').slice(0, 60),
  death:String(p.death || '').slice(0, 60), birthPlace:String(p.birthPlace || '').slice(0, 200), notes:String(p.notes || '').slice(0, 5000),
  photo:p.photo && ID_RE.test(p.photo) ? p.photo : null, dx:Math.round(+p.dx || 0), dy:Math.round(+p.dy || 0)});
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const unionDoc = u => ({partners:(u.partners || []).slice(0, 2), children:(u.children || []).slice(0, 60), type:String(u.type || 'married').slice(0, 20), married:String(u.married || '').slice(0, 60), color:COLOR_RE.test(u.color || '') ? u.color : ''});
const SETTING_KEYS = {lineStyle:['straight', 'square', 'curve'], cardStyle:['o', 'h', 'v'], paper:['A4', 'A3', 'A2', 'A1', 'A0'], orient:['auto', 'portrait', 'landscape'], lineMode:['family', 'soft', 'single'], pairStack:['0', '1', '2']};
// von Hand verschobene Kanten eckiger Linien: {Familie: {b, p, k:{Kind: Wert}}}, nur Zahlen
function cleanLineAdj(v){
  const num = x => typeof x === 'number' && isFinite(x) && x !== 0, cl = x => Math.max(-5000, Math.min(5000, Math.round(x))), o = {};
  for (const id in v){
    if (!ID_RE.test(id)) continue;
    const a = v[id] || {}, e = {};
    if (num(a.b)) e.b = cl(a.b); if (num(a.p)) e.p = cl(a.p);
    if (a.k && typeof a.k === 'object'){ const k = {}; for (const c in a.k) if (ID_RE.test(c) && num(a.k[c])) k[c] = cl(a.k[c]); if (Object.keys(k).length) e.k = k; }
    if (Object.keys(e).length) o[id] = e;
  }
  return o;
}
function cleanSettings(st){
  const o = {};
  for (const k in st || {}){
    const v = st[k];
    if (SETTING_KEYS[k]){ if (SETTING_KEYS[k].includes(v)) o[k] = v; }
    else if (['lineColor', 'partnerColor'].includes(k)){ if (COLOR_RE.test(v)) o[k] = v; }
    else if (k === 'lineWidth'){ if (typeof v === 'number' && isFinite(v)) o[k] = Math.max(1, Math.min(6, v)); }
    else if (['photo', 'margin', 'rowGap', 'gapPct', 'stack', 'fitV'].includes(k)){ if (typeof v === 'number' && isFinite(v)) o[k] = Math.max(0, Math.min(400, v)); }
    else if (['showNames', 'showNotes', 'printTitle', 'ageOrder', 'autoFit', 'stackAll'].includes(k)){ if (typeof v === 'boolean') o[k] = v; }
    else if (k === 'lineAdj' && v && typeof v === 'object') o[k] = cleanLineAdj(v);
  }
  return o;
}
const metaOf = () => ({title:String(S.title || 'Stammbaum').slice(0, 200), rootId:S.rootId || null, settings:cleanSettings(S.settings)});

async function createFamily(src){
  if (!isAdmin){
    const a = await myApproval();
    if (!a || a.status !== 'approved') return a && a.status === 'pending' ? showPending(a) : openRequest(a, src && src.title);
  }
  closeModal(); status('Familie wird angelegt…');
  try {
    // Kennungen absichern (Datenbank erlaubt nur Buchstaben, Ziffern, _ und -)
    const map = {}, fix = id => map[id] || (map[id] = ID_RE.test(id) ? id : uid('p'));
    const persons = {}; Object.values(src.persons || {}).forEach(p => persons[fix(p.id)] = p);
    const unions = (src.unions || []).map(u => ({...u, id:ID_RE.test(u.id || '') ? u.id : uid('u'), partners:(u.partners || []).map(fix), children:(u.children || []).map(fix)}));
    const photos = {}; Object.entries(src.photos || {}).forEach(([k, v]) => { if (ID_RE.test(k) && PHOTO_RE.test(v)) photos[k] = v; });
    const ref = doc(collection(db, 'trees'));
    const title = (src.title || 'Familie').slice(0, 200);
    const fb = writeBatch(db);
    fb.set(ref, {title, rootId:fix(src.rootId), settings:cleanSettings(src.settings), members:{[user.uid]:{...myEntry(), role:'owner'}}, memberIds:[user.uid], ownerIds:[user.uid], updatedAt:serverTimestamp(), updatedBy:user.uid});
    if (!isAdmin) fb.update(doc(db, 'approvals', user.uid), {status:'used', tree:ref.id});
    await fb.commit();
    const ops = [];
    Object.entries(persons).forEach(([id, p]) => ops.push([doc(db, 'trees', ref.id, 'persons', id), personDoc(p), 1]));
    unions.forEach(u => ops.push([doc(db, 'trees', ref.id, 'unions', u.id), unionDoc(u), 1]));
    Object.entries(photos).forEach(([k, v]) => ops.push([doc(db, 'trees', ref.id, 'photos', k), {data:v}, v.length / 1000]));
    await runOps(ops);
    status('Familie „' + title + '“ angelegt ✓');
    await openTree(ref.id);
  } catch(e){ console.error(e); alert('Die Familie konnte nicht angelegt werden: ' + (e.code || e.message)); }
}
/* Schreibvorgänge in Paketen (max. 400 Einträge bzw. ca. 7 MB pro Paket) */
async function runOps(ops){
  let b = writeBatch(db), n = 0, size = 0; const commits = [];
  for (const [ref, data, kb] of ops){
    if (n >= 400 || size + (kb || 1) > 7000){ commits.push(b.commit()); b = writeBatch(db); n = 0; size = 0; }
    if (data === null) b.delete(ref); else b.set(ref, data);
    n++; size += kb || 1;
  }
  if (n) commits.push(b.commit());
  return Promise.all(commits);
}

/* ---------- Familie öffnen und live abgleichen ---------- */
function closeTree(){
  unsubs.forEach(u => u()); unsubs = []; clearTimeout(pushTimer);
  Cloud.active = false; Cloud.treeId = null; synced = null; meta = null;
  Cloud.me = null; Cloud.meReady = false; Cloud.meErr = false;
}
async function openTree(id, quiet){
  if (!ID_RE.test(id || '')) return false;
  closeTree();
  const tref = doc(db, 'trees', id);
  let first;
  try { first = await getDoc(tref); } catch(e){ if (!quiet) alert('Kein Zugriff auf diese Familie.'); return false; }
  if (!first.exists() || !(first.data().memberIds || []).includes(user.uid)){ if (!quiet) alert('Kein Zugriff auf diese Familie.'); return false; }
  status('Familie wird geladen…');
  const parts = {persons:{}, unions:{}, photos:{}};
  let ready = false;
  synced = {persons:{}, unions:{}, photos:new Set(), meta:''};
  const waitFor = [];
  const listen = (name, onChange) => waitFor.push(new Promise((res, rej) => {
    unsubs.push(onSnapshot(collection(db, 'trees', id, name), snap => {
      if (!ready){ snap.docs.forEach(d => parts[name][d.id] = d.data()); res(); return; }
      let touched = false;
      snap.docChanges().forEach(ch => { if (!ch.doc.metadata.hasPendingWrites && onChange(ch.type, ch.doc.id, ch.doc.data())) touched = true; });
      if (touched) scheduleRender();
    }, err => { rej(err); lostAccess(err); }));
  }));
  listen('persons', (type, pid, data) => {
    if (!ID_RE.test(pid)) return false;
    if (type === 'removed'){ delete synced.persons[pid]; if (!S.persons[pid]) return false; delete S.persons[pid]; return true; }
    const d = personDoc(data), j = stable(d);
    if (synced.persons[pid] === j) return false;
    synced.persons[pid] = j; S.persons[pid] = {...d, id:pid}; return true;
  });
  listen('unions', (type, uId, data) => {
    if (!ID_RE.test(uId)) return false;
    const i = S.unions.findIndex(u => u.id === uId);
    if (type === 'removed'){ delete synced.unions[uId]; if (i < 0) return false; S.unions.splice(i, 1); return true; }
    const d = unionDoc(data), j = stable(d);
    if (synced.unions[uId] === j) return false;
    synced.unions[uId] = j; const u = {...d, id:uId};
    if (i < 0) S.unions.push(u); else S.unions[i] = u; return true;
  });
  listen('photos', (type, k, data) => {
    if (type === 'removed' || !ID_RE.test(k) || !PHOTO_RE.test(data.data || '')) return false;
    synced.photos.add(k); if (PHOTOS[k] === data.data) return false; PHOTOS[k] = data.data; return true;
  });
  waitFor.push(new Promise((res, rej) => {
    unsubs.push(onSnapshot(tref, snap => {
      if (!snap.exists()){ lostAccess(); return; }
      const d = snap.data();
      if (!(d.memberIds || []).includes(user.uid)){ lostAccess(); return; }
      meta = d;
      if (!ready){ res(); return; }
      if (snap.metadata.hasPendingWrites) return;
      const role = (d.members[user.uid] || {}).role;
      if (role !== Cloud.role){ setRole(role); status('Deine Rolle wurde geändert: ' + (ROLE[role] || role)); }
      const m = {title:String(d.title || '').slice(0, 200), rootId:d.rootId || null, settings:cleanSettings(d.settings)};
      const j = stable({...m, settings:stable(m.settings)});
      if (j === synced.meta) return;
      synced.meta = j; S.title = m.title; S.rootId = m.rootId; S.settings = Object.assign({}, DEFAULT_SETTINGS, m.settings);
      scheduleRender();
    }, err => { rej(err); lostAccess(err); }));
  }));
  // eigene Zuordnung (wer bin ich im Stammbaum); ein Fehler hier (z. B. alte Regeln) blockiert das Öffnen nicht
  Cloud.uid = user.uid; Cloud.userName = (user.displayName || '').slice(0, 120);
  waitFor.push(new Promise(res => {
    unsubs.push(onSnapshot(doc(db, 'trees', id, 'links', user.uid), snap => {
      const p = snap.exists() && typeof snap.data().person === 'string' ? snap.data().person : null;
      const changed = Cloud.meReady && p !== Cloud.me;
      Cloud.me = p; Cloud.meReady = true; res();
      if (changed && Cloud.active && window.meChanged) meChanged();
    }, err => { console.warn('Zuordnung nicht lesbar', err); Cloud.meErr = true; Cloud.meReady = true; res(); }));
  }));
  try { await Promise.all(waitFor); } catch(e){ return false; }
  // Aufbauen
  const persons = {};
  Object.entries(parts.persons).forEach(([pid, d]) => { if (!ID_RE.test(pid)) return; const pd = personDoc(d); persons[pid] = {...pd, id:pid}; synced.persons[pid] = stable(pd); });
  const unions = [];
  Object.entries(parts.unions).forEach(([uId, d]) => { if (!ID_RE.test(uId)) return; const ud = unionDoc(d); unions.push({...ud, id:uId}); synced.unions[uId] = stable(ud); });
  const photos = {};
  Object.entries(parts.photos).forEach(([k, d]) => { if (ID_RE.test(k) && PHOTO_RE.test(d.data || '')){ photos[k] = d.data; synced.photos.add(k); } });
  const mm = {title:String(meta.title || '').slice(0, 200), rootId:meta.rootId || null, settings:cleanSettings(meta.settings)};
  synced.meta = stable({...mm, settings:stable(mm.settings)});
  ready = true;
  Cloud.active = true; Cloud.treeId = id;
  load({treeId:id, title:mm.title, rootId:mm.rootId, persons, unions, settings:mm.settings, photos});
  setRole((meta.members[user.uid] || {}).role);
  closeModal(); fullRender(false); fitView();
  localStorage.setItem('fs_last_' + user.uid, id);
  status('„' + S.title + '“ geöffnet ✓');
  if (!READONLY) push(); // Bereinigungen beim Laden (z. B. alte Notizen) speichern
  setTimeout(() => { if (Cloud.treeId === id && window.meOnOpen) meOnOpen(); }, 400);
  return true;
}
function setRole(r){
  Cloud.role = r; READONLY = r !== 'owner' && r !== 'editor';
  applyReadonlyUI(); if (S) renderPanel();
}
function lostAccess(err){
  if (!Cloud.active) return;
  console.warn(err);
  closeTree(); localStorage.removeItem('fs_last_' + (user && user.uid));
  alert('Du hast keinen Zugriff mehr auf diese Familie (gelöscht oder Zugriff entzogen).');
  openFamilies(true);
}
function scheduleRender(){ clearTimeout(renderTimer); renderTimer = setTimeout(() => { if (Cloud.active) remoteRender(); }, 60); }

/* Eigene Änderungen übertragen: nur das, was sich wirklich geändert hat */
Cloud.changed = () => { clearTimeout(pushTimer); pushTimer = setTimeout(push, 350); };
function push(){
  if (!Cloud.active || READONLY || !synced) return;
  const id = Cloud.treeId, ops = [];
  for (const pid in S.persons){
    if (!ID_RE.test(pid)) continue;
    const d = personDoc(S.persons[pid]), j = stable(d);
    if (synced.persons[pid] !== j){ ops.push([doc(db, 'trees', id, 'persons', pid), d, 1]); synced.persons[pid] = j; }
  }
  for (const pid in synced.persons) if (!S.persons[pid]){ ops.push([doc(db, 'trees', id, 'persons', pid), null, 1]); delete synced.persons[pid]; }
  const have = new Set();
  S.unions.forEach(u => {
    if (!ID_RE.test(u.id || '')) u.id = uid('u');
    have.add(u.id);
    const d = unionDoc(u), j = stable(d);
    if (synced.unions[u.id] !== j){ ops.push([doc(db, 'trees', id, 'unions', u.id), d, 1]); synced.unions[u.id] = j; }
  });
  for (const uId in synced.unions) if (!have.has(uId)){ ops.push([doc(db, 'trees', id, 'unions', uId), null, 1]); delete synced.unions[uId]; }
  Object.values(S.persons).forEach(p => {
    const k = p.photo;
    if (k && ID_RE.test(k) && !synced.photos.has(k) && PHOTO_RE.test(PHOTOS[k] || '')){ ops.push([doc(db, 'trees', id, 'photos', k), {data:PHOTOS[k]}, PHOTOS[k].length / 1000]); synced.photos.add(k); }
  });
  const m = metaOf(), mj = stable({...m, settings:stable(m.settings)});
  const metaChanged = mj !== synced.meta; synced.meta = mj;
  if (!ops.length && !metaChanged) return;
  status(navigator.onLine === false ? 'Offline – Änderungen werden übertragen, sobald wieder Internet da ist' : 'Wird gespeichert…');
  const jobs = [runOps(ops)];
  if (metaChanged) jobs.push(updateDoc(doc(db, 'trees', id), {...m, updatedAt:serverTimestamp(), updatedBy:user.uid}));
  return Promise.all(jobs).then(() => { if (Cloud.treeId === id) status('Online gespeichert ✓'); })
    .catch(e => { console.error(e); status('⚠ Speichern fehlgeschlagen: ' + (e.code === 'permission-denied' ? 'keine Berechtigung' : (e.code || e.message)), true); if (Cloud.treeId === id) openTree(id, true); });
}

Cloud.flush = () => { clearTimeout(pushTimer); return push() || Promise.resolve(); };

/* ---------- Wer bin ich im Stammbaum ----------
   links/{uid} = {person}, claims/{person} = {uid}: jede Person höchstens einem Konto zugeordnet, festgelegt bis ein Verwalter löst. */
Cloud.setMe = async pid => {
  if (!Cloud.active || !ID_RE.test(pid || '')) throw new Error('Ungültige Person.');
  const id = Cloud.treeId;
  const cl = await getDoc(doc(db, 'trees', id, 'claims', pid)).catch(() => null);
  if (cl && cl.exists() && cl.data().uid !== user.uid) throw new Error('Diese Person ist schon einem anderen Mitglied zugeordnet.');
  // alte Zuordnung zu einer inzwischen gelöschten Person entfernen
  if (Cloud.me && Cloud.me !== pid && !S.persons[Cloud.me]){
    const b0 = writeBatch(db); b0.delete(doc(db, 'trees', id, 'links', user.uid)); b0.delete(doc(db, 'trees', id, 'claims', Cloud.me));
    await b0.commit().catch(e => console.warn(e));
  }
  const b = writeBatch(db);
  b.set(doc(db, 'trees', id, 'links', user.uid), {person:pid, at:serverTimestamp()});
  b.set(doc(db, 'trees', id, 'claims', pid), {uid:user.uid});
  try { await b.commit(); }
  catch(e){ throw new Error(e.code === 'permission-denied' ? 'Zuordnung nicht möglich: Du bist schon einer Person zugeordnet, oder die Person ist noch nicht online gespeichert. Falls das neu ist: Bitte den Verwalter, die aktuellen Sicherheitsregeln einzuspielen.' : 'Zuordnung fehlgeschlagen: ' + (e.code || e.message)); }
  Cloud.me = pid;
};
// Verwalter (oder man selbst, als Verwalter) löst eine Zuordnung
Cloud.clearLink = async (u, pid) => {
  const id = Cloud.treeId, b = writeBatch(db);
  b.delete(doc(db, 'trees', id, 'links', u)); if (pid && ID_RE.test(pid)) b.delete(doc(db, 'trees', id, 'claims', pid));
  await b.commit();
  if (u === user.uid) Cloud.me = null;
};
async function linksOf(id){
  const out = {};
  try { (await getDocs(collection(db, 'trees', id, 'links'))).docs.forEach(d => { if (typeof d.data().person === 'string') out[d.id] = d.data().person; }); } catch(_){}
  return out;
}

/* ---------- Mitglieder & Einladungen ---------- */
async function openMembers(){
  if (!Cloud.active || !meta) return;
  const id = Cloud.treeId, owner = Cloud.role === 'owner';
  let invites = [];
  if (owner){ try { invites = (await getDocs(collection(db, 'trees', id, 'invites'))).docs.filter(d => d.data().expires.toMillis() > Date.now()); } catch(_){} }
  const mem = Object.entries(meta.members || {}).sort((a, b) => (a[1].role === 'owner' ? -1 : 0) - (b[1].role === 'owner' ? -1 : 0));
  // Verwalter (ältere Familien haben noch keine Liste und genau einen Verwalter)
  const owners = Array.isArray(meta.ownerIds) ? meta.ownerIds.slice() : mem.filter(([, e]) => e.role === 'owner').map(([u]) => u);
  const solo = owners.length <= 1;
  const links = await linksOf(id);
  const linkLine = u => { const p = links[u]; if (!p) return ''; const ok = S.persons[p];
    return `<br><small>im Stammbaum: ${ok ? esc(pname(p)) : '<i>gelöschte Person</i>'}${owner ? ` <a href="#" data-unlink="${esc(u)}" title="Zuordnung lösen">lösen</a>` : ''}</small>`; };
  const m = openModal(`<h2>Mitglieder von „${esc(meta.title || '')}“</h2>
    ${mem.map(([u, e]) => `<div class="memrow"><div class="who"><b>${esc(e.name || e.email || 'Unbekanntes Konto')}</b>${u === user.uid ? ' <small>(du)</small>' : ''}${e.name && e.email ? `<br><small>${esc(e.email)}</small>` : ''}${linkLine(u)}</div>
      ${owner && (e.role !== 'owner' || (isAdmin && u !== user.uid)) ? `<select data-role="${esc(u)}"><option value="editor"${e.role === 'editor' ? ' selected' : ''}>Bearbeiten</option><option value="viewer"${e.role === 'viewer' ? ' selected' : ''}>Nur ansehen</option><option value="owner"${e.role === 'owner' ? ' selected' : ''}>Verwalter</option></select>${e.role !== 'owner' ? `<button class="x" data-kick="${esc(u)}" title="Aus der Familie entfernen">×</button>` : ''}`
        : `<small>${ROLE[e.role] || ''}</small>${e.role === 'owner' && u === user.uid && !solo ? '<button class="btn small" id="mbStep" title="Du bleibst Mitglied mit Bearbeitungsrecht">Zurücktreten</button>' : ''}`}</div>`).join('')}
    ${owner ? `<p class="hint-s">${solo ? 'Du kannst Mitglieder zu <b>Verwaltern</b> machen. Sie haben dann dieselben Rechte wie du: einladen, Rollen ändern, Mitglieder entfernen.' : 'Alle Verwalter sind gleichberechtigt. Ein Verwalter kann einen anderen nicht herabstufen oder entfernen, nur selbst zurücktreten. Löschen lässt sich die Familie erst, wenn nur noch ein Verwalter übrig ist.'}${isAdmin && !solo ? ' Als Betreiber der App kannst du anderen Verwaltern die Rolle entziehen.' : ''}</p>` : ''}
    ${owner ? `<h3>Jemanden einladen</h3>
      <p class="hint-s">Erstelle einen Einladungslink und schicke ihn z. B. per WhatsApp oder E-Mail. Wer ihn öffnet, meldet sich an und ist dann Mitglied. Der Link gilt 14 Tage.</p>
      <div class="linkbox"><select id="ivRole" style="width:auto"><option value="editor">darf bearbeiten</option><option value="viewer">darf nur ansehen</option></select><button class="btn primary" id="ivNew">Link erstellen</button></div>
      <div id="ivOut"></div>
      ${invites.length ? `<h3>Offene Einladungen</h3>${invites.map(d => `<div class="memrow"><div class="who">${ROLE[d.data().role]}<br><small>gültig bis ${d.data().expires.toDate().toLocaleDateString('de-DE')}</small></div><button class="btn small" data-revoke="${esc(d.id)}">Widerrufen</button></div>`).join('')}` : ''}`
      : '<p class="hint-s">Neue Mitglieder kann nur der Verwalter der Familie einladen.</p>'}
    <div class="acts">${owner && solo ? '<button type="button" class="btn danger left" id="mbDel">Familie löschen</button>' : '<button type="button" class="btn danger left" id="mbLeave">Familie verlassen</button>'}<button type="button" class="btn" data-close>Schließen</button></div>`);
  m.querySelector('[data-close]').onclick = closeModal;
  const tref = doc(db, 'trees', id);
  // alter Einladungscode im Familien-Dokument (frühere Version) entfernen
  if (owner && meta.joinCode) updateDoc(tref, {joinCode:deleteField()}).catch(() => {});
  // ältere Familie: Verwalterliste einmalig anlegen
  if (owner && !Array.isArray(meta.ownerIds)) updateDoc(tref, {ownerIds:[user.uid]}).catch(() => {});
  const fail = e => { alert('Fehler: ' + (e.code || e.message)); openMembers(); };
  // jede Änderung betrifft genau ein Mitglied (memberChange) und hält die Verwalterliste aktuell
  const change = (u, fields, isOwner) => updateDoc(tref, {...fields, memberChange:u, ownerIds:isOwner ? [...new Set([...owners, u])] : owners.filter(x => x !== u)});
  m.querySelectorAll('[data-role]').forEach(s => s.onchange = () => {
    const u = s.dataset.role, e = meta.members[u];
    if (e.role === 'owner' && s.value !== 'owner' && !confirm(`${e.name || e.email} die Verwalterrolle entziehen?\n\nDas darfst nur du als Betreiber der App. Die Person bleibt Mitglied mit der gewählten Rolle.`)){ s.value = 'owner'; return; }
    if (s.value === 'owner' && e.role !== 'owner' && !confirm(`${e.name || e.email} zum Verwalter machen?\n\nVerwalter haben dieselben Rechte wie du und können danach nur selbst zurücktreten, du kannst sie nicht mehr herabstufen oder entfernen.`)){ s.value = e.role; return; }
    change(u, {[`members.${u}.role`]:s.value}, s.value === 'owner').then(() => { status('Rolle geändert ✓'); if (s.value === 'owner' || e.role === 'owner') openMembers(); }).catch(fail);
  });
  const st = m.querySelector('#mbStep');
  if (st) st.onclick = () => {
    if (!confirm('Als Verwalter zurücktreten? Du bleibst Mitglied und darfst weiter bearbeiten, kannst aber niemanden mehr einladen oder verwalten.')) return;
    change(user.uid, {[`members.${user.uid}.role`]:'editor'}, false).then(() => { status('Zurückgetreten ✓'); closeModal(); }).catch(fail);
  };
  m.querySelectorAll('[data-kick]').forEach(b => b.onclick = async () => {
    const e = meta.members[b.dataset.kick];
    if (!confirm(`${e.name || e.email} aus der Familie entfernen?`)) return;
    const k = b.dataset.kick;
    try { await change(k, {[`members.${k}`]:deleteField(), memberIds:arrayRemove(k)}, false); }
    catch(err){ alert('Fehler: ' + (err.code || err.message)); return openMembers(); }
    if (links[k]) await Cloud.clearLink(k, links[k]).catch(() => {});
    openMembers();
  });
  m.querySelectorAll('[data-unlink]').forEach(a => a.onclick = async ev => {
    ev.preventDefault();
    const u = a.dataset.unlink, e = meta.members[u] || {};
    if (!confirm(`Zuordnung von ${e.name || e.email || 'diesem Mitglied'} zu „${pname(links[u])}“ lösen? Die Person kann sich danach neu zuordnen.`)) return;
    try { await Cloud.clearLink(u, links[u]); status('Zuordnung gelöst ✓'); if (u === user.uid) meChanged(); } catch(err){ alert('Fehler: ' + (err.code || err.message)); }
    openMembers();
  });
  m.querySelectorAll('[data-revoke]').forEach(b => b.onclick = async () => { await deleteDoc(doc(db, 'trees', id, 'invites', b.dataset.revoke)); openMembers(); });
  if (owner){
    m.querySelector('#ivNew').onclick = async () => {
      const code = randomCode(), role = m.querySelector('#ivRole').value;
      try { await setDoc(doc(db, 'trees', id, 'invites', code), {role, expires:Timestamp.fromMillis(Date.now() + 14 * 864e5), createdBy:user.uid}); }
      catch(e){ alert('Einladung fehlgeschlagen: ' + (e.code || e.message)); return; }
      const link = appUrl() + '#join=' + id + '~' + code;
      m.querySelector('#ivOut').innerHTML = `<div class="linkbox"><input type="text" readonly value="${esc(link)}"><button class="btn" id="ivCopy">Kopieren</button>${navigator.share ? '<button class="btn" id="ivShare">Teilen</button>' : ''}</div>`;
      const inp = m.querySelector('#ivOut input'); inp.select();
      m.querySelector('#ivCopy').onclick = () => { navigator.clipboard ? navigator.clipboard.writeText(link).then(() => status('Link kopiert ✓')) : (inp.select(), document.execCommand('copy')); };
      const sh = m.querySelector('#ivShare'); if (sh) sh.onclick = () => navigator.share({title:'Einladung zum Familienstammbaum', text:`Einladung zum Stammbaum „${meta.title}“`, url:link}).catch(() => {});
    };
    if (solo) m.querySelector('#mbDel').onclick = () => deleteFamily(id);
  }
  if (m.querySelector('#mbLeave')) m.querySelector('#mbLeave').onclick = async () => {
    if (!confirm('Diese Familie verlassen? Du siehst sie danach nicht mehr, bis dich jemand erneut einlädt.')) return;
    const mine = links[user.uid];
    closeModal(); closeTree();
    const fields = {[`members.${user.uid}`]:deleteField(), memberIds:arrayRemove(user.uid)};
    let left = true;
    await (owner ? change(user.uid, fields, false) : updateDoc(tref, fields)).catch(e => { left = false; alert('Fehler: ' + (e.code || e.message)); });
    if (left && mine){ const b = writeBatch(db); b.delete(doc(db, 'trees', id, 'links', user.uid)); b.delete(doc(db, 'trees', id, 'claims', mine)); await b.commit().catch(() => {}); }
    localStorage.removeItem('fs_last_' + user.uid); openFamilies(true);
  };
}
Cloud.openMembers = openMembers;

async function deleteFamily(id){
  const t = meta.title || 'Familie';
  if (prompt(`Die Familie „${t}“ wird für ALLE Mitglieder endgültig gelöscht.\n\nTipp: Vorher mit „Teilen“ eine Sicherungsdatei erstellen.\n\nZum Bestätigen den Namen der Familie eintippen:`) !== t) return;
  closeModal(); closeTree(); status('Familie wird gelöscht…');
  try {
    const ops = [];
    for (const sub of ['persons', 'unions', 'photos', 'invites', 'joins', 'links', 'claims']) (await getDocs(collection(db, 'trees', id, sub))).docs.forEach(d => ops.push([d.ref, null, 1]));
    await runOps(ops); await deleteDoc(doc(db, 'trees', id));
    localStorage.removeItem('fs_last_' + user.uid); status('Familie gelöscht');
  } catch(e){ alert('Löschen fehlgeschlagen: ' + (e.code || e.message)); }
  openFamilies(true);
}

async function join(treeId, code){
  if (!ID_RE.test(treeId) || !ID_RE.test(code)){ alert('Der Einladungslink ist ungültig.'); return openFamilies(true); }
  try {
    const inv = await getDoc(doc(db, 'trees', treeId, 'invites', code));
    if (!inv.exists() || inv.data().expires.toMillis() < Date.now()){
      if (await openTree(treeId, true)) return; // schon Mitglied
      alert('Diese Einladung ist abgelaufen oder wurde widerrufen. Bitte um einen neuen Link.'); return openFamilies(true);
    }
    try {
      // Code in einem eigenen Dokument (joins/{uid}), das andere Mitglieder nicht lesen können
      const b = writeBatch(db);
      b.set(doc(db, 'trees', treeId, 'joins', user.uid), {code, at:serverTimestamp()});
      b.update(doc(db, 'trees', treeId), {[`members.${user.uid}`]:{...myEntry(), role:inv.data().role}, memberIds:arrayUnion(user.uid)});
      await b.commit();
    }
    catch(e){ if (!(await openTree(treeId, true))) throw e; return; }
    if (await openTree(treeId)) status('Willkommen! Du bist jetzt Mitglied (' + ROLE[inv.data().role] + ') ✓');
  } catch(e){ console.error(e); alert('Beitritt nicht möglich: ' + (e.code || e.message)); openFamilies(true); }
}

/* Hinweisbox oben im Seitenpanel */
// Zeitpunkt der letzten Änderung (von irgendeinem Mitglied), für die Sicherungs-Erinnerung
Cloud.updatedMs = () => meta && meta.updatedAt && meta.updatedAt.toMillis ? meta.updatedAt.toMillis() : 0;
Cloud.decoratePanel = () => {
  if (selected || group.size) return;
  if (!Cloud.active){
    // lokaler Modus: deutlich zeigen, dass nichts online gespeichert ist, und den Weg zum Teilen anbieten
    if (!Cloud.configured || !S) return;
    const box = document.createElement('div'); box.className = 'cloudbox localbox';
    box.innerHTML = `⚠ <b>Nur auf diesem Gerät gespeichert</b><br><small>Andere sehen diesen Stammbaum nicht. ${user ? 'Speichere ihn als Online-Familie, um Personen einzuladen.' : 'Melde dich an, um ihn online zu speichern und Personen einzuladen.'}</small><br>
      <button class="btn small primary" id="cbUp">${user ? '☁ Als Online-Familie speichern' : '☁ Anmelden &amp; online speichern'}</button>${user ? '<button class="btn small" id="cbFam">Meine Familien</button>' : ''}`;
    $('#panel').prepend(box);
    box.querySelector('#cbUp').onclick = () => {
      if (!user){ Cloud.localMode = true; return showLogin(true); }
      if (confirm(`„${S.title}“ als gemeinsame Familie online speichern? Danach kannst du Personen einladen.`)) createFamily(serialize());
    };
    const f = box.querySelector('#cbFam'); if (f) f.onclick = () => openFamilies();
    return;
  }
  if (!meta) return;
  const el = $('#panel'), n = (meta.memberIds || []).length;
  const box = document.createElement('div'); box.className = 'cloudbox';
  box.innerHTML = `☁ <b>Gemeinsame Familie</b> · ${n} Mitglied${n === 1 ? '' : 'er'} · deine Rolle: <b>${ROLE[Cloud.role] || ''}</b>${READONLY ? '<br><small>Du kannst ansehen und drucken, aber nichts ändern.</small>' : '<br><small>Änderungen werden automatisch für alle gespeichert.</small>'}<br>
    <button class="btn small${Cloud.role === 'owner' ? ' primary' : ''}" id="cbMem">${Cloud.role === 'owner' ? 'Personen einladen &amp; Zugriffe' : 'Mitglieder'}</button><button class="btn small" id="cbFam">Familie wechseln</button>`;
  el.prepend(box);
  // lokale Speicher-Hinweise sind im Online-Modus nicht relevant
  const sv = el.querySelector('#pSaved'); if (sv) sv.remove();
  const ls = el.querySelector('#lastSaved'); if (ls) ls.parentElement.textContent = 'Wird automatisch online gespeichert. „Teilen“ erstellt zusätzlich eine Sicherungsdatei.';
  box.querySelector('#cbMem').onclick = openMembers; box.querySelector('#cbFam').onclick = () => openFamilies();
};

if (cfg && cfg.apiKey && window.CLOUD_START) init();
