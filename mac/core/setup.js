'use strict';
// Primer arranque en Mac: revisa e instala lo que la IA necesita (lo que en Windows hace pasos.ps1).
// Todo sin clave de administrador: Node y FFmpeg se bajan a <datos>/herramientas, Claude va a
// ~/.local/bin (su instalador oficial) y HyperFrames a <datos>/herramientas/npm.
// Si hay Homebrew se usa para FFmpeg y Git. Git sale de las "herramientas de Apple" (xcode-select).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const E = require('./env');
const { extractZip } = require('./zip');

const NODE_INDEX = 'https://nodejs.org/dist/latest-v24.x/';
const FFMPEG_URL = 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/{ARCH}/release/{NAME}.zip';
const CLAUDE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash';
const SOFT_DOCTOR = ['CPU', 'Memory', 'Disk', 'Frames cache', 'Settings lock', 'Environment', 'Version'];

const STEPS = [
  { id: 'git', name: 'Herramientas de Apple (Git)' },
  { id: 'node', name: 'Node.js' },
  { id: 'ffmpeg', name: 'FFmpeg (video)' },
  { id: 'claude', name: 'La IA (Claude Code)' },
  { id: 'editor', name: 'El editor (HyperFrames)' },
  { id: 'cuenta', name: 'Tu cuenta de Claude' }];

class Fail extends Error {}

// "node-v24.3.0-darwin-arm64.tar.gz" desde SHASUMS256.txt
function pickNodeTarball(shasums, arch) {
  const a = arch === 'arm64' ? 'arm64' : 'x64';
  for (const line of String(shasums).split('\n')) {
    const m = /^([0-9a-f]{64})\s+(node-v(\d+)\.\d+\.\d+-darwin-(\w+)\.tar\.gz)$/.exec(line.trim());
    if (m && m[4] === a) return { sha256: m[1], file: m[2], major: +m[3] };
  }
  return null;
}
function nodeMajor(out) { const m = /v(\d+)\./.exec(String(out || '')); return m ? +m[1] : 0; }
function parseAuth(t) {
  const li = /"loggedIn"\s*:\s*(true|false)/.exec(String(t || ''));
  const ex = /"loginExpiresAt"\s*:\s*"([^"]*)"/.exec(String(t || ''));
  return { loggedIn: !!li && li[1] === 'true', key: `${li ? li[1] : ''}|${ex ? ex[1] : ''}` };
}
function doctorBad(raw) {
  const i = String(raw).indexOf('{');
  if (i < 0) return null;
  const doc = JSON.parse(String(raw).slice(i));
  const bad = [];
  for (const c of doc.checks || []) { if (c.ok || c.optional || SOFT_DOCTOR.includes(String(c.name))) continue; bad.push(String(c.name)); }
  return bad;
}
function parakeetInstalled(raw) {
  try { const i = String(raw).indexOf('{'); const j = JSON.parse(String(raw).slice(i)); return (j.models || []).some(m => m.engine === 'parakeet' && m.installed); } catch { return false; }
}

class Setup extends EventEmitter {
  constructor({ dataDir, log }) {
    super();
    this.dataDir = dataDir;
    this.logFile = path.join(dataDir, 'instalacion.log');
    this.applog = log || (() => {});
    this.refreshEnv();
    this.steps = STEPS.map(s => ({ id: s.id, name: s.name, state: 'todo', text: '' }));
    this.running = false;
    this.error = '';
    this.pct = 0;
    this.status = '';
    this.login = null;
  }
  refreshEnv() { this.E = E.make(this.dataDir); }
  stepById(id) { return this.steps.find(s => s.id === id); }
  logLine(m) { try { fs.appendFileSync(this.logFile, `${new Date().toISOString().slice(11, 19)}  ${m}\n`); } catch {} }
  say(pct, text) { this.pct = pct; this.status = text; this.emit('changed'); }

