'use strict';
// Pruebas de Zahid Studio (Mac) que corren en cualquier compu con Node, sin Electron y sin la IA real:
// usan test/fake-claude.js. Se corre con:  node test/run-tests.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const cp = require('child_process');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const FAKE = path.join(__dirname, 'fake-claude.js');
const U = require(path.join(ROOT, 'core/util'));
const procs = require(path.join(ROOT, 'core/procs'));
const zip = require(path.join(ROOT, 'core/zip'));
const boot = require(path.join(ROOT, 'shell/boot'));
const upd = require(path.join(ROOT, 'core/update'));
const setupMod = require(path.join(ROOT, 'core/setup'));
const { Runs } = require(path.join(ROOT, 'core/runs'));
const ENV = require(path.join(ROOT, 'core/env'));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'zs-mac-test-'));
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push([true, name]); console.log(`  ok   ${name}  (${Date.now() - t0} ms)`); }
  catch (e) { results.push([false, name]); console.log(`  FALLA ${name}\n        ${e.stack.split('\n').slice(0, 4).join('\n        ')}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- video de prueba (con ffmpeg si hay)
const E0 = ENV.make(TMP, { skipLoginShell: true });
const FFMPEG = ENV.which('ffmpeg', E0), FFPROBE = ENV.which('ffprobe', E0);
const SRC = path.join(TMP, 'mi vídeo de prueba.mp4');
if (FFMPEG) cp.spawnSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=180x320:d=1.5', '-f', 'lavfi', '-i', 'sine=d=1.5', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', SRC]);
if (!U.isFile(SRC)) { const b = Buffer.alloc(4000, 2); b.write('ftypisom', 4, 'latin1'); fs.writeFileSync(SRC, b); }
process.env.FAKE_VIDEO = SRC;
console.log(`ffmpeg: ${FFMPEG ? 'sí' : 'no'}  ffprobe: ${FFPROBE ? 'sí' : 'no'}  temp: ${TMP}`);

// seguridad: estas pruebas JAMAS lanzan la IA real
function fakeClaude() { const c = { cmd: process.execPath, args: [FAKE] }; assert.ok(c.args[0].endsWith('fake-claude.js')); return c; }

let nRuns = 0;
function newRuns(timing) {
  const base = path.join(TMP, 'r' + (++nRuns));
  const videosDir = path.join(base, 'videos'), dataDir = path.join(base, 'data');
  fs.mkdirSync(videosDir, { recursive: true }); fs.mkdirSync(dataDir, { recursive: true });
  const logs = [];
  const r = new Runs({ videosDir, dataDir, claude: fakeClaude(), env: process.env, ffprobe: FFPROBE, log: m => logs.push(m), timing: Object.assign({ finishMs: 50, renderCheckMs: 0 }, timing || {}) });
  r.opened = []; r.on('open-video', f => r.opened.push(f));
  r.logs = logs;
  return r;
}
async function until(runs, pred, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { runs.tick(); if (pred()) return; await sleep(40); }
  throw new Error('se pasó el tiempo esperando; vista=' + runs.view + ' logs=' + runs.logs.slice(-4).join(' | '));
}
function fakeMode(dirOrNull, cfg) { if (dirOrNull) fs.writeFileSync(path.join(dirOrNull, '.fake.json'), JSON.stringify(cfg)); }
// arranca una edicion con un modo de claude falso (se escribe .fake.json apenas existe la carpeta)
async function edit(runs, cfg, note) {
  const st = runs.startEdit(SRC, note || '');
  assert.ok(st, 'no arrancó la edición');
  fakeMode(st.dir, cfg);
  return st;
}

(async () => {
  console.log('\n== utilidades');
  await test('texto plano sin tildes y mayúsculas', () => { assert.strictEqual(U.plain('  Vídeo Ñandú '), 'video nandu'); });
  await test('nombre y fecha del proyecto', () => {
    const d = path.join(TMP, 'mi-video-20261208-153000-2'); fs.mkdirSync(d);
    assert.strictEqual(U.projName(d), 'mi-video');
    assert.strictEqual(U.projWhen(d, new Date(2026, 11, 8, 20, 0)), 'Hoy 15:30');
    assert.strictEqual(U.projWhen(d, new Date(2026, 11, 9, 9, 0)), 'Ayer 15:30');
    assert.match(U.projWhen(d, new Date(2026, 11, 20)), /^8 dic$/);
    fs.writeFileSync(path.join(d, '.nombre'), 'Mi Reel');
    assert.strictEqual(U.projName(d), 'Mi Reel');
  });
  await test('comparar versiones', () => { assert.strictEqual(U.cmpVer('1.10', '1.9'), 1); assert.strictEqual(U.cmpVer('1.0', '1'), 0); assert.strictEqual(U.cmpVer('2.0.1', '2.1'), -1); });
  await test('aviso de límite dice cuándo se libera', () => {
    const now = new Date(2026, 11, 8, 10, 0);
    assert.strictEqual(U.limitWhen(new Date(2026, 11, 8, 15, 5).getTime() / 1000, now), ' Se libera a las 15:05.');
    assert.strictEqual(U.limitWhen(new Date(2026, 11, 9, 7, 0).getTime() / 1000, now), ' Se libera mañana a las 07:00.');
    assert.strictEqual(U.limitWhen(0, now), '');
  });
  await test('video válido / roto / no-video', () => {
    assert.ok(U.isValidVideo(SRC, FFPROBE));
    const bad = path.join(TMP, 'roto.mp4'); fs.writeFileSync(bad, Buffer.alloc(5000, 7));
    assert.ok(!U.isValidVideo(bad, FFPROBE));
    assert.ok(!U.isValidVideo(bad, null), 'sin ffprobe tampoco pasa un archivo que no es mp4');
    assert.ok(U.isVideoPath(SRC)); assert.ok(!U.isVideoPath(path.join(TMP, 'x.txt')));
  });

  console.log('\n== procesos (ps de Mac)');
  await test('lee ps y la columna etime', () => {
    assert.strictEqual(procs.parseEtime('01:02'), 62);
    assert.strictEqual(procs.parseEtime('1-02:03:04'), 93784);
    const l = procs.parsePs('  10     1   05:00 /Users/a/.local/bin/claude -p\n  11    10   04:00 /opt/homebrew/bin/node /x/hyperframes render\n  12    11   03:00 /usr/local/bin/ffmpeg -i /Users/a/Movies/Zahid Studio/p1/original.mov\n  13     1   03:00 /usr/local/bin/ffmpeg -i /otro.mov\n  14     1   01:00 /bin/zsh -c cd "/Users/a/Movies/Zahid Studio/p1" && x\n  15     1   59:00 /bin/zsh /Users/a/Movies/Zahid Studio/p1\n');
    assert.strictEqual(l.length, 6);
    assert.strictEqual(l[1].name, 'node');
    const now = Date.now();
    const mine = procs.runProcs({ rootPid: 10, dir: '/Users/a/Movies/Zahid Studio/p1', sinceMs: now - 6 * 60000, othersBusy: true, all: l, nowMs: now }).map(p => p.pid);
    assert.deepStrictEqual(mine.sort(), [10, 11, 12, 14], 'hijos + los que nombran la carpeta; no el viejo (15) ni el ajeno (13)');
    assert.ok(procs.renderAlive(l.filter(p => mine.includes(p.pid))));
    const alone = procs.runProcs({ rootPid: 0, dir: '', sinceMs: now - 6 * 60000, othersBusy: false, all: l, nowMs: now }).map(p => p.pid);
    assert.ok(alone.includes(11) && !alone.includes(13), 'sin otro proyecto: tambien los de hyperframes sueltos');
  });

  console.log('\n== zip');
  await test('crear y leer un zip (con permisos de ejecución)', () => {
    const z = zip.makeZip([{ name: 'a/hola.txt', data: Buffer.from('hola ñ'.repeat(50)) }, { name: 'bin/ffmpeg', data: Buffer.from('#!/bin/sh\n'), mode: 0o755 }]);
    const zf = path.join(TMP, 't.zip'); fs.writeFileSync(zf, z);
    const out = path.join(TMP, 'unz');
    zip.extractZip(zf, out);
    assert.strictEqual(fs.readFileSync(path.join(out, 'a/hola.txt'), 'utf8'), 'hola ñ'.repeat(50));
    assert.strictEqual(zip.readZip(z).find(e => e.name === 'bin/ffmpeg').mode & 0o111, 0o111);
  });
  await test('zip con ruta peligrosa o dañado se rechaza', () => {
    const zf = path.join(TMP, 'malo.zip');
    fs.writeFileSync(zf, zip.makeZip([{ name: '../fuera.txt', data: Buffer.from('x') }]));
    assert.throws(() => zip.extractZip(zf, path.join(TMP, 'unz2')), /peligrosa/);
    const z = zip.makeZip([{ name: 'x.txt', data: Buffer.from('a'.repeat(10)) }]);
    z[30 + 5 + 2] ^= 0xFF;   // se rompe un byte del contenido
    fs.writeFileSync(zf, z);
    assert.throws(() => zip.extractZip(zf, path.join(TMP, 'unz3')), /dañado|invalid/i);
  });

  console.log('\n== arranque y vuelta atrás (shell/boot.js)');
  const mkCore = (dir, ver, minShell = 1, extra) => {
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'core.json'), JSON.stringify({ version: ver, minShell }));
    fs.writeFileSync(path.join(dir, 'main.js'), extra || 'module.exports = {};');
    fs.writeFileSync(path.join(dir, 'preload.js'), '');
    fs.writeFileSync(path.join(dir, 'ui', 'index.html'), '<!DOCTYPE html>');
  };
  await test('sin actualizaciones arranca la del .dmg', () => {
    const b = path.join(TMP, 'boot1', 'bundled'); mkCore(b, '1.0');
    const p = boot.pickCore({ bundledDir: b, coresDir: path.join(TMP, 'boot1', 'cores'), shellVersion: 1 });
    assert.ok(p.bundled); assert.strictEqual(p.version, '1.0');
  });
  await test('versión instalada nueva arranca; si no avisa que abrió, vuelve atrás', () => {
    const base = path.join(TMP, 'boot2'), b = path.join(base, 'bundled'), cores = path.join(base, 'cores');
    mkCore(b, '1.0');
    const n1 = path.join(base, 'n1'); mkCore(n1, '1.1'); boot.installCore(cores, '1.1', n1);
    let p = boot.pickCore({ bundledDir: b, coresDir: cores, shellVersion: 1 });
    assert.strictEqual(p.version, '1.1'); assert.ok(p.updated);
    boot.markStarted(cores, '1.1');
    p = boot.pickCore({ bundledDir: b, coresDir: cores, shellVersion: 1 });
    assert.strictEqual(p.version, '1.1'); assert.ok(!p.updated);
    boot.markStarted(cores, '1.1');
    const n2 = path.join(base, 'n2'); mkCore(n2, '1.2'); boot.installCore(cores, '1.2', n2);
    p = boot.pickCore({ bundledDir: b, coresDir: cores, shellVersion: 1 });
    assert.strictEqual(p.version, '1.2');
    // 1.2 nunca llamo a markStarted (se colgo): el siguiente arranque vuelve a 1.1
    p = boot.pickCore({ bundledDir: b, coresDir: cores, shellVersion: 1 });
    assert.strictEqual(p.version, '1.1');
    assert.ok(boot.failedVersions(cores).includes('1.2'));
    assert.ok(!fs.existsSync(path.join(cores, 'v1.0')));
  });
  await test('un .dmg más nuevo gana a la actualización vieja; minShell se respeta', () => {
    const base = path.join(TMP, 'boot3'), b = path.join(base, 'bundled'), cores = path.join(base, 'cores');
    mkCore(b, '2.0');
    const n1 = path.join(base, 'n1'); mkCore(n1, '1.5'); boot.installCore(cores, '1.5', n1);
    assert.ok(boot.pickCore({ bundledDir: b, coresDir: cores, shellVersion: 1 }).bundled);
    const n2 = path.join(base, 'n2'); mkCore(n2, '2.1', 2); boot.installCore(cores, '2.1', n2);
    assert.ok(boot.pickCore({ bundledDir: b, coresDir: cores, shellVersion: 1 }).bundled, 'pide shell 2, hay shell 1');
  });

  console.log('\n== actualizaciones (servidor local)');
  const pkgDir = path.join(TMP, 'pkg'); mkCore(pkgDir, '1.3');
  fs.writeFileSync(path.join(pkgDir, 'canal.txt'), 'https://example.invalid/version-mac.json\n');
  const goodZip = zip.zipDir(pkgDir);
  const sha = require('crypto').createHash('sha256').update(goodZip).digest('hex');
  const badSyntaxDir = path.join(TMP, 'pkgbad'); mkCore(badSyntaxDir, '1.4', 1, 'module.exports = {;');
  const badZip = zip.zipDir(badSyntaxDir);
  const shaBad = require('crypto').createHash('sha256').update(badZip).digest('hex');
  const served = {};
  const srv = http.createServer((q, s) => { const b = served[q.url]; if (b === undefined) { s.writeHead(404); s.end(); return; } s.writeHead(200); s.end(b); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const H = `http://127.0.0.1:${srv.address().port}`;
  served['/zip-roto'] = Buffer.from('esto no es el paquete');
  served['/zip-ok'] = goodZip;
  served['/zip-bad'] = badZip;
  const mkUpdater = (channels, ver = '1.0', shellVersion = 1) => {
    const base = fs.mkdtempSync(path.join(TMP, 'upd-'));
    const coreDir = path.join(base, 'core'); mkCore(coreDir, ver);
    fs.writeFileSync(path.join(coreDir, 'canal.txt'), channels.map(c => H + c).join('\n') + '\n# comentario\nftp://no.valido\n');
    const u = new upd.Updater({ coreDir, coresDir: path.join(base, 'cores'), version: ver, shellVersion, boot, timeouts: { checkMs: 5000, downMs: 5000 } });
    u.restarts = 0; u.on('restart', () => u.restarts++);
    return u;
  };
  await test('el canal Mac de la app es version-mac.json (Windows no se toca)', () => {
    const ch = upd.channels(path.join(ROOT, 'core'));
    assert.ok(ch.length >= 1 && ch.every(c => /version-mac\.json$/.test(c)));
  });
  await test('elige la versión más alta, salta el link dañado y se instala sola', async () => {
    served['/a.json'] = JSON.stringify({ version: '1.2', zip: H + '/zip-ok', sha256: sha });
    served['/b.json'] = JSON.stringify({ version: '1.3', zip: [H + '/zip-roto', H + '/zip-ok'], sha256: sha, notas: 'Más rápido' });
    const u = mkUpdater(['/a.json', '/no-existe.json', '/b.json']);
    const man = await u.check();
    assert.strictEqual(man.version, '1.3');
    for (let i = 0; i < 100 && u.phase === 'down'; i++) await sleep(30);
    assert.strictEqual(u.phase, 'waitIdle');
    u.step(false, false);   // la persona esta escribiendo: espera
    assert.strictEqual(u.phase, 'waitIdle');
    u.step(false, true);
    assert.strictEqual(u.phase, 'restart'); assert.strictEqual(u.restarts, 1);
    const st = boot.readState(u.o.coresDir);
    assert.strictEqual(st.actual, '1.3');
    assert.ok(fs.existsSync(path.join(u.o.coresDir, 'v1.3', 'main.js')));
  });
  await test('con la IA trabajando no se instala: queda el aviso para tocar', async () => {
    served['/c.json'] = JSON.stringify({ version: '1.3', zip: H + '/zip-ok', sha256: sha });
    const u = mkUpdater(['/c.json']);
    u.o.isBusy = () => true;
    await u.check();
    assert.strictEqual(u.phase, 'ready'); assert.strictEqual(u.pill.sub, 'Toca para actualizar');
    assert.strictEqual(u.click(true), 'busy');
    assert.strictEqual(u.click(false), 'ask');
    u.confirm();
    for (let i = 0; i < 100 && u.phase === 'down'; i++) await sleep(30);
    u.step(true, true);
    assert.strictEqual(u.phase, 'ready', 'si arranco un video mientras bajaba, espera');
  });
  await test('paquete con error de sintaxis o versión equivocada no se instala', async () => {
    served['/d.json'] = JSON.stringify({ version: '1.4', zip: H + '/zip-bad', sha256: shaBad });
    const u = mkUpdater(['/d.json']);
    await u.check();
    for (let i = 0; i < 100 && u.phase === 'down'; i++) await sleep(30);
    assert.strictEqual(u.phase, 'ready'); assert.strictEqual(u.pill.kind, 'err');
    served['/e.json'] = JSON.stringify({ version: '1.9', zip: H + '/zip-ok', sha256: sha });   // anuncia 1.9 pero el zip es 1.3
    const u2 = mkUpdater(['/e.json']);
    await u2.check();
    for (let i = 0; i < 100 && u2.phase === 'down'; i++) await sleep(30);
    assert.strictEqual(u2.pill.kind, 'err');
    assert.strictEqual(boot.readState(u2.o.coresDir).actual, '');
  });
  await test('misma versión, manifiesto raro o versión que ya falló: no hace nada', async () => {
    served['/f.json'] = JSON.stringify({ version: '1.0', zip: H + '/zip-ok', sha256: sha });
    served['/g.json'] = '{"version":"1.5","zip":"' + H + '/zip-ok"}';
    assert.strictEqual(await mkUpdater(['/f.json', '/g.json']).check(), null);
    served['/h.json'] = JSON.stringify({ version: '1.3', zip: H + '/zip-ok', sha256: sha });
    const u = mkUpdater(['/h.json']);
    boot.markFailed(u.o.coresDir, '1.3');
    assert.strictEqual(await u.check(), null);
  });
  await test('si pide un arranque nuevo (minShell) avisa que baje el .dmg', async () => {
    served['/i.json'] = JSON.stringify({ version: '2.0', zip: H + '/zip-ok', sha256: sha, minShell: 2, dmg: 'https://github.com/x/y/releases/latest' });
    const u = mkUpdater(['/i.json']);
    let opened = ''; u.on('open-url', x => { opened = x; });
    await u.check();
    assert.strictEqual(u.phase, 'dmg');
    u.click(false);
    assert.strictEqual(opened, 'https://github.com/x/y/releases/latest');
  });
  srv.close();

  console.log('\n== instalación en Mac (lectores)');
  await test('elige el Node correcto de SHASUMS256.txt', () => {
    const sums = ['a'.repeat(64) + '  node-v24.3.0-darwin-arm64.tar.gz', 'b'.repeat(64) + '  node-v24.3.0-darwin-x64.tar.gz', 'c'.repeat(64) + '  node-v24.3.0-darwin-arm64.tar.xz', 'd'.repeat(64) + '  node-v24.3.0-linux-x64.tar.gz'].join('\n');
    assert.deepStrictEqual(setupMod.pickNodeTarball(sums, 'arm64'), { sha256: 'a'.repeat(64), file: 'node-v24.3.0-darwin-arm64.tar.gz', major: 24 });
    assert.strictEqual(setupMod.pickNodeTarball(sums, 'x64').file, 'node-v24.3.0-darwin-x64.tar.gz');
    assert.strictEqual(setupMod.nodeMajor('v22.11.0\n'), 22);
  });
  await test('lee "claude auth status", "models list" y "doctor"', () => {
    assert.ok(setupMod.parseAuth('{"loggedIn": true, "loginExpiresAt":"2027"}').loggedIn);
    assert.ok(!setupMod.parseAuth('{"loggedIn":false}').loggedIn);
    assert.ok(setupMod.parakeetInstalled('npm warn\n{"models":[{"engine":"parakeet","installed":true}]}'));
    assert.ok(!setupMod.parakeetInstalled('{"models":[{"engine":"parakeet","installed":false}]}'));
    assert.deepStrictEqual(setupMod.doctorBad('x {"checks":[{"name":"Memory","ok":false},{"name":"FFmpeg","ok":false},{"name":"Chrome","ok":true},{"name":"GPU","ok":false,"optional":true}]}'), ['FFmpeg']);
  });

  console.log('\n== la IA (claude falso)');
  await test('edición completa: progreso, sesión, "listo" solo con final.mp4 válido', async () => {
    const r = newRuns();
    const st = await edit(r, { mode: 'ok' }, 'subtítulos amarillos');
    assert.strictEqual(r.view, 'busy');
    let maxPct = 0, sawFeed = false;
    await until(r, () => { maxPct = Math.max(maxPct, st.pct); if (st.feed.length) sawFeed = true; return r.view === 'chat'; });
    assert.ok(sawFeed, 'muestra lo que hace la IA');
    assert.ok(st.stage >= 3, 'llegó a la etapa de render');
    assert.ok(U.isValidVideo(path.join(st.dir, 'final.mp4'), FFPROBE));
    assert.strictEqual(r.opened.length, 1, 'abre el video al terminar');
    assert.strictEqual(fs.readFileSync(path.join(st.dir, '.sesion'), 'utf8'), st.session);
    const args = JSON.parse(fs.readFileSync(path.join(st.dir, '.fake-args.txt'), 'utf8').trim());
    assert.deepStrictEqual(args.slice(-5), ['-p', '--verbose', '--output-format', 'stream-json', '--dangerously-skip-permissions']);
    assert.ok(fs.readFileSync(path.join(st.dir, '.fake-stdin.txt'), 'utf8').includes('subtítulos amarillos'), 'el pedido opcional llega a la IA');
    assert.ok(fs.readFileSync(path.join(st.dir, '.fake-stdin.txt'), 'utf8').includes('» '), 'pide las líneas de progreso');
    const s = r.screen();
    assert.strictEqual(s.chat.title, 'Tu video está listo'); assert.ok(s.chat.enabled);
    assert.ok(U.isFile(path.join(st.dir, 'original.mp4')) && !U.isFile(path.join(st.dir, 'copiando.part')));
    assert.strictEqual(r.readLast().dir, st.dir);
    r.editRuns = st;
    global.R_OK = r;
  });
  for (const [mode, kind] of [['nofinal', 'nofinal'], ['broken', 'nofinal'], ['limit', 'limit'], ['login', 'login'], ['crash', 'other'], ['net', 'net']]) {
    await test(`sin video bueno nunca dice listo: ${mode} → error ${kind}`, async () => {
      const r = newRuns();
      const st = await edit(r, { mode });
      await until(r, () => r.view === 'err');
      assert.strictEqual(r.screen().err.kind, kind);
      assert.strictEqual(r.opened.length, 0);
      if (mode === 'broken') { assert.ok(U.isFile(path.join(st.dir, 'final-roto.mp4'))); assert.ok(!U.isFile(path.join(st.dir, 'final.mp4'))); }
      if (mode === 'limit') assert.match(r.screen().err.msg, /Se libera/);
      if (kind !== 'login') assert.ok(r.screen().err.retry);
      const it = r.list('', 'recientes').items[0];
      assert.match(it.status, /Sin terminar/);
    });
  }
  await test('la IA colgada se corta (pegada) y Reintentar sigue con --resume', async () => {
    const r = newRuns({ stuckSec: 1.5 });
    const st = await edit(r, { mode: 'hang' });
    await until(r, () => r.view === 'err');
    assert.strictEqual(r.screen().err.kind, 'stuck');
    await sleep(200);
    assert.ok(st.exited || st.proc.exitCode !== null || st.proc.signalCode !== null, 'el proceso quedó cortado');
    fakeMode(st.dir, { mode: 'ok' });
    r.retry();
    await until(r, () => r.view === 'chat');
    const lines = fs.readFileSync(path.join(st.dir, '.fake-args.txt'), 'utf8').trim().split('\n');
    assert.ok(JSON.parse(lines[lines.length - 1]).includes('--resume'), 'continúa la misma conversación');
    assert.ok(fs.readFileSync(path.join(st.dir, '.fake-stdin.txt'), 'utf8').includes('previous run stopped'));
  });
  await test('si la conversación ya no existe empieza una nueva (una vez)', async () => {
    const r = newRuns({ stuckSec: 1.5 });
    const st = await edit(r, { mode: 'hang' });
    await until(r, () => r.view === 'err');
    fakeMode(st.dir, { mode: 'nosession' });
    r.retry();
    await until(r, () => r.view === 'chat');
    const lines = fs.readFileSync(path.join(st.dir, '.fake-args.txt'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(lines[lines.length - 2].includes('--resume'));
    assert.ok(!lines[lines.length - 1].includes('--resume') && !lines[lines.length - 1].includes('--continue'));
  });
  await test('terminó el render pero la IA no avisa: se da por terminado al quedar quieto', async () => {
    const r = newRuns({ idleDoneSec: 0.6, finalQuietSec: 0.3 });
    await edit(r, { mode: 'noresult', delay: 30 });
    await until(r, () => r.view === 'chat');
    assert.ok(r.logs.some(l => /por=idle/.test(l)));
  });
  await test('chat: pide un cambio, responde simple y abre el video nuevo', async () => {
    const r = global.R_OK, st = r.cur;
    await sleep(1100);   // que el final nuevo tenga otra hora
    assert.ok(r.sendChange('Subtítulos más grandes', false));
    assert.strictEqual(r.screen().chat.enabled, false);
    await until(r, () => !st.busy);
    const b = r.screen().chat.bubbles;
    assert.strictEqual(b[b.length - 3].text, 'Subtítulos más grandes');
    assert.strictEqual(b[b.length - 2].text, '¡Listo! Puse los subtítulos más grandes.', 'sin ** ni líneas »');
    assert.strictEqual(b[b.length - 1].text, 'Tu video nuevo ya se abrió. ¿Quieres cambiar algo más?');
    assert.strictEqual(r.opened.length, 2);
    const last = JSON.parse(fs.readFileSync(path.join(st.dir, '.fake-args.txt'), 'utf8').trim().split('\n').pop());
    assert.ok(last.includes('--resume'));
    const hist = fs.readFileSync(path.join(st.dir, '.chat.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepStrictEqual(hist.slice(-2).map(h => h.who), ['yo', 'ia']);
  });
  await test('chat: si el video nuevo sale roto vuelve al anterior', async () => {
    const r = global.R_OK, st = r.cur;
    fakeMode(st.dir, { mode: 'ok', chat: 'broken' });
    await sleep(1100);
    r.sendChange('Quita la música', false);
    await until(r, () => !st.busy);
    const b = r.screen().chat.bubbles;
    assert.match(b[b.length - 1].text, /dejé el anterior/);
    assert.ok(U.isValidVideo(path.join(st.dir, 'final.mp4'), FFPROBE));
    assert.strictEqual(r.opened.length, 2, 'no abre un video roto');
  });
  await test('chat: una pregunta se contesta sin re-renderizar', async () => {
    const r = global.R_OK, st = r.cur;
    fakeMode(st.dir, { mode: 'ok', chat: 'question' });
    r.sendChange('¿Cuánto dura?', false);
    await until(r, () => !st.busy);
    const b = r.screen().chat.bubbles;
    assert.strictEqual(b[b.length - 1].text, 'Tu video dura 30 segundos.');
  });
  await test('varios videos a la vez; el que termina sin mirarlo queda "¡Listo! Toca para verlo"', async () => {
    const r = newRuns();
    const a = await edit(r, { mode: 'ok', delay: 250 });
    const b = await edit(r, { mode: 'ok', delay: 60 });
    assert.strictEqual(r.cur, b);
    r.openProject(a.dir);   // mira el primero mientras los dos trabajan
    assert.strictEqual(r.view, 'busy');
    assert.strictEqual(r.list('', 'recientes').items.filter(i => i.live).length, 2);
    await until(r, () => !a.busy && !b.busy && r.view === 'chat');
    const itB = r.list('', 'recientes').items.find(i => i.dir === b.dir);
    assert.strictEqual(itB.status, '¡Listo! Toca para verlo');
    r.openProject(b.dir);
    assert.strictEqual(r.view, 'chat');
    assert.strictEqual(r.screen().chat.title, 'Tu video está listo');
  });
  await test('lista: buscar sin tildes, ordenar, cambiar nombre', async () => {
    const r = newRuns();
    const mk = (n, stamp, fin) => { const d = path.join(r.o.videosDir, `${n}-${stamp}`); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'original.mp4'), 'x'); if (fin) fs.copyFileSync(SRC, path.join(d, 'final.mp4')); return d; };
    const d1 = mk('Árbol', '20261201-100000', true), d2 = mk('casa', '20261205-100000', false), d3 = mk('Botón', '20261203-100000', true);
    fs.mkdirSync(path.join(r.o.videosDir, 'carpeta-sin-video'));
    const names = s => r.list('', s).items.map(i => i.name);
    assert.deepStrictEqual(names('recientes'), ['casa', 'Botón', 'Árbol']);
    assert.deepStrictEqual(names('antiguos'), ['Árbol', 'Botón', 'casa']);
    assert.deepStrictEqual(names('nombre'), ['Árbol', 'Botón', 'casa']);
    assert.deepStrictEqual(names('pendientes'), ['casa', 'Botón', 'Árbol']);
    const q = r.list('arbol', 'recientes');
    assert.deepStrictEqual(q.items.map(i => i.name), ['Árbol']); assert.strictEqual(q.count, '1 de 3');
    assert.strictEqual(r.list('zzz', 'recientes').empty, 'Ningún video se llama así.');
    r.rename(d3, 'Mi botón nuevo');
    assert.strictEqual(U.projName(d3), 'Mi botón nuevo');
    r.openProject(d2);
    assert.strictEqual(r.view, 'err'); assert.strictEqual(r.screen().err.kind, 'nofinal');
    r.openProject(d1);
    assert.strictEqual(r.view, 'chat'); assert.match(r.screen().chat.bubbles[0].text, /Aquí estoy de nuevo con «Árbol»/);
  });
  await test('eliminar un video que se está editando corta la IA y lo manda a la papelera', async () => {
    const r = newRuns();
    const st = await edit(r, { mode: 'hang' });
    await until(r, () => st.proc && st.feed.length > 0);
    const trashed = [];
    const ok = await r.remove(st.dir, async d => { trashed.push(d); fs.rmSync(d, { recursive: true, force: true }); });
    assert.ok(ok); assert.deepStrictEqual(trashed, [st.dir]);
    assert.strictEqual(r.view, 'start');
    await sleep(300);
    assert.ok(st.exited || st.proc.signalCode !== null);
    assert.strictEqual(r.list('', 'recientes').items.length, 0);
  });
  await test('cerrar la app en medio de un cambio deja el video anterior', async () => {
    const r = newRuns();
    const st = await edit(r, { mode: 'ok' });
    await until(r, () => r.view === 'chat');
    fakeMode(st.dir, { mode: 'ok', chat: 'broken', delay: 400 });
    const before = fs.readFileSync(path.join(st.dir, 'final.mp4'));
    await sleep(1100);
    r.sendChange('Hazlo más corto', false);
    await until(r, () => U.isFile(path.join(st.dir, 'final.mp4')) && fs.statSync(path.join(st.dir, 'final.mp4')).size === 5000, 8000);
    r.shutdown();
    assert.ok(fs.readFileSync(path.join(st.dir, 'final.mp4')).equals(before));
  });
  await test('archivo que no es video: mensaje en la pantalla de inicio', () => {
    const r = newRuns();
    const t = path.join(TMP, 'nota.txt'); fs.writeFileSync(t, 'x');
    assert.strictEqual(r.startEdit(t, ''), null);
    assert.strictEqual(r.view, 'start'); assert.match(r.screen().start.msg, /no es un video/);
  });
  await test('sin la IA instalada pide instalar (no arranca nada)', () => {
    const r = newRuns();
    r.o.claude = { cmd: path.join(TMP, 'no-existe', 'claude'), args: [] };
    r.startEdit(SRC, '');
    assert.strictEqual(r.view, 'err'); assert.strictEqual(r.screen().err.kind, 'setup');
  });

  const bad = results.filter(r => !r[0]);
  console.log(`\n${results.length - bad.length}/${results.length} pruebas bien${bad.length ? '  —  FALLARON: ' + bad.map(b => b[1]).join(' | ') : ''}`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  process.exit(bad.length ? 1 : 0);
})();
