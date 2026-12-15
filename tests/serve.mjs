// Kleiner Testserver: liefert web/ aus und ersetzt firebase-config.js durch die Emulator-Konfiguration
import http from 'node:http'; import { readFile } from 'node:fs/promises'; import path from 'node:path';
const root = path.resolve(process.argv[2] || 'web'), port = +(process.argv[3] || 5055);
const types = {'.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json'};
http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/') p = '/index.html';
  if (p === '/firebase-config.js'){ res.writeHead(200, {'content-type':types['.js']}); return res.end("window.FIREBASE_CONFIG={apiKey:'demo-key',authDomain:'localhost',projectId:'demo-stammbaum',appId:'demo',emulator:true,emulatorHost:'127.0.0.1'};"); }
  try { const b = await readFile(path.join(root, path.normalize(p))); res.writeHead(200, {'content-type':types[path.extname(p)] || 'application/octet-stream'}); res.end(b); }
  catch { res.writeHead(404); res.end('not found'); }
}).listen(port, () => console.log('serving on', port));
