'use strict';
// Actualizaciones de la version Mac. Igual que Windows, pero con su PROPIO manifiesto
// (version-mac.json), asi las compus con Windows no se enteran:
//   canal.txt = uno o mas links a version-mac.json (uno por linea: GitHub, Drive...)
//   version-mac.json = {version, zip (link o lista), sha256, notas, minShell, dmg}
// Se miran todos los canales y gana la version mas alta. El paquete se baja de cualquiera de
// sus links, se revisa el sha256, se descomprime, se revisa que los .js lean bien y que sea la
// version anunciada, y recien ahi se instala en <datos>/core/v<version>. Si "minShell" pide un
// arranque mas nuevo que el instalado, no se puede actualizar solo: se avisa que baje el .dmg nuevo.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { EventEmitter } = require('events');
const { extractZip } = require('./zip');
const U = require('./util');

const URL_RX = /^(https:\/\/|file:\/\/|http:\/\/127\.0\.0\.1[:/])/;
const DMG_PAGE = 'https://github.com/oscarzanardi065-cmd/zahid-studio/releases/latest';

function channels(coreDir) {
  const t = U.readText(path.join(coreDir, 'canal.txt')) || '';
  return t.split(/\r?\n/).map(s => s.trim()).filter(s => URL_RX.test(s));
}

function readManifest(text) {
  const m = JSON.parse(String(text).replace(/^﻿/, '').trim());
  const v = String(m.version || ''), h = String(m.sha256 || '');
  const links = [].concat(m.zip || [], m.zips || []).map(s => String(s).trim()).filter(s => URL_RX.test(s));
  if (!/^[0-9]+(\.[0-9]+){1,3}$/.test(v) || !/^[0-9a-fA-F]{64}$/.test(h) || !links.length) throw new Error('version-mac.json incompleto');
  return { version: v, zips: links, sha256: h.toLowerCase(), notas: String(m.notas || ''), minShell: Number(m.minShell || 1), dmg: URL_RX.test(String(m.dmg || '')) ? String(m.dmg) : DMG_PAGE };
}

async function fetchText(url, ms) {
  if (url.startsWith('file://')) return fs.readFileSync(new URL(url), 'utf8');
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-store', headers: { 'User-Agent': 'ZahidStudio-Mac' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return await r.text();
}
async function fetchFile(url, dest, ms, onBytes) {
  if (url.startsWith('file://')) { fs.copyFileSync(new URL(url), dest); return; }
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-store', headers: { 'User-Agent': 'ZahidStudio-Mac' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const fd = fs.openSync(dest, 'w');
  let n = 0;
  try {
    const rd = r.body.getReader();
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      fs.writeSync(fd, value); n += value.length;
      if (onBytes) onBytes(n);
    }
  } finally { fs.closeSync(fd); }
}
function sha256File(f) { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); }

// revisa una version descomprimida antes de instalarla
function checkPackage(dir, version, shellVersion) {
  // el zip puede traer los archivos sueltos o dentro de una carpeta
  let root = dir;
  if (!U.isFile(path.join(root, 'core.json'))) {
    const subs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && U.isFile(path.join(dir, e.name, 'core.json')));
    if (subs.length !== 1) throw new Error('el paquete no trae core.json');
    root = path.join(dir, subs[0].name);
  }
  const cj = JSON.parse(fs.readFileSync(path.join(root, 'core.json'), 'utf8'));
  if (String(cj.version) !== version) throw new Error('el paquete no es de la versión anunciada');
  if (Number(cj.minShell || 1) > shellVersion) throw new Error('el paquete necesita bajar la app de nuevo');
  for (const f of ['main.js', 'preload.js', 'ui/index.html']) if (!U.isFile(path.join(root, f))) throw new Error('al paquete le falta ' + f);
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.js')) {
        try { new vm.Script('(function(){' + fs.readFileSync(full, 'utf8') + '\n})', { filename: full }); }
        catch (err) { throw new Error('el paquete trae un error en ' + path.relative(root, full) + ': ' + err.message); }
      }
    }
  };
  walk(root);
  return root;
}

class Updater extends EventEmitter {
  // o: coreDir, coresDir, version, shellVersion, boot, log, everyH, timeouts
  constructor(o) {
    super();
    this.o = o;
    this.log = o.log || (() => {});
    this.phase = 'idle';
    this.first = true;
    this.man = null;
    this.last = 0;
    this.autoGo = false;
    this.waitT0 = 0;
    this.pill = null;
    this.ready = null;   // carpeta revisada lista para instalar
    this.checkMs = (o.timeouts && o.timeouts.checkMs) || 45000;
    this.downMs = (o.timeouts && o.timeouts.downMs) || 5 * 60000;
  }
  setPill(title, sub, kind) { this.pill = { title, sub, kind: kind || '' }; this.emit('changed'); }
  hidePill() { this.pill = null; this.emit('changed'); }

