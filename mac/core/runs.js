'use strict';
// El trabajo de la IA: un "run" por proyecto, varios a la vez.
// Es el mismo flujo que app.ps1 (Windows) pero sin interfaz: main.js lo dibuja con screen().
// Regla de oro: nunca se dice "listo" si final.mp4 no existe, no es nuevo o no es un video valido.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const cp = require('child_process');
const { EventEmitter } = require('events');
const U = require('./util');
const P = require('./prompts');
const procs = require('./procs');

const STAGES_EDIT = [
  { n: 'Preparando tu video', lo: 1, hi: 10, tau: 45 },
  { n: 'Escuchando lo que dices', lo: 10, hi: 26, tau: 80 },
  { n: 'Armando la edición', lo: 26, hi: 72, tau: 260 },
  { n: 'Creando el video final', lo: 72, hi: 93, tau: 150 },
  { n: 'Revisando que quede bien', lo: 93, hi: 99, tau: 60 }];
const STAGES_CHAT = [
  { n: 'Entendiendo tu pedido', lo: 3, hi: 30, tau: 40 },
  { n: 'Haciendo el cambio', lo: 30, hi: 70, tau: 150 },
  { n: 'Creando el video nuevo', lo: 70, hi: 94, tau: 120 },
  { n: 'Revisando', lo: 94, hi: 99, tau: 40 }];

const ERRORS = {
  other: { icon: 'warn', title: 'Algo no salió bien', msg: 'La IA no pudo terminar. Toca Reintentar: sigue desde donde quedó.', retry: true },
  login: { icon: 'user', title: 'Conecta tu cuenta de Claude', msg: 'La IA necesita tu cuenta para trabajar. Toca el botón, inicia sesión en la página que se abre y vuelve aquí.', login: true },
  limit: { icon: 'clock', title: 'Llegaste al límite de Claude', msg: 'Tu plan de Claude se usó completo por ahora.{{WHEN}} Después toca Reintentar: sigue desde donde quedó.', retry: true },
  net: { icon: 'wifi', title: 'No hubo conexión', msg: 'No pude hablar con la IA. Revisa tu internet y toca Reintentar.', retry: true },
  stuck: { icon: 'clock', title: 'La IA se quedó pegada', msg: 'La detuve para que no se quede así. Toca Reintentar: sigue desde donde quedó.', retry: true },
  nofinal: { icon: 'warn', title: 'El video no se terminó', msg: 'La IA paró antes de crear el video. Toca Reintentar: sigue desde donde quedó.', retry: true },
  copy: { icon: 'file', title: 'No pude abrir tu video', msg: 'Revisa que el archivo exista y que quede espacio en el disco.' },
  setup: { icon: 'download', title: 'Falta instalar la IA', msg: 'Toca «Instalar lo que falta» y espera a que termine.', setup: true }
};

let bubbleSeq = 0;
function bubble(who, text, work) { return { id: ++bubbleSeq, who, text, work: !!work, pct: 0, sub: '' }; }

function newState() {
  return {
    dir: null, name: '', session: '', work: false, projT0: 0, fresh: false, pendErr: '', chatFail: false, doneMins: 0, wasBusy: false,
    mode: 'edit', busy: false, proc: null, exited: false, spawnErr: '', log: null, pos: 0, lastSize: -1, lastGrow: 0,
    t0: 0, stage: 0, stageT0: 0, pct: 0,
    done: false, isError: false, reply: '', limitHit: false, limitReset: 0, tasks: 0, drainT0: 0,
    feed: [], plain: [], copying: false, noSes: false,
    pend: new Set(), aliveT: 0, alive: false,
    backup: null, lastAsk: '', afterLogin: '', errKind: '',
    chat: [], wb: null, finishAt: 0, chatOn: true, doneTitle: '', doneSub: ''
  };
}

class Runs extends EventEmitter {
  // opts: videosDir, dataDir, claude {cmd, args}, env, ffprobe, log, timing {idleDoneSec, finalQuietSec, stuckSec, maxRunMin}, now()
  constructor(opts) {
    super();
    this.o = opts;
    this.t = Object.assign({ idleDoneSec: 150, finalQuietSec: 90, stuckSec: 1200, maxRunMin: 150, finishMs: 1100, renderCheckMs: 15000 }, opts.timing || {});
    this.now = opts.now || (() => Date.now());
    this.log = opts.log || (() => {});
    this.runs = new Map();
    this.cur = newState();
    this.view = 'start';
    this.startMsg = '';
    this.lastFile = path.join(opts.dataDir, 'ultimo.txt');
  }

