// Prüft die Sicherheitsregeln gegen den Firestore-Emulator:
//   npx firebase emulators:exec --only firestore "node --test tests/rules.test.mjs"
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, collection, query, where, writeBatch, Timestamp, serverTimestamp, arrayUnion, arrayRemove, deleteField } from 'firebase/firestore';

let env;
const ME = {email:'owner@example.com', email_verified:true}, ED = {email:'ed@example.com', email_verified:true}, VI = {email:'vi@example.com', email_verified:true}, EVIL = {email:'evil@example.com', email_verified:true};
const owner = () => env.authenticatedContext('owner', ME).firestore();
const editor = () => env.authenticatedContext('ed', ED).firestore();
const viewer = () => env.authenticatedContext('vi', VI).firestore();
const evil = () => env.authenticatedContext('evil', EVIL).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const CODE_E = 'inviteEditorCode_abcdefgh123', CODE_V = 'inviteViewerCode_abcdefgh456';
/* Beitritt wie in der App: joins/{uid} mit Code + Eintrag als Mitglied in einem Schreibvorgang */
const join = (fsdb, uid, role, email, code) => { const b = writeBatch(fsdb); b.set(doc(fsdb, 'trees/t1/joins/' + uid), {code, at:serverTimestamp()}); b.update(doc(fsdb, 'trees/t1'), {['members.' + uid]:{role, name:'X', email}, memberIds:arrayUnion(uid)}); return b.commit(); };
const person = (name) => ({name, gender:'m', birth:'01.01.1950', death:'', birthPlace:'', notes:'', photo:null, dx:0, dy:0});

before(async () => {
  env = await initializeTestEnvironment({projectId:'demo-stammbaum', firestore:{rules:readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host:'127.0.0.1', port:8080}});
  // „owner“ ist Admin (in der echten Datenbank über die Firebase-Konsole eingetragen)
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'admins/owner'), {note:'Test'}));
});
after(async () => { await env.cleanup(); });

test('Familie anlegen und Mitglieder einladen', async () => {
  const o = owner();
  await assertFails(setDoc(doc(anon(), 'trees/t1'), {title:'X', rootId:null, settings:{}, members:{}, memberIds:[]}));
  // jemand anderen als Verwalter eintragen: verboten
  await assertFails(setDoc(doc(evil(), 'trees/t0'), {title:'X', rootId:null, settings:{}, members:{owner:{role:'owner'}}, memberIds:['owner']}));
  await assertSucceeds(setDoc(doc(o, 'trees/t1'), {title:'Familie Test', rootId:'p1', settings:{photo:84}, members:{owner:{role:'owner', name:'O', email:'owner@example.com'}}, memberIds:['owner']}));
  await assertSucceeds(setDoc(doc(o, 'trees/t1/persons/p1'), person('Opa')));
  await assertSucceeds(setDoc(doc(o, 'trees/t1/invites/' + CODE_E), {role:'editor', expires:Timestamp.fromMillis(Date.now() + 864e5), createdBy:'owner'}));
  await assertSucceeds(setDoc(doc(o, 'trees/t1/invites/' + CODE_V), {role:'viewer', expires:Timestamp.fromMillis(Date.now() + 864e5), createdBy:'owner'}));
  // Einladung als Verwalter oder ewig gültig: verboten
  await assertFails(setDoc(doc(o, 'trees/t1/invites/inviteOwnerCode_xxxxxxxxxx'), {role:'owner', expires:Timestamp.fromMillis(Date.now() + 864e5), createdBy:'owner'}));
  await assertFails(setDoc(doc(o, 'trees/t1/invites/inviteLongCode_xxxxxxxxxxx'), {role:'editor', expires:Timestamp.fromMillis(Date.now() + 400 * 864e5), createdBy:'owner'}));
});

