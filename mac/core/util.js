'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.wmv', '.mts', '.m2ts', '.3gp', '.mpg', '.mpeg', '.mp3', '.m4a', '.wav', '.aac', '.ogg', '.flac', '.opus'];

function exists(f) { try { fs.accessSync(f); return true; } catch { return false; } }
function isFile(f) { try { return fs.statSync(f).isFile(); } catch { return false; } }
function isDir(f) { try { return fs.statSync(f).isDirectory(); } catch { return false; } }
function readText(f) { try { return fs.readFileSync(f, 'utf8').replace(/^﻿/, ''); } catch { return null; } }
function writeText(f, t) { try { fs.writeFileSync(f, t, 'utf8'); return true; } catch { return false; } }

function isVideoPath(p) {
  if (!p || !isFile(p)) return false;
  return VIDEO_EXT.includes(path.extname(p).toLowerCase());
}

// minusculas y sin tildes: "Vídeo" se encuentra buscando "video"
function plain(t) { return String(t || '').trim().toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, ''); }

function pad(n, w = 2) { return String(n).padStart(w, '0'); }
function stamp(d) { return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; }
function hhmm(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }

// nombre de la carpeta del proyecto: "mi-video-20261208-153000(-2)"
const STAMP_RX = /-(\d{8})-(\d{6})(-\d+)?$/;
function projTime(dir) {
  const m = STAMP_RX.exec(path.basename(dir));
  if (m) {
    const s = m[1] + m[2];
    const d = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
    if (!isNaN(d)) return d;
  }
  try { return fs.statSync(dir).birthtime; } catch { return new Date(0); }
}
function projName(dir) {
  const t = readText(path.join(dir, '.nombre'));
  if (t && t.trim()) return t.trim();
  return path.basename(dir).replace(/-\d{8}-\d{4,6}(-\d+)?$/, '');
}
function projWhen(dir, now = new Date()) {
  const d = projTime(dir);
  if (sameDay(d, now)) return 'Hoy ' + hhmm(d);
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (sameDay(d, y)) return 'Ayer ' + hhmm(d);
  return new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' }).format(d).replace(/\./g, '');
}

function limitWhen(resetSec, now = new Date()) {
  if (!resetSec || resetSec <= 0) return '';
  try {
    const d = new Date(resetSec * 1000);
    if (sameDay(d, now)) return ' Se libera a las ' + hhmm(d) + '.';
    const t = new Date(now); t.setDate(t.getDate() + 1);
    if (sameDay(d, t)) return ' Se libera mañana a las ' + hhmm(d) + '.';
    return ' Se libera el ' + new Intl.DateTimeFormat('es-ES', { weekday: 'long' }).format(d) + ' a las ' + hhmm(d) + '.';
  } catch { return ''; }
}

// archivo nuevo (escrito despues de "since", en ms) y con algo adentro
function isNewFile(f, since) {
  try { const s = fs.statSync(f); return s.isFile() && s.size > 1000 && s.mtimeMs > since; } catch { return false; }
}

// ¿es un video que se puede abrir? Con ffprobe: dura mas de 0,3 s. Sin ffprobe: al menos tiene que parecer un MP4/MOV.
const videoCache = new Map();
function looksLikeMp4(f) {
  try {
    const fd = fs.openSync(f, 'r');
    const b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0); fs.closeSync(fd);
    return b.toString('latin1', 4, 8) === 'ftyp';
  } catch { return false; }
}
function isValidVideo(f, ffprobe, log) {
  let st;
  try { st = fs.statSync(f); if (!st.isFile() || st.size < 1000) return false; } catch { return false; }
  const key = `${f}|${st.size}|${st.mtimeMs}`;
  if (videoCache.has(key)) return videoCache.get(key);
  let ok;
  if (!ffprobe) ok = looksLikeMp4(f);
  else {
    try {
      const r = cp.spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8', timeout: 30000, windowsHide: true });
      if (r.error && r.error.code === 'ETIMEDOUT') { if (log) log('ffprobe no respondió'); return true; }
      if (r.error) { if (log) log('ffprobe: ' + r.error.message); return looksLikeMp4(f); }
      const dur = parseFloat(String(r.stdout || '').trim());
      ok = r.status === 0 && isFinite(dur) && dur > 0.3;
      if (!ok && log) log(`video no valido: ${f} ${String(r.stderr || '').trim()}`);
    } catch (e) { if (log) log('ffprobe: ' + e.message); return looksLikeMp4(f); }
  }
  videoCache.set(key, ok);
  return ok;
}

function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

module.exports = { VIDEO_EXT, exists, isFile, isDir, readText, writeText, isVideoPath, plain, stamp, projTime, projName, projWhen, limitWhen, isNewFile, isValidVideo, looksLikeMp4, cmpVer };