  // ------------------------------------------------------------ utilidades
  stages(st) { return st.mode === 'edit' ? STAGES_EDIT : STAGES_CHAT; }
  shown(st) { return st === this.cur; }
  othersBusy(st) { for (const r of this.runs.values()) if (r.busy && r !== st) return true; return false; }
  anyBusy() { for (const r of this.runs.values()) if (r.busy) return true; return false; }
  busyCount() { let n = 0; for (const r of this.runs.values()) if (r.busy) n++; return n; }
  claudeOk() { return !!this.o.claude && U.isFile(this.o.claude.cmd); }
  finalOf(st) { return path.join(st.dir, 'final.mp4'); }
  validVideo(f) { return U.isValidVideo(f, this.o.ffprobe, this.log); }
  setCurrent(st) { this.cur = st; }
  addBubble(st, who, text, work) { const b = bubble(who, text, work); st.chat.push(b); if (st.chat.length > 80) st.chat.shift(); return b; }
  setBubbleText(st, b, msg) { if (!b || !st.chat.includes(b)) { this.addBubble(st, 'ia', msg); return; } b.text = msg; b.work = false; }

  addHistory(st, who, text) {
    if (!st.dir || !text) return;
    try { fs.appendFileSync(path.join(st.dir, '.chat.jsonl'), JSON.stringify({ who, text, at: new Date().toISOString() }) + '\n', 'utf8'); } catch {}
  }
  loadHistory(st) {
    const t = U.readText(path.join(st.dir, '.chat.jsonl'));
    if (!t) return 0;
    const lines = t.split('\n').filter(l => l.trim()).slice(-30);
    for (const l of lines) { try { const o = JSON.parse(l); if (o && o.text) this.addBubble(st, String(o.who), String(o.text)); } catch {} }
    return lines.length;
  }

  saveLast(st) {
    try {
      if (!st.dir) return;
      if (U.isFile(this.finalOf(st))) fs.writeFileSync(this.lastFile, st.dir, 'utf8');
      if (st.session) fs.writeFileSync(path.join(st.dir, '.sesion'), st.session, 'utf8');
    } catch (e) { this.log('guardar: ' + e.message); }
  }
  readLast() {
    const d = (U.readText(this.lastFile) || '').trim();
    if (d && U.isFile(path.join(d, 'final.mp4'))) return { dir: d, name: U.projName(d) };
    return null;
  }

  // ------------------------------------------------------------ pantallas
  showStart(msg) { this.cur = newState(); this.view = 'start'; this.startMsg = msg || ''; }
  showErr(st, kind) { st.errKind = kind; this.view = 'err'; }
  showDone(st) {
    this.view = 'chat';
    st.chat = [];
    const mins = st.doneMins > 0 ? st.doneMins : Math.max(1, Math.round((this.now() - st.projT0) / 60000));
    st.doneTitle = 'Tu video está listo';
    st.doneSub = `${st.name}  ·  hecho en ${mins} min`;
    this.addBubble(st, 'ia', '¡Listo! Tu video ya se abrió.\n\nSi quieres cambiar algo, escríbeme aquí abajo como si le hablaras a una persona, o toca una de las ideas.');
    st.chatOn = true;
    this.openVideo(st);
  }
  resumeLast(dir, quiet) {
    if (!dir || !U.isDir(dir)) { this.showStart(); return; }
    const st = this.cur;
    if (!st.dir || st.dir !== dir) { this.openProject(dir); return; }
    st.work = true; st.session = ''; st.afterLogin = '';
    st.name = U.projName(dir);
    st.session = (U.readText(path.join(dir, '.sesion')) || '').trim();
    this.view = 'chat';
    st.chat = [];
    st.doneTitle = 'Seguimos con tu video';
    st.doneSub = st.name + '  ·  ' + U.projWhen(dir);
    this.loadHistory(st);
    if (!quiet) this.addBubble(st, 'ia', `Aquí estoy de nuevo con «${st.name}». ¿Qué quieres cambiar?`);
    st.chatOn = true;
  }
  openVideo(st) { this.emit('open-video', this.finalOf(st), st.dir); }

  openProject(dir) {
    if (!dir || !U.isDir(dir)) return;
    let st = this.runs.get(dir);
    if (!st) {
      st = newState();
      st.dir = dir; st.name = U.projName(dir);
      st.session = (U.readText(path.join(dir, '.sesion')) || '').trim();
      st.work = !!st.session;
      this.runs.set(dir, st);
    }
    this.cur = st;
    if (st.busy) {
      if (st.mode === 'edit') { this.view = 'busy'; return; }
      this.view = 'chat';
      st.chat = [];
      st.doneTitle = 'Cambiando tu video';
      st.doneSub = st.name + '  ·  ' + U.projWhen(dir);
      this.loadHistory(st);
      st.wb = this.addBubble(st, 'ia', 'Trabajando en eso…', true);
      st.chatOn = false;
      return;
    }
    if (st.pendErr) { const ek = st.pendErr; st.pendErr = ''; st.fresh = false; this.showErr(st, ek); return; }
    if (st.fresh && st.mode === 'edit') { st.fresh = false; this.showDone(st); return; }
    if (st.fresh && st.mode === 'chat' && U.isFile(this.finalOf(st))) {
      st.fresh = false;
      this.resumeLast(dir, true);
      this.addBubble(st, 'ia', 'Tu video nuevo ya se abrió. ¿Quieres cambiar algo más?');
      this.openVideo(st);
      return;
    }
    st.fresh = false; st.chatFail = false;
    if (U.isFile(this.finalOf(st))) { this.resumeLast(dir); return; }
    st.projT0 = this.now();
    let ek = st.errKind || 'nofinal';
    if (ek === 'limit' && st.limitReset > 0 && st.limitReset * 1000 <= this.now()) ek = 'nofinal';
    this.showErr(st, ek);
  }