  // corre un programa y guarda su salida en instalacion.log
  run(cmd, args, { timeoutMs = 30 * 60000, quiet } = {}) {
    return new Promise(resolve => {
      if (!quiet) this.logLine('> ' + [cmd, ...args].join(' '));
      let out = '';
      let child;
      try { child = cp.spawn(cmd, args, { env: this.E.env, cwd: this.E.paths.home, windowsHide: true }); }
      catch (e) { this.logLine('  no arrancó: ' + e.message); resolve({ code: -1, out: '' }); return; }
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
      const eat = d => { const s = d.toString(); out += s; if (out.length > 4e6) out = out.slice(-2e6); if (!quiet) { try { fs.appendFileSync(this.logFile, s); } catch {} } };
      child.stdout.on('data', eat); child.stderr.on('data', eat);
      child.on('error', e => { this.logLine('  error: ' + e.message); });
      child.on('close', code => { clearTimeout(t); if (!quiet) this.logLine(`  (salida ${code})`); resolve({ code: code == null ? -1 : code, out }); });
    });
  }
  which(n) { return E.which(n, this.E); }
  brew() { return this.which('brew'); }

  async download(url, dest) {
    this.logLine('bajando ' + url);
    const r = await fetch(url, { signal: AbortSignal.timeout(20 * 60000) });
    if (!r.ok) throw new Fail('HTTP ' + r.status + ' en ' + url);
    fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  }
  async fetchText(url) {
    const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Fail('HTTP ' + r.status + ' en ' + url);
    return await r.text();
  }

  // ------------------------------------------------------------ revisar
  async checkStep(id) {
    switch (id) {
      case 'git': {
        const g = this.which('git');
        if (!g) return false;
        if (g === '/usr/bin/git') return (await this.run('xcode-select', ['-p'], { quiet: true, timeoutMs: 15000 })).code === 0;
        return true;
      }
      case 'node': {
        const n = this.which('node');
        return !!n && nodeMajor((await this.run(n, ['-v'], { quiet: true, timeoutMs: 15000 })).out) >= 22;
      }
      case 'ffmpeg': return !!this.which('ffmpeg') && !!this.which('ffprobe');
      case 'claude': return !!E.claudePath(this.E);
      case 'editor': {
        const hf = this.which('hyperframes');
        if (!hf || !fs.existsSync(this.E.paths.skills)) return false;
        return parakeetInstalled((await this.run(hf, ['models', 'list', '--json'], { quiet: true, timeoutMs: 60000 })).out);
      }
      case 'cuenta': return (await this.authStatus()).loggedIn;
    }
    return false;
  }
  async authStatus() {
    const c = E.claudePath(this.E);
    if (!c) return { loggedIn: false, key: '' };
    const r = c.endsWith('.js') ? await this.run(process.execPath, [c, 'auth', 'status'], { quiet: true, timeoutMs: 30000 }) : await this.run(c, ['auth', 'status'], { quiet: true, timeoutMs: 30000 });
    return parseAuth(r.out);
  }
  async checkAll() {
    this.refreshEnv();
    for (const s of this.steps) {
      let ok = false;
      try { ok = await this.checkStep(s.id); } catch (e) { this.logLine(`revisar ${s.id}: ${e.message}`); }
      s.state = ok ? 'ok' : 'todo';
    }
    this.emit('changed');
    return this.steps.every(s => s.state === 'ok');
  }
  missing() { return this.steps.filter(s => s.state !== 'ok').map(s => s.id); }

  // ------------------------------------------------------------ instalar
  async installAll() {
    if (this.running) return false;
    this.running = true; this.error = '';
    this.logLine('=== instalación ===');
    try {
      for (const s of this.steps) {
        if (s.id === 'cuenta') continue;   // la cuenta se conecta con su propio boton
        if (s.state === 'ok') continue;
        s.state = 'run'; this.emit('changed');
        try {
          await this.install(s.id);
          this.refreshEnv();
          if (!(await this.checkStep(s.id))) throw new Fail(`No se pudo instalar ${s.name}. Revisa tu internet y toca Reintentar.`);
          s.state = 'ok';
        } catch (e) {
          s.state = 'err';
          this.error = e instanceof Fail ? e.message : `No se pudo instalar ${s.name} (${e.message}). Toca Reintentar.`;
          this.logLine('FALLA: ' + this.error);
          return false;
        } finally { this.emit('changed'); }
      }
      return true;
    } finally { this.running = false; this.status = ''; this.emit('changed'); }
  }

