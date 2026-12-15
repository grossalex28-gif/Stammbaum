// Prüft die Sicherheitsregeln gegen den Firestore-Emulator:
//   npx firebase emulators:exec --only firestore "node --test tests/rules.test.mjs"
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, collection, query, where, writeBatch, Timestamp, arrayUnion, arrayRemove, deleteField } from 'firebase/firestore';

let env;
const ME = {email:'owner@example.com', email_verified:true}, ED = {email:'ed@example.com', email_verified:true}, VI = {email:'vi@example.com', email_verified:true}, EVIL = {email:'evil@example.com', email_verified:true};
const owner = () => env.authenticatedContext('owner', ME).firestore();
const editor = () => env.authenticatedContext('ed', ED).firestore();
const viewer = () => env.authenticatedContext('vi', VI).firestore();
const evil = () => env.authenticatedContext('evil', EVIL).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const CODE_E = 'inviteEditorCode_abcdefgh123', CODE_V = 'inviteViewerCode_abcdefgh456';
const person = (name) => ({name, gender:'m', birth:'01.01.1950', death:'', birthPlace:'', notes:'', photo:null, dx:0, dy:0});

before(async () => {
  env = await initializeTestEnvironment({projectId:'demo-stammbaum', firestore:{rules:readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host:'127.0.0.1', port:8080}});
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
  await assertFails(setDoc(doc(e, 'trees/t1/persons/px'), person('Hacker')));
});

test('Beitritt per Einladung mit der eingeladenen Rolle', async () => {
  // mit Viewer-Code als Bearbeiter beitreten: verboten
  await assertFails(updateDoc(doc(viewer(), 'trees/t1'), {'members.vi':{role:'editor', name:'V', email:'vi@example.com'}, memberIds:arrayUnion('vi'), joinCode:CODE_V}));
  await assertSucceeds(updateDoc(doc(viewer(), 'trees/t1'), {'members.vi':{role:'viewer', name:'V', email:'vi@example.com'}, memberIds:arrayUnion('vi'), joinCode:CODE_V}));
  await assertSucceeds(updateDoc(doc(editor(), 'trees/t1'), {'members.ed':{role:'editor', name:'E', email:'ed@example.com'}, memberIds:arrayUnion('ed'), joinCode:CODE_E}));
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
  await assertSucceeds(updateDoc(doc(owner(), 'trees/t1'), {'members.vi.role':'editor'}));
  await assertSucceeds(setDoc(doc(viewer(), 'trees/t1/persons/p4'), person('Jetzt erlaubt')));
  await assertSucceeds(updateDoc(doc(owner(), 'trees/t1'), {'members.vi':deleteField(), memberIds:arrayRemove('vi')}));
  await assertFails(getDoc(doc(viewer(), 'trees/t1/persons/p1')));
  await assertSucceeds(updateDoc(doc(editor(), 'trees/t1'), {'members.ed':deleteField(), memberIds:arrayRemove('ed')}));
  await assertFails(getDoc(doc(editor(), 'trees/t1')));
  // Verwalter kann sich nicht selbst entfernen
  await assertFails(updateDoc(doc(owner(), 'trees/t1'), {'members.owner':deleteField(), memberIds:arrayRemove('owner')}));
  // abgelaufene Einladung
  await assertSucceeds(setDoc(doc(owner(), 'trees/t1/invites/expiredCode_xxxxxxxxxxxx'), {role:'editor', expires:Timestamp.fromMillis(Date.now() - 1000), createdBy:'owner'}));
  await assertFails(updateDoc(doc(evil(), 'trees/t1'), {'members.evil':{role:'editor', name:'E', email:''}, memberIds:arrayUnion('evil'), joinCode:'expiredCode_xxxxxxxxxxxx'}));
  await assertFails(deleteDoc(doc(evil(), 'trees/t1')));
  await assertSucceeds(deleteDoc(doc(owner(), 'trees/t1/persons/p1')));
});