test('Fremde sehen nichts', async () => {
  const e = evil();
  await assertFails(getDoc(doc(e, 'trees/t1')));
  await assertFails(getDoc(doc(e, 'trees/t1/persons/p1')));
  await assertFails(getDocs(collection(e, 'trees/t1/persons')));
  await assertFails(getDocs(collection(e, 'trees/t1/invites')));
  await assertFails(getDocs(collection(e, 'trees')));
  const mine = await assertSucceeds(getDocs(query(collection(e, 'trees'), where('memberIds', 'array-contains', 'evil'))));
  assert.equal(mine.size, 0);
  await assertFails(getDoc(doc(anon(), 'trees/t1/persons/p1')));
  // sich ohne Einladung selbst eintragen
  await assertFails(updateDoc(doc(e, 'trees/t1'), {'members.evil':{role:'owner', name:'E', email:''}, memberIds:arrayUnion('evil')}));
  await assertFails(updateDoc(doc(e, 'trees/t1'), {'members.evil':{role:'editor', name:'E', email:''}, memberIds:arrayUnion('evil'), joinCode:'falscherCode_123456789012'}));
  await assertFails(join(e, 'evil', 'editor', 'evil@example.com', 'falscherCode_123456789012'));
  // alter Weg (Code im Familien-Dokument) funktioniert nicht mehr, auch mit echtem Code
  await assertFails(updateDoc(doc(e, 'trees/t1'), {'members.evil':{role:'viewer', name:'E', email:'evil@example.com'}, memberIds:arrayUnion('evil'), joinCode:CODE_V}));
  // Beitrittsnachweis ohne Beitritt anlegen
  await assertFails(setDoc(doc(e, 'trees/t1/joins/evil'), {code:CODE_V, at:serverTimestamp()}));
  await assertFails(setDoc(doc(e, 'trees/t1/persons/px'), person('Hacker')));
});

test('Beitritt per Einladung mit der eingeladenen Rolle', async () => {
  // mit Viewer-Code als Bearbeiter beitreten: verboten
  await assertFails(join(viewer(), 'vi', 'editor', 'vi@example.com', CODE_V));
  // fremde E-Mail-Adresse in der Mitgliederliste vortäuschen: verboten
  await assertFails(join(viewer(), 'vi', 'viewer', 'owner@example.com', CODE_V));
  await assertSucceeds(join(viewer(), 'vi', 'viewer', 'vi@example.com', CODE_V));
  await assertSucceeds(join(editor(), 'ed', 'editor', 'ed@example.com', CODE_E));
  // Einladungscodes sind für andere Mitglieder unsichtbar, der Verwalter sieht sie
  const t = await assertSucceeds(getDoc(doc(viewer(), 'trees/t1')));
  assert.equal(t.data().joinCode, undefined);
  await assertFails(getDoc(doc(viewer(), 'trees/t1/joins/ed')));
  await assertFails(getDocs(collection(viewer(), 'trees/t1/joins')));
  await assertSucceeds(getDoc(doc(viewer(), 'trees/t1/joins/vi')));
  await assertSucceeds(getDocs(collection(owner(), 'trees/t1/joins')));
  // Mitglied kann seinen Nachweis nicht nachträglich ändern
  await assertFails(setDoc(doc(viewer(), 'trees/t1/joins/vi'), {code:CODE_E, at:serverTimestamp()}));
  const m = await assertSucceeds(getDocs(query(collection(viewer(), 'trees'), where('memberIds', 'array-contains', 'vi'))));
  assert.equal(m.size, 1);
});

test('Rollen: Ansehen vs. Bearbeiten', async () => {
  await assertSucceeds(getDoc(doc(viewer(), 'trees/t1/persons/p1')));
  await assertFails(setDoc(doc(viewer(), 'trees/t1/persons/p2'), person('Kind')));
  await assertFails(updateDoc(doc(viewer(), 'trees/t1'), {title:'geändert'}));
  await assertSucceeds(setDoc(doc(editor(), 'trees/t1/persons/p2'), person('Kind')));
  await assertSucceeds(updateDoc(doc(editor(), 'trees/t1'), {title:'Familie Test 2'}));
  // Bearbeiter darf sich nicht zum Verwalter machen oder andere entfernen
  await assertFails(updateDoc(doc(editor(), 'trees/t1'), {'members.ed.role':'owner'}));
  await assertFails(updateDoc(doc(editor(), 'trees/t1'), {'members.vi':deleteField(), memberIds:arrayRemove('vi')}));
  await assertFails(getDocs(collection(editor(), 'trees/t1/invites')));
  // ungültige Daten
  await assertFails(setDoc(doc(editor(), 'trees/t1/persons/p3'), {...person('X'), extra:'nein'}));
  await assertFails(setDoc(doc(editor(), 'trees/t1/photos/ph1'), {data:'javascript:alert(1)'}));
  await assertFails(setDoc(doc(editor(), 'trees/t1/persons/bad"id'), person('X')));
  await assertSucceeds(setDoc(doc(editor(), 'trees/t1/photos/ph1'), {data:'data:image/jpeg;base64,/9j/4AAQSkZJRg=='}));
  // viele Änderungen in einem Rutsch (wie beim Import)
  const edb = editor(), b = writeBatch(edb); for (let i = 0; i < 120; i++) b.set(doc(edb, 'trees/t1/persons/q' + i), person('P' + i));
  await assertSucceeds(b.commit());
});