  async install(id) {
    const P = this.E.paths;
    fs.mkdirSync(P.tools, { recursive: true });
    if (id === 'git') {
      if (this.brew() && (await this.run('xcode-select', ['-p'], { quiet: true })).code === 0) { this.say(10, 'Instalando Git'); await this.run(this.brew(), ['install', 'git']); return; }
      this.say(5, 'Se abrió una ventana de Apple: toca «Instalar» y espera (tarda unos minutos)');
      await this.run('xcode-select', ['--install'], { timeoutMs: 60000 });
      const t0 = Date.now();
      while (Date.now() - t0 < 60 * 60000) {
        if ((await this.run('xcode-select', ['-p'], { quiet: true, timeoutMs: 15000 })).code === 0 && this.which('git')) return;
        await new Promise(r => setTimeout(r, 5000));
      }
      throw new Fail('No se instalaron las herramientas de Apple. Toca Reintentar y, en la ventana de Apple, toca «Instalar».');
    }
    if (id === 'node') {
      this.say(5, 'Buscando la última versión de Node.js');
      const sums = await this.fetchText(NODE_INDEX + 'SHASUMS256.txt');
      const pick = pickNodeTarball(sums, process.arch);
      if (!pick) throw new Fail('No encontré Node.js para esta Mac. Toca Reintentar.');
      const tmp = path.join(P.tools, 'tmp-node');
      fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
      const tgz = path.join(tmp, pick.file);
      this.say(15, 'Descargando Node.js');
      await this.download(NODE_INDEX + pick.file, tgz);
      if (crypto.createHash('sha256').update(fs.readFileSync(tgz)).digest('hex') !== pick.sha256) throw new Fail('Node.js se bajó dañado. Toca Reintentar.');
      this.say(70, 'Instalando Node.js');
      const r = await this.run('tar', ['-xzf', tgz, '-C', tmp]);
      if (r.code !== 0) throw new Fail('No se pudo descomprimir Node.js. Toca Reintentar.');
      const inner = path.join(tmp, pick.file.replace(/\.tar\.gz$/, ''));
      fs.rmSync(P.node, { recursive: true, force: true });
      fs.renameSync(inner, P.node);
      fs.rmSync(tmp, { recursive: true, force: true });
      return;
    }
    if (id === 'ffmpeg') {
      if (this.brew()) { this.say(10, 'Instalando FFmpeg'); await this.run(this.brew(), ['install', 'ffmpeg']); this.refreshEnv(); if (this.which('ffmpeg') && this.which('ffprobe')) return; }
      const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
      fs.mkdirSync(P.ffmpeg, { recursive: true });
      let k = 0;
      for (const name of ['ffmpeg', 'ffprobe']) {
        this.say(10 + 45 * k++, 'Descargando ' + name);
        const url = FFMPEG_URL.replace('{ARCH}', arch).replace('{NAME}', name);
        const r = await fetch(url, { signal: AbortSignal.timeout(20 * 60000) });
        if (!r.ok) throw new Fail('No se pudo bajar FFmpeg. Revisa tu internet y toca Reintentar.');
        const real = r.url;   // despues de la redireccion: .../<version>/ffmpeg.zip
        const zipBuf = Buffer.from(await r.arrayBuffer());
        const shaTxt = await this.fetchText(real + '.sha256');
        const want = (/[0-9a-f]{64}/i.exec(shaTxt) || [''])[0].toLowerCase();
        if (!want || crypto.createHash('sha256').update(zipBuf).digest('hex') !== want) throw new Fail('FFmpeg se bajó dañado. Toca Reintentar.');
        const zf = path.join(P.ffmpeg, name + '.zip');
        fs.writeFileSync(zf, zipBuf);
        extractZip(zf, P.ffmpeg);
        fs.unlinkSync(zf);
        try { fs.chmodSync(path.join(P.ffmpeg, name), 0o755); } catch {}
        await this.run('xattr', ['-d', 'com.apple.quarantine', path.join(P.ffmpeg, name)], { quiet: true, timeoutMs: 10000 });
      }
      return;
    }
    if (id === 'claude') {
      this.say(15, 'Descargando e instalando Claude');
      await this.run('/bin/bash', ['-c', CLAUDE_INSTALL]);
      return;
    }
    if (id === 'editor') {
      const npm = this.which('npm');
      if (!npm) throw new Fail('Falta Node.js. Toca Reintentar.');
      fs.mkdirSync(P.npm, { recursive: true });
      this.say(3, 'Descargando el editor');
      await this.run(npm, ['install', '-g', 'hyperframes@latest', '--force', '--no-fund', '--no-audit']);
      this.refreshEnv();
      const hf = this.which('hyperframes');
      if (!hf) throw new Fail('No se pudo instalar el editor. Revisa tu internet y toca Reintentar.');
      this.say(18, 'Enseñándole a la IA a editar');
      await this.run(hf, ['skills']);
      if (!fs.existsSync(P.skills)) throw new Fail('No se pudieron instalar las herramientas de la IA. Toca Reintentar.');
      this.say(34, 'Instalando el navegador del editor');
      await this.run(hf, ['browser', 'ensure']);
      this.say(50, 'Descargando el oído de la IA (600 MB)');
      const mc = await this.run(hf, ['models', 'install', 'parakeet']);
      const ml = await this.run(hf, ['models', 'list', '--json'], { timeoutMs: 60000 });
      if (!parakeetInstalled(ml.out) && mc.code !== 0) throw new Fail('No se terminó de descargar el oído de la IA. Revisa tu internet y toca Reintentar.');
      this.say(92, 'Revisando que todo funcione');
      const doc = await this.run(hf, ['doctor', '--json'], { timeoutMs: 5 * 60000 });
      let bad = [];
      try { bad = doctorBad(doc.out) || []; } catch (e) { this.logLine('doctor: ' + e.message); }
      if (bad.length) throw new Fail(`El editor no quedó bien (${bad.join(', ')}). Toca Reintentar.`);
      return;
    }
  }