  // ------------------------------------------------------------ correr la IA
  resetRun(st, mode) {
    st.errKind = ''; st.chatFail = false;
    if (st.dir) this.runs.set(st.dir, st);
    st.mode = mode; st.busy = true; st.done = false; st.isError = false; st.reply = '';
    st.limitHit = false; st.limitReset = 0; st.tasks = 0; st.drainT0 = 0;
    st.stage = 0; st.pct = 0;
    st.t0 = this.now(); st.stageT0 = st.t0; st.lastGrow = st.t0; st.lastSize = -1; st.pos = 0;
    st.feed = []; st.plain = []; st.proc = null; st.exited = false; st.spawnErr = ''; st.log = null;
    st.pend = new Set(); st.aliveT = 0; st.alive = false; st.finishAt = 0;
  }

  startClaude(st, prompt, resumeId) {
    try {
      const pf = path.join(st.dir, '.pedido.txt');
      fs.writeFileSync(pf, prompt + '\n' + P.FEED, 'utf8');
      st.log = path.join(st.dir, '.registro.jsonl');
      if (U.isFile(st.log)) { try { fs.renameSync(st.log, path.join(st.dir, '.registro-anterior.jsonl')); } catch {} }
      const args = [...(this.o.claude.args || [])];
      if (resumeId) args.push('--resume', resumeId);
      else if (st.mode === 'chat' && !st.noSes) args.push('--continue');
      args.push('-p', '--verbose', '--output-format', 'stream-json', '--dangerously-skip-permissions');
      const inFd = fs.openSync(pf, 'r');
      const outFd = fs.openSync(st.log, 'w');
      let child;
      try {
        child = cp.spawn(this.o.claude.cmd, args, {
          cwd: st.dir, env: this.o.env || process.env, stdio: [inFd, outFd, outFd],
          detached: process.platform !== 'win32', windowsHide: true
        });
      } finally { fs.closeSync(inFd); fs.closeSync(outFd); }
      st.proc = child;
      child.on('exit', () => { if (st.proc === child) st.exited = true; });
      child.on('error', e => { if (st.proc === child) { st.exited = true; st.spawnErr = e.message; this.log('la IA no arrancó: ' + e.message); } });
      this.log(`inicio: modo=${st.mode} resume=${resumeId || ''} dir=${st.dir}`);
    } catch (e) {
      this.log('no pude iniciar la IA: ' + e.message);
      st.proc = null;
      this.completeRun(st, 'start');
    }
  }

  runProcs(st) {
    if (!st.t0) return [];
    return procs.runProcs({ rootPid: st.proc && st.proc.pid, dir: st.dir, sinceMs: st.t0, othersBusy: this.othersBusy(st) });
  }
  stopWork(st) {
    let left = [];
    try { left = this.runProcs(st).map(p => p.pid); } catch {}
    procs.killTree(st.proc);
    procs.killPids(left);
  }

  readNewLog(st, final) {
    const f = st.log;
    if (!f || !U.isFile(f)) return;
    let fd, buf, got = 0;
    try {
      fd = fs.openSync(f, 'r');
      const len = fs.fstatSync(fd).size;
      if (len !== st.lastSize) { st.lastSize = len; st.lastGrow = this.now(); }
      if (len <= st.pos) return;
      const want = Math.min(len - st.pos, 64 * 1024 * 1024);
      buf = Buffer.alloc(want);
      while (got < want) { const r = fs.readSync(fd, buf, got, want - got, st.pos + got); if (r <= 0) break; got += r; }
    } finally { if (fd !== undefined) fs.closeSync(fd); }
    if (got <= 0) return;
    let end = buf.lastIndexOf(10, got - 1);
    if (final) end = got - 1; else if (end < 0) return;
    st.pos += end + 1;
    const text = buf.toString('utf8', 0, end + 1);
    for (const ln of text.split('\n')) {
      const one = ln.replace(/\r$/, '');
      if (one.length > 1) { try { this.readLine(st, one); } catch (e) { this.log('linea: ' + e.message); } }
    }
  }

