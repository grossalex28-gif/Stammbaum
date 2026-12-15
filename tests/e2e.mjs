// Ende-zu-Ende-Test der Online-Version gegen die Firebase-Emulatoren (Anmeldung per E-Mail-Link, Einladen, Live-Abgleich, Rollen)
//   npx firebase emulators:exec --only auth,firestore "node tests/e2e.mjs"
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { spawn } from 'node:child_process';
const BASE = 'http://localhost:5055/', EMU = 'http://127.0.0.1:9099/emulator/v1/projects/demo-stammbaum';
const server = spawn(process.execPath, [new URL('./serve.mjs', import.meta.url).pathname, new URL('../web', import.meta.url).pathname, '5055'], {stdio:'inherit'});
await new Promise(r => setTimeout(r, 600));
let fails = 0; const ok = (c, m) => { console.log((c ? 'OK  ' : 'FAIL') + ' ' + m); if (!c) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(pg, fn, arg, ms = 8000){ const t = Date.now(); while (Date.now() - t < ms){ try { if (await pg.evaluate(fn, arg)) return true; } catch(_){} await sleep(150); } return false; }
const browser = await chromium.launch();
const errs = [];
async function login(email, url = BASE){
  const ctx = await browser.newContext({viewport:{width:1300, height:850}});
  const pg = await ctx.newPage(); pg.alerts = [];
  pg.on('pageerror', e => errs.push(email + ': ' + e.message));
  pg.on('dialog', d => { pg.alerts.push(d.message()); d.type() === 'prompt' ? d.accept(pg.promptAnswer || '') : d.accept(); });
  await pg.goto(url);
  await pg.waitForSelector('#lgMail');
  await pg.fill('#lgMail', email); await pg.click('#lgMailF button');
  await until(pg, () => /Link gesendet/.test(document.querySelector('#lgMsg').textContent));
  const codes = (await (await fetch(EMU + '/oobCodes')).json()).oobCodes.filter(c => c.email === email);
  const link = new URL(codes[codes.length - 1].oobLink);
  await pg.goto(BASE + '?' + link.searchParams.toString());
  await until(pg, () => !document.querySelector('#lgMail'), null, 10000);
  return pg;
}
try {
  // 1) Verwalter legt Familie an
  const A = await login('anna@example.com');
  await A.waitForSelector('#fmNew'); ok(true, 'Anmeldung per E-Mail-Link, Familienliste erscheint');
  await A.click('#fmNew'); await A.fill('[name=title]', 'Familie Test'); await A.fill('[name=root]', 'Otto Test'); await A.click('.modal button.primary');
  ok(await until(A, () => window.Cloud.active && S && Object.values(S.persons).some(p => p.name === 'Otto Test')), 'Familie angelegt und geöffnet');
  // Kind + Foto hinzufügen
  await A.evaluate(() => { const root = S.rootId; commit(() => { const k = uid('p'); S.persons[k] = {id:k, name:'Karl Test', gender:'m', birth:'02.03.1960', death:'', birthPlace:'', notes:'', photo:null, dx:0, dy:0}; S.unions.push({id:uid('u'), partners:[root], children:[k], type:'married', married:''}); }); });
  await A.evaluate(() => { const k = Object.values(S.persons).find(p => p.name === 'Karl Test').id; const c = document.createElement('canvas'); c.width = c.height = 40; const x = c.getContext('2d'); x.fillStyle = '#c33'; x.fillRect(0, 0, 40, 40); setPhoto(k, c.toDataURL('image/jpeg', .8)); });
  ok(await until(A, () => /Online gespeichert/.test(document.querySelector('#status').textContent)), 'Änderungen online gespeichert');
  // 2) Einladungen erstellen
  const mkInvite = async role => { await A.evaluate(() => Cloud.openMembers()); await A.waitForSelector('#ivNew'); await A.selectOption('#ivRole', role); await A.click('#ivNew'); await A.waitForSelector('#ivOut input'); const l = await A.inputValue('#ivOut input'); await A.evaluate(() => closeModal()); return l; };
  const edLink = await mkInvite('editor'), viLink = await mkInvite('viewer');
  ok(/#join=/.test(edLink), 'Einladungslink erstellt');
  // 3) Bearbeiter tritt bei und sieht alles inkl. Foto
  const B = await login('ben@example.com', edLink);
  ok(await until(B, () => window.Cloud.active && Cloud.role === 'editor' && Object.values(S.persons).some(p => p.name === 'Karl Test' && PHOTOS[p.photo])), 'Bearbeiter beigetreten, sieht Personen und Foto');
  // 4) Live-Abgleich in beide Richtungen
  await B.evaluate(() => { const p = Object.values(S.persons).find(p => p.name === 'Karl Test'); commit(() => { S.persons[p.id].name = 'Karl Test-Neu'; S.persons[p.id].dx = 120; }); });
  ok(await until(A, () => Object.values(S.persons).some(p => p.name === 'Karl Test-Neu' && p.dx === 120)), 'Änderung des Bearbeiters erscheint live beim Verwalter');
  await A.evaluate(() => commit(() => { S.title = 'Familie Test (neu)'; }));
  ok(await until(B, () => S.title === 'Familie Test (neu)' && document.querySelector('#title').value === 'Familie Test (neu)'), 'Titeländerung erscheint live beim Bearbeiter');
  await A.evaluate(() => { const p = Object.values(S.persons).find(p => p.name === 'Karl Test-Neu'); commit(() => { delete S.persons[p.id]; S.unions.forEach(u => { u.children = u.children.filter(c => c !== p.id); }); }); });
  ok(await until(B, () => !Object.values(S.persons).some(p => /Karl/.test(p.name))), 'Löschen erscheint live');
  // 5) Nur-Ansehen-Rolle
  const C = await login('clara@example.com', viLink);
  ok(await until(C, () => window.Cloud.active && Cloud.role === 'viewer' && READONLY), 'Leser beigetreten (nur ansehen)');
  const changed = await C.evaluate(() => commit(() => { S.title = 'gehackt'; }));
  ok(changed === false, 'Leser kann nichts ändern (App)');
  await C.evaluate(() => { select(S.rootId); });
  ok(await C.evaluate(() => document.querySelector('#panel [data-f=name]').disabled && !document.querySelector('.card .qa')), 'Leser: Eingabefelder gesperrt, keine +-Knöpfe');
  // 6) Fremder mit gefälschtem Link
  const D = await login('dieter@example.com', BASE + '#join=' + (await A.evaluate(() => Cloud.treeId)) + '~gefaelschterCode_1234567890');
  await sleep(1500);
  ok(D.alerts.some(a => /abgelaufen|ungültig|nicht möglich/i.test(a)) && !(await D.evaluate(() => window.Cloud.active)), 'Gefälschter Einladungslink wird abgelehnt');
  ok(await D.evaluate(() => !document.querySelector('.savedrow')), 'Fremder sieht keine Familien');
  // 7) Rolle ändern und entfernen
  const uidC = await C.evaluate(() => Object.entries(window.Cloud && S ? {} : {}).length || null);
  await A.evaluate(() => Cloud.openMembers()); await A.waitForSelector('[data-role]');
  const roleSel = await A.$$('[data-role]');
  for (const s of roleSel){ const u = await s.getAttribute('data-role'); const name = await A.evaluate(u => document.querySelector(`[data-role="${u}"]`).closest('.memrow').textContent, u); if (/clara/.test(name)) await s.selectOption('editor'); }
  ok(await until(C, () => Cloud.role === 'editor' && !READONLY), 'Verwalter macht Leser zum Bearbeiter, wirkt sofort');
  await A.evaluate(() => closeModal());
  await A.evaluate(() => Cloud.openMembers()); await A.waitForSelector('[data-kick]');
  for (const b of await A.$$('[data-kick]')){ const name = await b.evaluate(x => x.closest('.memrow').textContent); if (/ben@/.test(name)){ await b.click(); break; } }
  ok(await until(B, () => !window.Cloud.active, null, 8000) && B.alerts.some(a => /keinen Zugriff/.test(a)), 'Entferntes Mitglied verliert sofort den Zugriff');
  // 8) Neu laden: letzte Familie öffnet automatisch, Daten bleiben
  await A.reload();
  ok(await until(A, () => window.Cloud.active && S.title === 'Familie Test (neu)', null, 10000), 'Nach Neuladen wird die Familie wieder geöffnet');
  // 9) Ohne Anmeldung lokal nutzen
  const ctx = await browser.newContext(); const L = await ctx.newPage(); await L.goto(BASE); await L.waitForSelector('#lgLocal'); await L.click('#lgLocal');
  ok(await until(L, () => !!document.querySelector('#wEx')), 'Ohne Anmeldung: lokale App startet');
  // 10) HTML-Export enthält keine Online-Skripte
  ok(await A.evaluate(() => !/<script[^>]+src="(firebase-config|cloud)\.js"/.test(INITIAL_HTML)), 'Exportierte HTML-Datei ist eigenständig (ohne Online-Teil)');
  await A.screenshot({path:process.env.SHOT || '/tmp/e2e.png'});
} catch(e){ console.error(e); fails++; }
console.log('Seitenfehler:', errs);
await browser.close(); server.kill();
console.log(fails ? `${fails} FEHLER` : 'ALLE TESTS OK');
process.exit(fails || errs.length ? 1 : 0);