  // ------------------------------------------------------------ cuenta de Claude
  // Abre la Terminal con "claude auth login" (ahi se ve el link/codigo si hace falta) y espera.
  async startLogin(openFile) {
    const c = E.claudePath(this.E);
    if (!c) return false;
    const before = (await this.authStatus()).key;
    const marker = path.join(this.dataDir, 'cuenta-lista.txt');
    try { fs.unlinkSync(marker); } catch {}
    const script = path.join(this.dataDir, 'Conectar cuenta de Claude.command');
    const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
    fs.writeFileSync(script, `#!/bin/bash\nclear\necho "Conectando tu cuenta de Claude para Zahid Studio..."\necho\nexport PATH=${q(this.E.env.PATH)}\n${q(c)} auth login\necho listo > ${q(marker)}\necho\necho "Listo. Ya puedes cerrar esta ventana y volver a Zahid Studio."\n`, { mode: 0o755 });
    try { fs.chmodSync(script, 0o755); } catch {}
    await openFile(script);
    this.login = { t0: Date.now(), before, marker };
    return true;
  }
  // true = conectada, false = todavia no, 'timeout' = se paso el tiempo
  async pollLogin() {
    if (!this.login) return false;
    const a = await this.authStatus();
    const done = fs.existsSync(this.login.marker) || a.key !== this.login.before;
    if (a.loggedIn && done) { this.login = null; this.stepById('cuenta').state = 'ok'; this.emit('changed'); return true; }
    if (Date.now() - this.login.t0 > 10 * 60000) { this.login = null; return 'timeout'; }
    return false;
  }

  snapshot() {
    return { steps: this.steps.map(s => ({ ...s })), running: this.running, error: this.error, pct: Math.round(this.pct), status: this.status, loggingIn: !!this.login, needLogin: this.stepById('cuenta').state !== 'ok', toolsOk: this.steps.filter(s => s.id !== 'cuenta').every(s => s.state === 'ok'), log: this.logFile };
  }
}

module.exports = { Setup, STEPS, pickNodeTarball, nodeMajor, parseAuth, doctorBad, parakeetInstalled };
