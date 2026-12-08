'use strict';
// Arranque de Zahid Studio para Mac. Esta parte viene dentro del .dmg y casi nunca cambia;
// la app de verdad ("core") se actualiza sola desde GitHub/Drive (ver core/update.js).
const { app, dialog } = require('electron');
const path = require('path');
const boot = require('./boot');

const SHELL_VERSION = 1;
app.setName('Zahid Studio');
if (process.env.ZS_DATA) app.setPath('userData', process.env.ZS_DATA);   // solo pruebas
const dataDir = app.getPath('userData');
const coresDir = path.join(dataDir, 'core');
const bundledDir = path.join(__dirname, '..', 'core');

let pick = boot.pickCore({ bundledDir, coresDir, shellVersion: SHELL_VERSION });
let core;
try {
  core = require(path.join(pick.dir, 'main.js'));
} catch (e) {
  if (pick.bundled) {
    app.whenReady().then(() => { dialog.showErrorBox('Zahid Studio', 'La app no pudo abrir: ' + e.message); app.quit(); });
    return;
  }
  boot.markFailed(coresDir, pick.version);
  pick = { dir: bundledDir, version: 'bundled', bundled: true, updated: false };
  core = require(path.join(bundledDir, 'main.js'));
}

core.start({
  shellVersion: SHELL_VERSION,
  coreDir: pick.dir,
  coresDir,
  bundledDir,
  dataDir,
  justUpdated: pick.updated,
  markStarted: () => { if (!pick.bundled) boot.markStarted(coresDir, pick.version); },
  boot
});
