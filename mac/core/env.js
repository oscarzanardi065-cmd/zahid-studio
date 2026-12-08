'use strict';
// Donde estan los programas en la Mac. Las apps abiertas desde el Dock reciben un PATH minimo
// (/usr/bin:/bin...), asi que se arma uno completo: lo que instala Zahid Studio, Homebrew,
// ~/.local/bin (Claude) y el PATH de la terminal de la persona.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const IS_WIN = process.platform === 'win32';
const SEP = IS_WIN ? ';' : ':';

function loginShellPath() {
  if (process.platform !== 'darwin') return [];
  try {
    const sh = process.env.SHELL || '/bin/zsh';
    const r = cp.spawnSync(sh, ['-ilc', 'printf "\\n__ZS__%s" "$PATH"'], { encoding: 'utf8', timeout: 6000 });
    const m = /__ZS__(.*)$/m.exec(r.stdout || '');
    return m ? m[1].split(':').filter(Boolean) : [];
  } catch { return []; }
}

function make(dataDir, opts = {}) {
  const home = os.homedir();
  const tools = path.join(dataDir, 'herramientas');
  const paths = {
    home, tools,
    node: path.join(tools, 'node'),
    npm: path.join(tools, 'npm'),
    ffmpeg: path.join(tools, 'ffmpeg'),
    localBin: path.join(home, '.local', 'bin'),
    skills: path.join(home, '.claude', 'skills', 'hyperframes')
  };
  const ours = IS_WIN ? [paths.localBin] : [paths.localBin, path.join(paths.node, 'bin'), path.join(paths.npm, 'bin'), paths.ffmpeg, '/opt/homebrew/bin', '/usr/local/bin'];
  const shellPath = opts.skipLoginShell ? [] : loginShellPath();
  const base = (process.env.PATH || process.env.Path || '').split(SEP).filter(Boolean);
  const sys = IS_WIN ? [] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const all = [];
  for (const d of [...ours, ...shellPath, ...base, ...sys]) if (d && !all.includes(d)) all.push(d);
  const env = Object.assign({}, process.env);
  delete env.Path;
  env.PATH = all.join(SEP);
  if (!IS_WIN) {
    env.NPM_CONFIG_PREFIX = paths.npm;          // "npm -g" sin pedir clave de administrador
    if (!env.LANG) env.LANG = 'en_US.UTF-8';
  }
  delete env.ELECTRON_RUN_AS_NODE;
  return { env, paths, dirs: all };
}

function which(name, E) {
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const d of E.dirs) {
    for (const x of exts) {
      const f = path.join(d, name + x);
      try { const s = fs.statSync(f); if (s.isFile()) { if (!IS_WIN) fs.accessSync(f, fs.constants.X_OK); return f; } } catch {}
    }
  }
  return null;
}

function claudePath(E) {
  if (process.env.ZS_CLAUDE) return process.env.ZS_CLAUDE;   // solo pruebas (claude falso)
  const own = path.join(E.paths.localBin, IS_WIN ? 'claude.exe' : 'claude');
  try { if (fs.statSync(own).isFile()) return own; } catch {}
  return which('claude', E);
}

// como se lanza "claude": en pruebas el claude falso es un .js que corre con node
function claudeCmd(E) {
  const c = claudePath(E);
  if (!c) return { cmd: path.join(E.paths.localBin, 'claude'), args: [] };
  if (c.endsWith('.js')) return { cmd: process.execPath, args: [c], node: true };
  return { cmd: c, args: [] };
}

module.exports = { make, which, claudePath, claudeCmd, IS_WIN };
