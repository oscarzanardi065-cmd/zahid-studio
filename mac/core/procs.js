'use strict';
// Procesos que lanza la IA: listarlos y cortarlos.
// En Mac la IA arranca en su propio grupo de procesos (detached), asi que se corta el grupo entero
// y despues se barre lo que haya quedado suelto (hijos, o programas que nombran la carpeta del proyecto).
const cp = require('child_process');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

// "[[dd-]hh:]mm:ss" (columna etime de ps) -> segundos
function parseEtime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(s).trim());
  if (!m) return 0;
  return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+m[3]) * 60 + (+m[4]);
}

// "  123   1  01:02 /usr/bin/thing --arg" -> {pid, ppid, age, cmd, name}
function parsePs(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cmd = m[4];
    const exe = cmd.split(/\s+/)[0] || '';
    out.push({ pid: +m[1], ppid: +m[2], age: parseEtime(m[3]), cmd, name: exe.split('/').pop().toLowerCase() });
  }
  return out;
}

function listAll() {
  if (IS_WIN) return [];   // en Windows (solo pruebas) no se barre: alcanza con taskkill /T
  try {
    const r = cp.spawnSync('ps', ['-axo', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', timeout: 8000, maxBuffer: 16 * 1024 * 1024 });
    return parsePs(r.stdout || '');
  } catch { return []; }
}

const WORKERS = ['sh', 'bash', 'zsh', 'node', 'chrome-headless-shell', 'chrome', 'google chrome', 'ffmpeg', 'ffprobe', 'python', 'python3', 'claude'];
const RENDER = ['ffmpeg', 'chrome-headless-shell'];

// Programas de UNA corrida: descendientes de la IA, o que nombran su carpeta.
// Si no hay otro proyecto trabajando, tambien los del editor que quedaron sueltos.
function runProcs({ rootPid, dir, sinceMs, othersBusy, all, nowMs }) {
  const list = all || listAll();
  const now = nowMs || Date.now();
  const maxAge = Math.max(0, (now - sinceMs) / 1000 + 2);
  const kids = new Set();
  if (rootPid) kids.add(rootPid);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of list) if (kids.has(p.ppid) && !kids.has(p.pid) && p.age <= maxAge) { kids.add(p.pid); grew = true; }
  }
  const d = dir ? String(dir).replace(/\/+$/, '') : '';
  return list.filter(p => p.age <= maxAge && p.pid !== process.pid && (
    kids.has(p.pid) ||
    (d && WORKERS.includes(p.name) && p.cmd.includes(d)) ||
    (!othersBusy && ['node', 'chrome-headless-shell', 'ffmpeg'].includes(p.name) && /hyperframes/i.test(p.cmd))));
}

function renderAlive(procsOfRun) {
  return procsOfRun.some(p => RENDER.includes(p.name) || (p.name === 'node' && /hyperframes/i.test(p.cmd)));
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (IS_WIN) cp.spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, timeout: 15000 });
    else process.kill(-child.pid, 'SIGKILL');   // todo el grupo
  } catch {}
  try { child.kill('SIGKILL'); } catch {}
}

function killPids(pids) {
  for (const pid of pids) {
    if (!pid || pid === process.pid) continue;
    try {
      if (IS_WIN) cp.spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, timeout: 15000 });
      else process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

module.exports = { parseEtime, parsePs, listAll, runProcs, renderAlive, killTree, killPids, IS_MAC, IS_WIN };