  readLine(st, ln) {
    if (ln[0] !== '{') { st.plain.push(ln); while (st.plain.length > 40) st.plain.shift(); return; }
    if (ln.length > 8388608) return;
    let o; try { o = JSON.parse(ln); } catch { return; }
    if (!o || typeof o !== 'object') return;
    const ty = String(o.type || '');
    if (ty === 'assistant') { this.readAssistant(st, o); return; }
    if (ty === 'user') {
      const um = o.message;
      if (um && Array.isArray(um.content)) for (const c of um.content) if (c && c.type === 'tool_result') st.pend.delete(String(c.tool_use_id));
      return;
    }
    if (ty === 'system') {
      if (o.session_id) this.setSession(st, String(o.session_id));
      if (o.subtype === 'task_started') { st.tasks++; this.testAction(st, String(o.description || '')); }
      else if (o.subtype === 'task_notification') st.tasks = Math.max(0, st.tasks - 1);
      return;
    }
    if (ty === 'result') {
      st.done = true;
      st.isError = !!o.is_error;
      st.reply = String(o.result || '');
      if (o.session_id) this.setSession(st, String(o.session_id));
      this.log(`resultado: error=${st.isError} subtipo=${o.subtype || ''}`);
      return;
    }
    if (ty === 'rate_limit_event') {
      const info = o.rate_limit_info;
      if (info && typeof info === 'object') {
        const s = String(info.status || '');
        if (s && !/^allowed/.test(s)) { st.limitHit = true; const r = Number(info.resetsAt); if (isFinite(r)) st.limitReset = r; }
      }
    }
  }
  setSession(st, id) {
    if (!id || id === st.session) return;
    st.session = id;
    try { if (st.dir) fs.writeFileSync(path.join(st.dir, '.sesion'), id, 'utf8'); } catch {}
  }
  readAssistant(st, o) {
    const msg = o.message;
    if (!msg || !Array.isArray(msg.content)) return;
    for (const c of msg.content) {
      if (!c || typeof c !== 'object') continue;
      if (c.type === 'text') {
        for (const l of String(c.text || '').split('\n')) { const m = /^\s*»\s*(.+)$/.exec(l); if (m) this.addFeed(st, m[1]); }
      } else if (c.type === 'tool_use') {
        st.work = true;
        if (c.id) st.pend.add(String(c.id));
        let act = String(c.name || '');
        if (c.input && typeof c.input === 'object') act += ' ' + String(c.input.command || '') + ' ' + String(c.input.file_path || '');
        this.testAction(st, act);
      }
    }
  }
  testAction(st, act) {
    if (!act) return;
    const isRender = /\brender\b/i.test(act) && !/--help/i.test(act);
    if (st.mode === 'edit') {
      if (isRender) this.setStage(st, 3);
      else if (/compositions[\\/]\w|\.html\b/i.test(act)) this.setStage(st, 2);
      else if (/transcri|parakeet|whisper/i.test(act)) this.setStage(st, 1);
    } else {
      if (isRender) this.setStage(st, 2);
      else if (/^(Write|Edit|MultiEdit)\b|\.html\b|sed -i|cat >/i.test(act)) this.setStage(st, 1);
    }
  }
  addFeed(st, line) {
    let t = String(line).replace(/[*_`#]/g, '').trim();
    if (!t) return;
    if (t.length > 64) t = t.slice(0, 61) + '…';
    if (st.feed.length && st.feed[st.feed.length - 1] === t) return;
    st.feed.push(t);
    while (st.feed.length > 20) st.feed.shift();
    if (st.mode === 'edit') {
      if (/escuch|transcrib/i.test(t)) this.setStage(st, 1);
      else if (/subt[ií]tul|m[uú]sica|efecto|animaci|escena|dibuj|dise[nñ]|gr[aá]fic|zoom|cort/i.test(t)) this.setStage(st, 2);
      else if (/(creando|generando|exportando|renderizando|guardando).{0,20}(video|final)/i.test(t)) this.setStage(st, 3);
    }
  }
  setStage(st, k) {
    const list = this.stages(st);
    if (k >= list.length) k = list.length - 1;
    if (k <= st.stage) return;
    st.stage = k; st.stageT0 = this.now();
  }
  updateProgress(st) {
    const list = this.stages(st);
    if (st.dir && U.isNewFile(this.finalOf(st), st.t0)) this.setStage(st, list.length - 1);
    const cur = list[Math.min(st.stage, list.length - 1)];
    const secs = (this.now() - st.stageT0) / 1000;
    const target = cur.lo + (cur.hi - cur.lo) * (1 - Math.exp(-secs / cur.tau));
    if (target > st.pct) st.pct = target;
    if (st.wb && st.wb.work) {
      const p = this.shownPct(st);
      st.wb.pct = p;
      const last = st.feed.length ? st.feed[st.feed.length - 1] : STAGES_CHAT[Math.min(st.stage, STAGES_CHAT.length - 1)].n;
      st.wb.sub = `${p}%  ·  ${last}`;
    }
  }
  shownPct(st) { return Math.floor(Math.min(99, st.pct)); }

  errorKind(st) {
    if (!this.claudeOk()) return 'setup';
    if (st.limitHit) return 'limit';
    const txt = st.reply + '\n' + st.plain.join('\n') + '\n' + st.spawnErr;
    if (/no conversation found/i.test(txt)) return 'nosession';
    if (/not logged in|\/login|invalid api key|oauth|authentication|unauthori[sz]ed|\b401\b|log ?in again/i.test(txt)) return 'login';
    if (/usage limit|limit reached|hit your limit|rate.?limit|out of (extra )?usage|credit balance|\b429\b/i.test(txt)) return 'limit';
    if (/overloaded|api error|econn|enotfound|etimedout|network|fetch failed|socket hang|connection (error|refused|reset)|\b50[0-4]\b|\b529\b/i.test(txt)) return 'net';
    return 'other';
  }

  renderAlive(st) {
    const now = this.now();
    if (now - st.aliveT < this.t.renderCheckMs) return st.alive;
    st.aliveT = now; st.alive = false;
    try { st.alive = procs.renderAlive(this.runProcs(st)); } catch {}
    return st.alive;
  }
  mtime(f) { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }

  testFinish(st) {
    const now = this.now();
    const fin = this.finalOf(st);
    if (st.done) {
      if (st.tasks > 0 && !st.exited) {
        if (!st.drainT0) st.drainT0 = now;
        const quiet = !U.isFile(fin) || (now - this.mtime(fin)) / 1000 > 20;
        if (!(quiet || (now - st.drainT0) / 1000 > 600)) return;
      }
      this.completeRun(st, 'result'); return;
    }
    if (st.exited) { this.readNewLog(st, true); this.completeRun(st, 'exit'); return; }
    const idle = (now - st.lastGrow) / 1000;
    if (st.mode === 'edit' && st.pend.size === 0 && idle > this.t.idleDoneSec && U.isNewFile(fin, st.t0) &&
      (now - this.mtime(fin)) / 1000 > this.t.finalQuietSec && !this.renderAlive(st)) { this.completeRun(st, 'idle'); return; }
    if (idle > this.t.stuckSec || (now - st.t0) / 60000 > this.t.maxRunMin) { this.completeRun(st, 'stuck'); return; }
  }

  cleanReply(raw) {
    if (!raw) return '';
    const keep = raw.split('\n').filter(l => !/^\s*»/.test(l)).map(l => l.trimEnd());
    let msg = keep.join('\n').replace(/\*\*/g, '').replace(/`/g, '').trim();
    msg = msg.replace(/(\n\s*){3,}/g, '\n\n');
    if (msg.length > 900) msg = msg.slice(0, 897) + '…';
    return msg;
  }

  repairFinal(st) {
    // un final.mp4 roto nunca cuenta como terminado
    const fin = this.finalOf(st);
    if (!U.isFile(fin)) return;
    if (this.validVideo(fin)) return;
    try { fs.renameSync(fin, path.join(st.dir, 'final-roto.mp4')); this.log('final roto: renombrado'); } catch (e) { this.log('final roto: ' + e.message); }
    this.emit('thumb-reset', st.dir);
  }
  restoreBackup(st, changed) {
    const fin = this.finalOf(st);
    if (!st.backup || !U.isFile(st.backup)) return false;
    let size = 0; try { size = fs.statSync(fin).size; } catch {}
    const bad = !U.isFile(fin) || size < 1000 || (changed && !this.validVideo(fin));
    if (!bad) return false;
    try { fs.copyFileSync(st.backup, fin); this.emit('thumb-reset', st.dir); this.log('volví al video anterior'); return true; } catch (e) { this.log('respaldo: ' + e.message); return false; }
  }

  completeRun(st, why) {
    if (!st.busy) return;
    st.busy = false;
    try { this.stopWork(st); } catch {}
    try {
      const fin = this.finalOf(st);
      let kind = '';
      if (why === 'stuck' || why === 'copy') kind = why;
      else if (!st.done || st.isError) kind = this.errorKind(st);
      this.log(`fin: modo=${st.mode} por=${why} error=${kind} sesion=${st.session}`);
      if (kind === 'nosession' && !st.noSes) {
        // la conversacion anterior ya no existe: se empieza una nueva una sola vez
        st.session = '';
        try { fs.unlinkSync(path.join(st.dir, '.sesion')); } catch {}
        const md = st.mode;
        this.resetRun(st, md);
        st.noSes = true;
        if (md === 'chat') this.startClaude(st, P.chatPrompt(st.lastAsk), '');
        else this.startClaude(st, P.editPrompt(P.EDIT, this.note(st)), '');
        return;
      }
      if (kind === 'nosession') kind = 'other';
      this.saveLast(st);
      const seen = this.shown(st);
      if (st.mode === 'edit') {
        if (U.isNewFile(fin, st.projT0) && this.validVideo(fin)) {
          st.doneMins = Math.max(1, Math.round((this.now() - st.projT0) / 60000));
          st.stage = STAGES_EDIT.length; st.pct = 100;
          if (seen) st.finishAt = this.now(); else st.fresh = true;
          this.emit('finished', st.dir, true);
        } else {
          this.repairFinal(st);
          const ek = kind || 'nofinal';
          st.errKind = ek;
          if (seen) this.showErr(st, ek); else st.pendErr = ek;
          this.emit('finished', st.dir, false);
        }
      } else {
        this.completeChat(st, kind);
      }
    } catch (e) {
      this.log('completar: ' + e.message);
      try {
        if (!this.shown(st)) { if (st.mode === 'edit') st.pendErr = 'other'; }
        else if (st.mode === 'edit') this.showErr(st, 'other');
        else { this.setBubbleText(st, st.wb, 'No pude hacer el cambio. Prueba de nuevo.'); st.chatOn = true; }
      } catch {}
    }
  }

  completeChat(st, kind) {
    const fin = this.finalOf(st);
    const changed = U.isNewFile(fin, st.t0);
    let valid = changed && this.validVideo(fin);
    const restored = this.restoreBackup(st, changed);
    if (restored) valid = false;
    let msg = this.cleanReply(st.reply);
    const seen = this.shown(st);
    if (kind === 'login' && !valid) {
      st.afterLogin = 'chat';
      if (!seen) { st.pendErr = 'login'; return; }
      this.setBubbleText(st, st.wb, 'Necesito que conectes tu cuenta de Claude para seguir.');
      st.chatOn = true;
      this.showErr(st, 'login');
      return;
    }
    if (valid) {
      if (kind || !msg) msg = 'Listo, ya hice el cambio.';
      this.addHistory(st, 'ia', msg);
      this.emit('thumb-reset', st.dir);
      this.emit('finished', st.dir, true);
      if (!seen) { st.fresh = true; return; }
      this.setBubbleText(st, st.wb, msg);
      this.addBubble(st, 'ia', 'Tu video nuevo ya se abrió. ¿Quieres cambiar algo más?');
      this.openVideo(st);
    } else {
      if (restored) msg = 'Algo falló al crear el video nuevo, así que dejé el anterior. Prueba pidiéndolo de otra forma.';
      else if (kind === 'limit') msg = 'Tu plan de Claude se usó completo por ahora.' + U.limitWhen(st.limitReset) + ' Después vuelve a pedírmelo.';
      else if (kind) msg = 'No pude hacer el cambio esta vez. Prueba de nuevo en un momento.';
      else if (!msg) msg = 'No hice cambios. Prueba explicándolo de otra forma.';
      this.addHistory(st, 'ia', msg);
      this.emit('finished', st.dir, false);
      if (!seen) { st.chatFail = true; return; }
      this.setBubbleText(st, st.wb, msg);
    }
    st.chatOn = true;
  }

  // una vuelta del reloj (cada 600 ms)
  tick() {
    for (const st of [...this.runs.values()]) {
      if (st.busy) {
        try { this.runTick(st); } catch (e) { this.log('tick: ' + e.message); }
      }
    }
    // al terminar una edicion se ve 100% un momento y despues se abre el chat
    const c = this.cur;
    if (c.finishAt && this.now() - c.finishAt >= this.t.finishMs && !c.busy) { c.finishAt = 0; if (this.view === 'busy') this.showDone(c); }
    for (const st of this.runs.values()) if (st !== c && st.finishAt) { st.finishAt = 0; st.fresh = true; }
  }
  runTick(st) {
    try { this.updateProgress(st); } catch (e) { this.log('progreso: ' + e.message); }
    if (st.copying) return;
    if (!st.proc) { this.completeRun(st, 'start'); return; }
    try { this.readNewLog(st, false); } catch (e) { this.log('leer: ' + e.message); }
    try { this.testFinish(st); } catch (e) { this.log('fin: ' + e.message); this.completeRun(st, 'other'); }
  }

  note(st) { return (U.readText(path.join(st.dir, '.pedido-usuario.txt')) || '').trim(); }

  // ------------------------------------------------------------ acciones
  removeDir(d) {
    try { if (d && path.resolve(d).startsWith(path.resolve(this.o.videosDir) + path.sep) && U.isDir(d)) fs.rmSync(d, { recursive: true, force: true }); } catch (e) { this.log('borrar: ' + e.message); }
  }

  startEdit(src, note) {
    if (!U.isVideoPath(src)) { this.showStart('Ese archivo no es un video. Prueba con otro (mp4, mov…).'); return null; }
    note = String(note || '').trim();
    const st = newState();
    this.cur = st;
    if (!this.claudeOk()) { this.showErr(st, 'setup'); return null; }
    const stem = path.basename(src, path.extname(src));
    let safe = stem.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '');
    if (safe.length > 40) safe = safe.slice(0, 40).replace(/-+$/, '');
    if (!safe) safe = 'video';
    const base = path.join(this.o.videosDir, `${safe}-${U.stamp(new Date(this.now()))}`);
    let dir = base, n = 2;
    while (U.exists(dir) && n < 50) dir = `${base}-${n++}`;
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { this.log('carpeta: ' + e.message); this.showErr(st, 'copy'); return null; }
    Object.assign(st, { dir, name: stem, session: '', work: false, projT0: this.now(), afterLogin: '', noSes: false });
    this.runs.set(dir, st);
    U.writeText(path.join(dir, '.nombre'), stem);
    if (note) { U.writeText(path.join(dir, '.pedido-usuario.txt'), note); this.addHistory(st, 'yo', note); }
    this.startMsg = '';
    this.resetRun(st, 'edit');
    this.view = 'busy';
    this.saveLast(st);
    st.copying = true;
    const dst = path.join(dir, 'original' + path.extname(src).toLowerCase());
    const part = path.join(dir, 'copiando.part');
    fsp.copyFile(src, part).then(() => fsp.rename(part, dst)).then(() => {
      st.copying = false;
      if (!st.busy) return;   // lo borraron mientras se copiaba
      this.startClaude(st, P.editPrompt(P.EDIT, note), '');
    }, e => {
      st.copying = false;
      this.log('copia: ' + e.message);
      this.removeDir(dir);
      if (!st.busy) return;
      if (this.shown(st)) { this.completeRun(st, 'copy'); this.emit('changed'); return; }
      st.busy = false;
      this.runs.delete(dir);
      this.emit('notice', `No pude abrir «${st.name}». Revisa que el archivo exista y que quede espacio en el disco.`);
      this.emit('changed');
    });
    return st;
  }