test('Verwalter verwaltet Rollen, Mitglieder können austreten', async () => {
  // ältere Familie ohne Verwalterliste: der Verwalter trägt sich ein, niemand sonst
  await assertFails(updateDoc(doc(owner(), 'trees/t1'), {ownerIds:['owner', 'ed']}));
  await assertFails(updateDoc(doc(editor(), 'trees/t1'), {ownerIds:['ed']}));
  await assertSucceeds(updateDoc(doc(owner(), 'trees/t1'), {ownerIds:['owner']}));
  // ohne Angabe, welches Mitglied geändert wird: verboten
  await assertFails(updateDoc(doc(owner(), 'trees/t1'), {'members.vi.role':'editor'}));
  await assertSucceeds(updateDoc(doc(owner(), 'trees/t1'), {'members.vi.role':'editor', memberChange:'vi', ownerIds:['owner']}));
  // Name oder E-Mail eines Mitglieds fälschen: verboten
  await assertFails(updateDoc(doc(owner(), 'trees/t1'), {'members.vi.email':'falsch@example.com', memberChange:'vi', ownerIds:['owner']}));
  await assertSucceeds(setDoc(doc(viewer(), 'trees/t1/persons/p4'), person('Jetzt erlaubt')));
  await assertSucceeds(updateDoc(doc(owner(), 'trees/t1'), {'members.vi':deleteField(), memberIds:arrayRemove('vi'), memberChange:'vi', ownerIds:['owner']}));
  await assertFails(getDoc(doc(viewer(), 'trees/t1/persons/p1')));
  await assertSucceeds(updateDoc(doc(editor(), 'trees/t1'), {'members.ed':deleteField(), memberIds:arrayRemove('ed')}));
  await assertFails(getDoc(doc(editor(), 'trees/t1')));
  // einziger Verwalter kann sich nicht selbst entfernen
  await assertFails(updateDoc(doc(owner(), 'trees/t1'), {'members.owner':deleteField(), memberIds:arrayRemove('owner')}));
  await assertFails(updateDoc(doc(owner(), 'trees/t1'), {'members.owner':deleteField(), memberIds:arrayRemove('owner'), memberChange:'owner', ownerIds:[]}));
  await assertFails(updateDoc(doc(owner(), 'trees/t1'), {'members.owner':deleteField(), memberIds:arrayRemove('owner'), memberChange:'owner', ownerIds:['owner']}));
  // abgelaufene Einladung
  await assertSucceeds(setDoc(doc(owner(), 'trees/t1/invites/expiredCode_xxxxxxxxxxxx'), {role:'editor', expires:Timestamp.fromMillis(Date.now() - 1000), createdBy:'owner'}));
  await assertFails(join(evil(), 'evil', 'editor', 'evil@example.com', 'expiredCode_xxxxxxxxxxxx'));
  // ausgetretenes Mitglied kann mit gültigem Code erneut beitreten
  await assertSucceeds(join(editor(), 'ed', 'editor', 'ed@example.com', CODE_E));
  await assertFails(deleteDoc(doc(evil(), 'trees/t1')));
  await assertSucceeds(deleteDoc(doc(owner(), 'trees/t1/persons/p1')));
});

