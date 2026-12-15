// Erzeugt aus web/index.html die eigenständige Offline-Datei (ohne Online-Teil), z. B. zum Verschicken per Mail/USB:
//   node tools/build-offline.mjs Stammbaum.html
import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const out = src.replace(/<script[^>]*data-cloud[^>]*><\/script>\n?/g, '');
writeFileSync(process.argv[2] || 'Stammbaum.html', out);
console.log('geschrieben:', process.argv[2] || 'Stammbaum.html');