  retry() {
    const st = this.cur;
    if (st.busy) return;
    if (!st.dir || !U.isDir(st.dir)) { this.showStart(); return; }
    let hasOrig = false;
    try { hasOrig = fs.readdirSync(st.dir).some(f => /^original\./i.test(f)); } catch {}
    if (!hasOrig) { this.showStart(); return; }
    if (!this.claudeOk()) { this.showErr(st, 'setup'); return; }
    this.resetRun(st, 'edit');
    st.noSes = false;
    this.view = 'busy';
    if (st.session && st.work) this.startClaude(st, P.editPrompt(P.CONTINUE, this.note(st)), st.session);
    else this.startClaude(st, P.editPrompt(P.EDIT, this.note(st)), '');
  }

  sendChange(text, again) {
    const st = this.cur;
    const ask = String(text || '').trim();
    if (!ask || st.busy) return false;
    if (!st.dir || !U.isDir(st.dir)) return false;
    if (!this.claudeOk()) { this.showErr(st, 'setup'); return false; }
    const fin = this.finalOf(st);
    if (!again) { this.addBubble(st, 'yo', ask); this.addHistory(st, 'yo', ask); }
    st.lastAsk = ask;
    st.noSes = false;
    st.backup = null;
    if (U.isFile(fin)) {
      const bk = path.join(st.dir, '.anterior.mp4');
      try { fs.copyFileSync(fin, bk); st.backup = bk; } catch {}
    }
    this.resetRun(st, 'chat');
    st.chatOn = false;
    this.view = 'chat';
    st.wb = this.addBubble(st, 'ia', 'Trabajando en eso…', true);
    st.wb.sub = '0%  ·  ' + STAGES_CHAT[0].n;
    this.startClaude(st, P.chatPrompt(ask), st.session);
    return true;
  }