test('Mehrere Verwalter: gleichberechtigt, aber gegenseitig geschützt', async () => {
  const T = () => 'trees/t1';
  // Rolle und Verwalterliste müssen zusammenpassen
  await assertFails(updateDoc(doc(owner(), T()), {'members.ed.role':'owner', memberChange:'ed', ownerIds:['owner']}));
  await assertFails(updateDoc(doc(owner(), T()), {memberChange:'ed', ownerIds:['owner', 'ed']}));
  await assertSucceeds(updateDoc(doc(owner(), T()), {'members.ed.role':'owner', memberChange:'ed', ownerIds:['owner', 'ed']}));
  // Co-Verwalter darf einladen, Einladungscodes sehen und Rollen ändern
  await assertSucceeds(setDoc(doc(editor(), T() + '/invites/coOwnerInviteCode_xxxx1'), {role:'viewer', expires:Timestamp.fromMillis(Date.now() + 864e5), createdBy:'ed'}));
  await assertSucceeds(getDocs(collection(editor(), T() + '/joins')));
  await assertSucceeds(join(viewer(), 'vi', 'viewer', 'vi@example.com', CODE_V));
  await assertSucceeds(updateDoc(doc(editor(), T()), {'members.vi.role':'editor', memberChange:'vi', ownerIds:['owner', 'ed']}));
  // Co-Verwalter kann den anderen Verwalter weder herabstufen noch entfernen
  await assertFails(updateDoc(doc(editor(), T()), {'members.owner.role':'editor', memberChange:'owner', ownerIds:['ed']}));
  await assertFails(updateDoc(doc(editor(), T()), {'members.owner':deleteField(), memberIds:arrayRemove('owner'), memberChange:'owner', ownerIds:['ed']}));
  await assertFails(updateDoc(doc(editor(), T()), {ownerIds:['ed']}));
  // App-Admin („owner“ ist in admins eingetragen) darf einem anderen Verwalter die Rolle entziehen …
  await assertFails(updateDoc(doc(owner(), T()), {'members.ed':deleteField(), memberIds:arrayRemove('ed'), memberChange:'ed', ownerIds:['owner']}));
  await assertFails(updateDoc(doc(owner(), T()), {'members.ed.role':'editor', memberChange:'ed', ownerIds:['owner', 'ed']}));
  await assertSucceeds(updateDoc(doc(owner(), T()), {'members.ed.role':'editor', memberChange:'ed', ownerIds:['owner']}));
  await assertSucceeds(updateDoc(doc(owner(), T()), {'members.ed.role':'owner', memberChange:'ed', ownerIds:['owner', 'ed']}));
  // … ein Admin ohne Verwalterrolle in dieser Familie aber nicht
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'admins/vi'), {note:'Test'}));
  await assertFails(updateDoc(doc(viewer(), T()), {'members.ed.role':'editor', memberChange:'ed', ownerIds:['owner']}));
  await env.withSecurityRulesDisabled(c => deleteDoc(doc(c.firestore(), 'admins/vi')));
  // jemanden in die Verwalterliste schmuggeln, ohne die Rolle zu ändern
  await assertFails(updateDoc(doc(editor(), T()), {ownerIds:['owner', 'ed', 'vi']}));
  // zwei Mitglieder in einem Schritt ändern: verboten
  await assertFails(updateDoc(doc(owner(), T()), {'members.vi.role':'viewer', 'members.ed.role':'editor', memberChange:'vi', ownerIds:['owner']}));
  // Bearbeiter (kein Verwalter) kann sich nicht selbst hochstufen
  await assertFails(updateDoc(doc(viewer(), T()), {'members.vi.role':'owner', memberChange:'vi', ownerIds:['owner', 'ed', 'vi']}));
  // Familie löschen geht nicht, solange es mehrere Verwalter gibt
  await assertFails(deleteDoc(doc(owner(), T())));
  await assertFails(deleteDoc(doc(editor(), T())));
  // Co-Verwalter tritt selbst zurück
  await assertSucceeds(updateDoc(doc(editor(), T()), {'members.ed.role':'editor', memberChange:'ed', ownerIds:['owner']}));
  await assertFails(getDocs(collection(editor(), T() + '/invites')));
  // einziger Verwalter kann nicht zurücktreten
  await assertFails(updateDoc(doc(owner(), T()), {'members.owner.role':'editor', memberChange:'owner', ownerIds:[]}));
  // Verwalter übergibt und verlässt die Familie
  await assertSucceeds(updateDoc(doc(owner(), T()), {'members.vi.role':'owner', memberChange:'vi', ownerIds:['owner', 'vi']}));
  await assertSucceeds(updateDoc(doc(owner(), T()), {'members.owner':deleteField(), memberIds:arrayRemove('owner'), memberChange:'owner', ownerIds:['vi']}));
  await assertFails(getDoc(doc(owner(), T())));
  // neue Familie mit fremdem Verwalter in der Liste: verboten
  await assertFails(setDoc(doc(owner(), 'trees/t9'), {title:'X', rootId:null, settings:{}, members:{owner:{role:'owner', name:'O', email:'owner@example.com'}}, memberIds:['owner'], ownerIds:['owner', 'evil']}));
  await assertSucceeds(setDoc(doc(owner(), 'trees/t9'), {title:'X', rootId:null, settings:{}, members:{owner:{role:'owner', name:'O', email:'owner@example.com'}}, memberIds:['owner'], ownerIds:['owner']}));
  // jetzt einziger Verwalter: darf löschen
  await assertSucceeds(deleteDoc(doc(viewer(), T())));
});

