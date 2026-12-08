'use strict';
// Elige que copia de la app arrancar. La parte que se actualiza sola ("core") vive en
//   <datos>/core/v<version>/   y su estado en <datos>/core/estado.json
//   {actual, anterior, pendiente, recien, fallidas:[]}
// Si una version nueva arranca y no llega a avisar que abrio bien (markStarted), en el
// siguiente arranque se marca como fallida y se vuelve a la anterior (o a la que trae el .dmg).
const fs = require('fs');
const path = require('path');

function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch { return null; } }
function statePath(coresDir) { return path.join(coresDir, 'estado.json'); }
function readState(coresDir) {
  const s = readJson(statePath(coresDir)) || {};
  return { actual: s.actual || '', anterior: s.anterior || '', pendiente: s.pendiente || '', recien: s.recien || '', fallidas: Array.isArray(s.fallidas) ? s.fallidas : [] };
}
function writeState(coresDir, s) {
  fs.mkdirSync(coresDir, { recursive: true });
  const f = statePath(coresDir);
  fs.writeFileSync(f + '.tmp', JSON.stringify(s, null, 2));
  fs.renameSync(f + '.tmp', f);
}
function coreDirOf(coresDir, ver) { return path.join(coresDir, 'v' + ver); }

// ¿la carpeta trae una app completa de esa version?
function validCore(dir, ver, shellVersion) {
  const cj = readJson(path.join(dir, 'core.json'));
  if (!cj || (ver && String(cj.version) !== String(ver))) return false;
  if (cj.minShell && shellVersion && Number(cj.minShell) > shellVersion) return false;
  return ['main.js', 'preload.js', path.join('ui', 'index.html')].every(f => fs.existsSync(path.join(dir, f)));
}

function pickCore({ bundledDir, coresDir, shellVersion }) {
  const bundledVer = String((readJson(path.join(bundledDir, 'core.json')) || {}).version || '0');
  const bundled = { dir: bundledDir, version: bundledVer, bundled: true, updated: false };
  let s;
  try { s = readState(coresDir); } catch { return bundled; }
  let dirty = false;
  if (s.pendiente) {   // el arranque anterior no aviso que abrio bien
    if (!s.fallidas.includes(s.pendiente)) s.fallidas.push(s.pendiente);
    if (s.recien === s.pendiente) s.recien = '';
    s.pendiente = ''; dirty = true;
  }
  let pick = bundled;
  for (const v of [s.actual, s.anterior]) {
    if (!v || s.fallidas.includes(v) || cmpVer(v, bundledVer) <= 0) continue;
    const d = coreDirOf(coresDir, v);
    if (validCore(d, v, shellVersion)) { pick = { dir: d, version: v, bundled: false, updated: s.recien === v }; break; }
  }
  if (!pick.bundled) { s.pendiente = pick.version; dirty = true; }
  if (dirty) { try { writeState(coresDir, s); } catch {} }
  return pick;
}

// la app abrio bien: esa version queda confirmada
function markStarted(coresDir, ver) {
  try {
    const s = readState(coresDir);
    if (s.pendiente !== ver && s.recien !== ver) return;
    if (s.pendiente === ver) s.pendiente = '';
    if (s.recien === ver) s.recien = '';
    writeState(coresDir, s);
  } catch {}
}
function markFailed(coresDir, ver) {
  try {
    const s = readState(coresDir);
    if (!s.fallidas.includes(ver)) s.fallidas.push(ver);
    if (s.pendiente === ver) s.pendiente = '';
    if (s.recien === ver) s.recien = '';
    writeState(coresDir, s);
  } catch {}
}

// instala una version ya descomprimida y revisada (srcDir) como la actual
function installCore(coresDir, ver, srcDir) {
  fs.mkdirSync(coresDir, { recursive: true });
  const s = readState(coresDir);
  const dst = coreDirOf(coresDir, ver);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.renameSync(srcDir, dst);
  if (s.actual && s.actual !== ver) s.anterior = s.actual;
  s.actual = ver; s.recien = ver; s.pendiente = '';
  s.fallidas = s.fallidas.filter(v => v !== ver);
  writeState(coresDir, s);
  // se guardan solo la actual y la anterior
  for (const f of fs.readdirSync(coresDir)) {
    if (/^v\d/.test(f) && f !== 'v' + s.actual && f !== 'v' + s.anterior) { try { fs.rmSync(path.join(coresDir, f), { recursive: true, force: true }); } catch {} }
  }
  return s;
}

function failedVersions(coresDir) { try { return readState(coresDir).fallidas; } catch { return []; } }

module.exports = { cmpVer, readState, writeState, validCore, pickCore, markStarted, markFailed, installCore, failedVersions, coreDirOf };