  // despues de conectar la cuenta: se sigue con lo que habia quedado
  afterLogin() {
    const st = this.cur;
    if (st.afterLogin === 'chat' && st.lastAsk) {
      st.afterLogin = '';
      this.view = 'chat';
      st.chat = [];
      st.doneTitle = 'Cambiando tu video';
      st.doneSub = st.name + '  ·  ' + U.projWhen(st.dir);
      this.loadHistory(st);
      this.sendChange(st.lastAsk, true);
    } else this.retry();
  }

  rename(dir, nn) {
    nn = String(nn || '').trim().slice(0, 80);
    if (!nn || nn === U.projName(dir)) return;
    if (!U.writeText(path.join(dir, '.nombre'), nn)) return;
    const st = this.runs.get(dir);
    if (st) { st.name = nn; if (this.cur === st && this.view === 'chat' && !st.busy) st.doneSub = nn + '  ·  ' + U.projWhen(dir); }
  }

  // eliminar: se corta la IA si estaba trabajando; trash() lo manda a la Papelera
  async remove(dir, trash) {
    const st = this.runs.get(dir);
    if (st && st.busy) { st.busy = false; try { this.stopWork(st); } catch {} }
    try { await trash(dir); } catch (e) {
      this.log('eliminar: ' + e.message);
      return false;
    }
    this.log('eliminado: ' + dir);
    this.runs.delete(dir);
    if ((U.readText(this.lastFile) || '').trim() === dir) { try { fs.unlinkSync(this.lastFile); } catch {} }
    if (this.cur.dir === dir) this.showStart();
    return true;
  }

