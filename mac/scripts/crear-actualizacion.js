'use strict';
// Arma la actualizacion automatica de la version Mac (corre en Windows o Mac, solo necesita Node):
//   entrega-mac/actualizacion/ZahidStudio-mac-core.zip + version-mac.json
// version-mac.json es un archivo APARTE del version.json de Windows: las apps de Windows no lo leen.
// Los canales salen de publicacion-mac.json (GitHub y, si se llenan los ids, Google Drive) y se
// escriben en core/canal.txt antes de armar el paquete.
//   node scripts/crear-actualizacion.js ["notas de la version"]
// No sube nada: al final dice que copiar y donde (ver README.md, "Sacar una versión nueva").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { zipDir } = require('../core/zip');

const ROOT = path.join(__dirname, '..');
const CORE = path.join(ROOT, 'core');
const OUT = path.join(ROOT, 'entrega-mac', 'actualizacion');
const pub = JSON.parse(fs.readFileSync(path.join(ROOT, 'publicacion-mac.json'), 'utf8'));
const cj = JSON.parse(fs.readFileSync(path.join(CORE, 'core.json'), 'utf8'));
const ver = String(cj.version);
if (!/^[0-9]+(\.[0-9]+){1,3}$/.test(ver)) throw new Error('version rara en core/core.json: ' + ver);
const DRIVE = id => `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
const RAW = pub.github ? `https://raw.githubusercontent.com/${pub.github}/main` : '';

// canales
const canales = [];
if (RAW) canales.push(`${RAW}/version-mac.json`);
if (pub.driveJsonId) canales.push(DRIVE(pub.driveJsonId));
fs.writeFileSync(path.join(CORE, 'canal.txt'), canales.join('\n') + '\n');

// todo .js tiene que leerse sin errores
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
for (const f of walk(CORE).filter(f => f.endsWith('.js'))) new vm.Script('(function(){' + fs.readFileSync(f, 'utf8') + '\n})', { filename: f });
for (const f of ['main.js', 'preload.js', 'ui/index.html', 'ui/cybertruck.png']) if (!fs.existsSync(path.join(CORE, f))) throw new Error('falta core/' + f);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const zipFile = path.join(OUT, 'ZahidStudio-mac-core.zip');
fs.writeFileSync(zipFile, zipDir(CORE));
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex');
const zips = [];
if (RAW) zips.push(`${RAW}/paquetes-mac/v${ver}/ZahidStudio-mac-core.zip`);
if (pub.driveZipId) zips.push(DRIVE(pub.driveZipId));
const man = { version: ver, zip: zips, sha256, minShell: Number(cj.minShell || 1), notas: process.argv[2] || '', dmg: pub.github ? `https://github.com/${pub.github}/releases/latest` : '' };
fs.writeFileSync(path.join(OUT, 'version-mac.json'), JSON.stringify(man, null, 2) + '\n');

console.log(`Versión Mac ${ver} lista en ${OUT}`);
console.log(`  ZahidStudio-mac-core.zip  ${(fs.statSync(zipFile).size / 1024).toFixed(0)} KB  sha256 ${sha256}`);
console.log(`Canales: ${canales.join(' | ') || '(ninguno: las Mac instaladas NO buscan actualizaciones)'}`);
if (RAW) console.log(`Para publicar en GitHub: copiar el zip a <repo>/paquetes-mac/v${ver}/ y DESPUÉS version-mac.json a la raíz del repo.`);
if (pub.driveJsonId) console.log('Para Drive: reemplazar los dos archivos en la misma carpeta (primero el zip, después el json).');