test('Neue Familie nur mit Freigabe durch einen Admin', async () => {
  const AP = 'approvals/ed', ap = {email:'ed@example.com', name:'Ed', title:'Familie Ed', note:'bitte freigeben', status:'pending'};
  const tree = {title:'Familie Ed', rootId:null, settings:{}, members:{ed:{role:'owner', name:'Ed', email:'ed@example.com'}}, memberIds:['ed'], ownerIds:['ed']};
  const create = (fs, id) => { const b = writeBatch(fs); b.set(doc(fs, 'trees/' + id), tree); b.update(doc(fs, AP), {status:'used', tree:id}); return b.commit(); };
  // ohne Freigabe: verboten
  await assertFails(setDoc(doc(editor(), 'trees/e1'), tree));
  // Anfrage mit fremder E-Mail, schon freigegeben oder für jemand anderen: verboten
  await assertFails(setDoc(doc(editor(), AP), {...ap, email:'owner@example.com', at:serverTimestamp()}));
  await assertFails(setDoc(doc(editor(), AP), {...ap, status:'approved', at:serverTimestamp()}));
  await assertFails(setDoc(doc(viewer(), AP), {...ap, at:serverTimestamp()}));
  await assertSucceeds(setDoc(doc(editor(), AP), {...ap, at:serverTimestamp()}));
  // selbst freigeben: verboten; andere sehen die Anfrage nicht
  await assertFails(updateDoc(doc(editor(), AP), {status:'approved', decidedAt:serverTimestamp()}));
  await assertFails(getDoc(doc(viewer(), AP)));
  await assertFails(getDocs(collection(editor(), 'approvals')));
  // Admin sieht offene Anfragen und gibt frei
  const list = await assertSucceeds(getDocs(query(collection(owner(), 'approvals'), where('status', '==', 'pending'))));
  assert.equal(list.size, 1);
  await assertSucceeds(updateDoc(doc(owner(), AP), {status:'approved', decidedAt:serverTimestamp()}));
  // Familie anlegen, ohne die Freigabe zu verbrauchen: verboten; Freigabe ohne Familie verbrauchen: verboten
  await assertFails(setDoc(doc(editor(), 'trees/e1'), tree));
  await assertFails(updateDoc(doc(editor(), AP), {status:'used', tree:'e1'}));
  // Freigabe für eine Familie, in der jemand anderes Verwalter ist: verboten
  const edb = editor(), b0 = writeBatch(edb); b0.set(doc(edb, 'trees/e0'), {...tree, ownerIds:['ed', 'evil']}); b0.update(doc(edb, AP), {status:'used', tree:'e0'});
  await assertFails(b0.commit());
  await assertSucceeds(create(editor(), 'e1'));
  // zweite Familie mit derselben Freigabe: verboten
  await assertFails(create(editor(), 'e2'));
  await assertFails(setDoc(doc(editor(), 'trees/e2'), tree));
  // neue Anfrage, Ablehnung
  await assertSucceeds(setDoc(doc(editor(), AP), {...ap, title:'Zweite Familie', at:serverTimestamp()}));
  await assertSucceeds(updateDoc(doc(owner(), AP), {status:'rejected', decidedAt:serverTimestamp()}));
  await assertFails(create(editor(), 'e3'));
  // Admin braucht keine Freigabe
  await assertSucceeds(setDoc(doc(owner(), 'trees/o2'), {title:'Admin', rootId:null, settings:{}, members:{owner:{role:'owner', name:'O', email:'owner@example.com'}}, memberIds:['owner'], ownerIds:['owner']}));
  // Admin-Liste: nur der eigene Eintrag lesbar, Schreiben nie
  await assertFails(getDoc(doc(editor(), 'admins/owner')));
  await assertSucceeds(getDoc(doc(owner(), 'admins/owner')));
  await assertFails(setDoc(doc(editor(), 'admins/ed'), {note:'ich auch'}));
});