  async check() {
    this.last = Date.now();
    const urls = channels(this.o.coreDir);
    if (!urls.length || this.phase !== 'idle') return null;
    this.phase = 'check';
    const found = [];
    for (let i = 0; i < urls.length; i++) {
      try { found.push(readManifest(await fetchText(urls[i], this.checkMs))); }
      catch (e) { this.log(`actualizacion: canal ${i + 1}: ${e.message}`); }
    }
    this.phase = 'idle';
    const first = this.first; this.first = false;
    let best = null;
    for (const m of found) if (!best || U.cmpVer(m.version, best.version) > 0) best = m;
    if (!best || U.cmpVer(best.version, this.o.version) <= 0) return null;
    if (this.o.boot.failedVersions(this.o.coresDir).includes(best.version)) { this.log(`actualizacion: ${best.version} ya falló al arrancar, no se vuelve a instalar`); return null; }
    // links de todos los canales que anuncian el mismo paquete
    const links = [];
    for (const m of found) if (m.version === best.version && m.sha256 === best.sha256) for (const z of m.zips) if (!links.includes(z)) links.push(z);
    best.zips = links;
    this.man = best;
    this.log(`actualizacion disponible: ${best.version} (${links.length} links)`);
    if (best.minShell > this.o.shellVersion) {
      this.phase = 'dmg';
      this.setPill('Versión nueva ' + best.version, 'Toca para bajarla (hay que instalarla de nuevo)', '');
      return best;
    }
    this.phase = 'ready';
    if (first && !(this.o.isBusy && this.o.isBusy())) { this.autoGo = true; this.download(); return best; }
    this.setPill('Versión nueva ' + best.version, 'Toca para actualizar', '');
    return best;
  }

  async download() {
    const man = this.man;
    if (!man) return false;
    this.phase = 'down';
    this.setPill(`Actualizando a la versión ${man.version}…`, 'Descargando. Se vuelve a abrir sola en unos segundos.', 'wait');
    const work = path.join(this.o.coresDir, 'bajando');
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    const zip = path.join(work, 'paquete.zip');
    let why = 'sin links';
    for (let i = 0; i < man.zips.length; i++) {
      try {
        try { fs.unlinkSync(zip); } catch {}
        await fetchFile(man.zips[i], zip, this.downMs, n => { if (this.pill) { this.pill.sub = `Descargando… ${(n / 1048576).toFixed(1)} MB`; this.emit('changed'); } });
        if (sha256File(zip) !== man.sha256) throw new Error('el archivo vino dañado o no era el paquete (sha256 distinto)');
        const out = path.join(work, 'nueva');
        extractZip(zip, out);
        this.ready = checkPackage(out, man.version, this.o.shellVersion);
        this.phase = 'waitIdle'; this.waitT0 = Date.now();
        return true;
      } catch (e) { why = e.message; this.log(`actualizacion: link ${i + 1} falló: ${why}`); }
    }
    this.fail(why);
    return false;
  }

  fail(why) {
    this.log('actualizacion falló: ' + why);
    this.autoGo = false;
    if (!this.man) { this.phase = 'idle'; this.hidePill(); return; }
    this.phase = 'ready';
    this.setPill('No se pudo actualizar', 'Revisa tu internet y toca para probar de nuevo. Tu app sigue igual.', 'err');
  }

  // cada segundo: busy = la IA trabaja en algun video; idle = la persona no esta en medio de algo
  step(busy, idle) {
    if (this.phase === 'idle') {
      if (Date.now() - this.last >= (this.o.everyH || 6) * 3600000) this.check().catch(e => this.fail(e.message));
      return;
    }
    if (this.phase !== 'waitIdle') return;
    if (busy) { this.autoGo = false; this.phase = 'ready'; this.setPill('Versión nueva ' + this.man.version, 'Cuando la IA termine tu video, toca acá para actualizar.', ''); return; }
    if (this.autoGo && !idle) {
      if (Date.now() - this.waitT0 >= 2 * 60000) { this.autoGo = false; this.phase = 'ready'; this.setPill('Versión nueva ' + this.man.version, 'Toca para actualizar', ''); }
      else if (this.pill) { this.pill.sub = 'Lista. Se instala apenas termines lo que estás haciendo.'; this.emit('changed'); }
      return;
    }
    this.apply();
  }

  apply() {
    this.autoGo = false;
    try {
      const tmp = path.join(this.o.coresDir, 'instalando-' + this.man.version);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.renameSync(this.ready, tmp);
      this.o.boot.installCore(this.o.coresDir, this.man.version, tmp);
      fs.rmSync(path.join(this.o.coresDir, 'bajando'), { recursive: true, force: true });
    } catch (e) { this.fail(e.message); return false; }
    this.log(`actualizado ${this.o.version} -> ${this.man.version}`);
    this.phase = 'restart';
    this.setPill('Actualizando…', 'Se vuelve a abrir en unos segundos', 'wait');
    this.emit('restart');
    return true;
  }

  // la persona toco el aviso verde
  click(busy) {
    if (this.phase === 'dmg') { this.emit('open-url', this.man.dmg); return 'dmg'; }
    if (this.phase !== 'ready') return '';
    if (busy) { this.setPill('Versión nueva ' + this.man.version, 'Cuando la IA termine tu video, toca acá para actualizar.', ''); return 'busy'; }
    return 'ask';
  }
  confirm() { if (this.phase === 'ready') { this.autoGo = false; this.download(); } }
}

module.exports = { Updater, channels, readManifest, checkPackage, sha256File, URL_RX };