  // al cerrar la app: se corta todo y nada queda a medias
  shutdown() {
    const all = new Set([...this.runs.values(), this.cur]);
    for (const st of all) if (st.busy) { st.busy = false; st.wasBusy = true; }
    for (const st of all) {
      try {
        if (st.wasBusy) this.stopWork(st);
        if (st.wasBusy && st.copying) this.removeDir(st.dir);
        else if (st.wasBusy && st.dir) {
          if (st.mode === 'chat') this.restoreBackup(st, U.isNewFile(this.finalOf(st), st.t0));
          this.repairFinal(st);
        }
      } catch {}
    }
    try { this.saveLast(this.cur); } catch {}
  }

  // ------------------------------------------------------------ lista de proyectos
  list(query, sort) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(this.o.videosDir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(this.o.videosDir, e.name))
        .filter(d => { const r = this.runs.get(d); return (r && r.busy) || d === this.cur.dir || hasOrig(d); });
    } catch {}
    const total = dirs.length;
    let rows = dirs.map(d => ({ dir: d, name: U.projName(d), when: U.projTime(d).getTime(), fin: U.isFile(path.join(d, 'final.mp4')) }));
    const q = U.plain(query);
    if (q) rows = rows.filter(r => U.plain(r.name).includes(q));
    const byWhenDesc = (a, b) => b.when - a.when;
    if (sort === 'antiguos') rows.sort((a, b) => a.when - b.when);
    else if (sort === 'nombre') rows.sort((a, b) => U.plain(a.name).localeCompare(U.plain(b.name), 'es') || byWhenDesc(a, b));
    else if (sort === 'pendientes') rows.sort((a, b) => (a.fin - b.fin) || byWhenDesc(a, b));
    else rows.sort(byWhenDesc);
    rows = rows.slice(0, 150);
    const onStart = this.view === 'start';
    const items = rows.map(r => {
      const rs = this.runs.get(r.dir);
      const it = { dir: r.dir, name: r.name, sel: !onStart && r.dir === this.cur.dir, fin: r.fin, dot: 'gray', status: '', live: false, strong: false };
      if (rs && rs.busy) { it.dot = 'live'; it.live = true; it.status = `${rs.mode === 'edit' ? 'Editando…' : 'Cambiando…'} ${this.shownPct(rs)}%`; }
      else if (rs && rs.pendErr) { it.dot = 'red'; it.status = 'Toca para ver qué pasó'; it.bad = true; }
      else if (rs && rs.chatFail) { it.dot = 'red'; it.status = 'No se pudo hacer el cambio'; it.bad = true; }
      else if (rs && (rs.fresh || (rs.finishAt && rs !== this.cur))) { it.dot = 'live'; it.status = '¡Listo! Toca para verlo'; it.strong = true; }
      else if (r.fin) { it.dot = 'green'; it.status = U.projWhen(r.dir); }
      else it.status = 'Sin terminar · ' + U.projWhen(r.dir);
      return it;
    });
    return { items, total, count: q ? `${rows.length} de ${total}` : (total ? String(total) : ''), empty: total && q ? 'Ningún video se llama así.' : 'Aquí van a aparecer los videos que edites.' };
  }

  // ------------------------------------------------------------ lo que se dibuja
  screen() {
    const st = this.cur;
    const s = { view: this.view };
    if (this.view === 'start') { s.start = { msg: this.startMsg, last: this.readLast() }; return s; }
    if (this.view === 'busy') {
      const list = STAGES_EDIT;
      const finishing = !st.busy && st.finishAt;
      const pct = finishing ? 100 : this.shownPct(st);
      const el = Math.max(0, Math.floor((this.now() - st.t0) / 1000));
      s.busy = {
        title: 'Editando tu video', pct,
        stages: list.map((g, k) => ({ n: g.n, state: k < st.stage ? 'done' : (k === st.stage ? 'cur' : 'todo') })),
        step: finishing ? '¡Listo!' : (st.copying ? 'Preparando tu video' : (st.drainT0 ? 'Guardando tu video' : (st.feed.length ? st.feed[st.feed.length - 1] : list[Math.min(st.stage, list.length - 1)].n))),
        time: `${Math.floor(el / 60)}:${String(el % 60).padStart(2, '0')}`,
        feed: st.feed.slice(-4)
      };
      return s;
    }
    if (this.view === 'chat') {
      s.chat = { title: st.doneTitle || 'Tu video está listo', sub: st.doneSub || st.name, bubbles: st.chat.map(b => ({ id: b.id, who: b.who, text: b.text, work: b.work, pct: b.pct, sub: b.sub })), enabled: !st.busy && st.chatOn !== false, hasFinal: U.isFile(this.finalOf(st)) };
      return s;
    }
    if (this.view === 'err') {
      const k = ERRORS[st.errKind] ? st.errKind : 'other';
      const e = ERRORS[k];
      s.err = { kind: k, icon: e.icon, title: e.title, msg: e.msg.replace('{{WHEN}}', U.limitWhen(st.limitReset)), retry: !!e.retry, login: !!e.login, setup: !!e.setup };
      return s;
    }
    return s;
  }
}

const origCache = new Set();
function hasOrig(d) {
  if (origCache.has(d)) return true;
  try { if (fs.readdirSync(d).some(f => /^original\./i.test(f))) { origCache.add(d); return true; } } catch {}
  return false;
}

module.exports = { Runs, STAGES_EDIT, STAGES_CHAT, ERRORS, newState };