test('Wer bin ich: Zuordnung zu einer Person, festgelegt bis ein Verwalter löst', async () => {
  const T = 'trees/t9';
  await env.withSecurityRulesDisabled(async c => {
    const f = c.firestore();
    await setDoc(doc(f, T), {title:'Zuordnung', rootId:null, settings:{}, ownerIds:['owner'], memberIds:['owner', 'ed', 'vi'],
      members:{owner:{role:'owner', name:'O', email:'owner@example.com'}, ed:{role:'editor', name:'E', email:'ed@example.com'}, vi:{role:'viewer', name:'V', email:'vi@example.com'}}});
    for (const p of ['pA', 'pB', 'pC']) await setDoc(doc(f, T + '/persons/' + p), person(p));
  });
  const link = (fs, u, p, extra = {}) => { const b = writeBatch(fs); b.set(doc(fs, `${T}/links/${u}`), {person:p, at:serverTimestamp(), ...extra}); b.set(doc(fs, `${T}/claims/${p}`), {uid:u}); return b.commit(); };
  const unlink = (fs, u, p) => { const b = writeBatch(fs); b.delete(doc(fs, `${T}/links/${u}`)); b.delete(doc(fs, `${T}/claims/${p}`)); return b.commit(); };
  // Fremde nicht, Mitglieder ja (auch Nur-Ansehen)
  await assertFails(link(evil(), 'evil', 'pA'));
  await assertFails(link(editor(), 'ed', 'pA', {x:1}));
  await assertFails(link(editor(), 'ed', 'nope'));
  await assertSucceeds(link(editor(), 'ed', 'pA'));
  // dieselbe Person nicht doppelt; Link oder Anspruch allein geht nicht; nicht für andere eintragen
  await assertFails(link(viewer(), 'vi', 'pA'));
  await assertFails(setDoc(doc(viewer(), `${T}/links/vi`), {person:'pB', at:serverTimestamp()}));
  await assertFails(setDoc(doc(viewer(), `${T}/claims/pB`), {uid:'vi'}));
  await assertFails(link(viewer(), 'ed', 'pB'));
  await assertSucceeds(link(viewer(), 'vi', 'pB'));
  // Mitglieder sehen Zuordnungen, Fremde nicht
  await assertSucceeds(getDoc(doc(viewer(), `${T}/links/ed`)));
  await assertFails(getDoc(doc(evil(), `${T}/links/ed`)));
  // umentscheiden oder selbst lösen: verboten
  await assertFails(setDoc(doc(editor(), `${T}/links/ed`), {person:'pC', at:serverTimestamp()}));
  await assertFails(unlink(editor(), 'ed', 'pA'));
  await assertFails(link(editor(), 'ed', 'pC'));
  await assertFails(deleteDoc(doc(viewer(), `${T}/claims/pA`)));
  // Verwalter löst, danach neu zuordnen
  await assertSucceeds(unlink(owner(), 'ed', 'pA'));
  await assertSucceeds(link(editor(), 'ed', 'pC'));
  // Person gelöscht: dann darf man die alte Zuordnung selbst entfernen
  await env.withSecurityRulesDisabled(c => deleteDoc(doc(c.firestore(), T + '/persons/pC')));
  await assertSucceeds(unlink(editor(), 'ed', 'pC'));
  // nach dem Verlassen der Familie die eigene Zuordnung aufräumen
  await assertSucceeds(updateDoc(doc(viewer(), T), {'members.vi':deleteField(), memberIds:arrayRemove('vi')}));
  await assertSucceeds(unlink(viewer(), 'vi', 'pB'));
});
