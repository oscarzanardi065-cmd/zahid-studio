'use strict';
// Zahid Studio para Mac (Electron). Parte que se actualiza sola: la arranca shell/main.js.
// runs.js hace el trabajo de la IA; aca solo se une con la ventana, los dialogos y el sistema.
const { app, BrowserWindow, ipcMain, dialog, shell, screen: displays } = require('electron');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { pathToFileURL } = require('url');
const U = require('./util');
const ENV = require('./env');
const { Runs } = require('./runs');
const { Setup } = require('./setup');
const { Updater } = require('./update');

const CORE = JSON.parse(fs.readFileSync(path.join(__dirname, 'core.json'), 'utf8'));
const VERSION = String(CORE.version);
const TICK_MS = 600;
const SORTS = { recientes: 'Recientes', antiguos: 'Más antiguos', nombre: 'Nombre (A-Z)', pendientes: 'Sin terminar primero' };

function start(ctx) {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }

  const dataDir = ctx.dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  const logFile = path.join(dataDir, 'app.log');
  const log = m => {
    try {
      if (U.isFile(logFile) && fs.statSync(logFile).size > 2 * 1048576) fs.unlinkSync(logFile);
      const d = new Date(), p2 = n => String(n).padStart(2, '0');
      fs.appendFileSync(logFile, `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}  ${m}\n`);
    } catch {}
  };
  const FAKE = process.env.ZS_FAKE === '1';   // solo pruebas: claude falso y sin instalar nada
  const videosDir = process.env.ZS_VIDEOS || path.join(app.getPath('videos'), 'Zahid Studio');
  try { fs.mkdirSync(videosDir, { recursive: true }); } catch {}

  let E = ENV.make(dataDir, { skipLoginShell: FAKE });
  const claude = ENV.claudeCmd(E);
  if (claude.node) E.env.ELECTRON_RUN_AS_NODE = '1';
  const runs = new Runs({ videosDir, dataDir, claude, env: E.env, ffprobe: ENV.which('ffprobe', E), log, timing: ctx.timing });
  const setup = new Setup({ dataDir, log });
  const upd = new Updater({ coreDir: ctx.coreDir, coresDir: ctx.coresDir, version: VERSION, shellVersion: ctx.shellVersion, boot: ctx.boot, log, isBusy: () => runs.anyBusy() });

  const okFile = path.join(dataDir, 'instalado.json');
  let setupView = !FAKE && !U.isFile(okFile);   // primera vez: pantalla de instalacion hasta revisar todo
  let checking = setupView;
  let sort = (U.readText(path.join(dataDir, 'orden.txt')) || '').trim();
  if (!SORTS[sort]) sort = 'recientes';
  let query = '';
  let win = null;
  let lastSent = '';
  let lastInput = 0;
  let uiBusy = false;          // la persona tiene algo escrito o un aviso abierto
  let quietClose = false;
  let pendingOpen = [];        // videos que llegan por "Abrir con" antes de que la ventana este lista
  let rendererReady = false;

  log(`abre version ${VERSION}${ctx.justUpdated ? ' (recien actualizada)' : ''} shell ${ctx.shellVersion}`);

  // ------------------------------------------------------------ miniaturas
  const thumbTried = new Set();
  let thumbBusy = false;
  function thumbFor(dir) {
    const tf = path.join(dir, '.miniatura.jpg');
    const fin = path.join(dir, 'final.mp4');
    if (!U.isFile(fin)) return '';
    if (U.isFile(tf)) { try { return pathToFileURL(tf).href + '?t=' + Math.round(fs.statSync(tf).mtimeMs); } catch { return ''; } }
    if (!thumbBusy && !thumbTried.has(dir)) {
      const ff = ENV.which('ffmpeg', E);
      thumbTried.add(dir);
      if (ff) {
        thumbBusy = true;
        cp.execFile(ff, ['-y', '-v', 'error', '-ss', '0.8', '-i', fin, '-frames:v', '1', '-vf', 'scale=176:110:force_original_aspect_ratio=increase,crop=176:110', tf], { timeout: 30000, windowsHide: true }, () => { thumbBusy = false; push(true); });
      }
    }
    return '';
  }
  runs.on('thumb-reset', d => { try { fs.unlinkSync(path.join(d, '.miniatura.jpg')); } catch {} thumbTried.delete(d); });
  runs.on('open-video', f => { if (process.env.ZS_NO_OPEN) { log('abriría ' + f); return; } shell.openPath(f).then(err => { if (err) shell.showItemInFolder(f); }); });
  runs.on('notice', msg => send('notice', { title: 'Zahid Studio', msg }));
  runs.on('changed', () => push(true));
  runs.on('finished', () => {
    // aviso en el Dock si la ventana no esta al frente
    try { if (win && !win.isFocused() && process.platform === 'darwin') app.dock.bounce('informational'); } catch {}
  });

  // ------------------------------------------------------------ lo que ve la persona
  function buildScreen() {
    const list = runs.list(query, sort);
    for (const it of list.items) it.thumb = thumbFor(it.dir);
    let s;
    if (setupView) s = { view: 'setup', setup: Object.assign(setup.snapshot(), { checking }) };
    else s = runs.screen();
    s.list = list;
    s.sort = { key: sort, label: SORTS[sort], all: SORTS };
    s.upd = upd.pill;
    s.platform = process.platform;
    s.version = VERSION;
    return s;
  }
  function send(ch, data) { try { if (win && !win.isDestroyed()) win.webContents.send(ch, data); } catch {} }
  function push(force) {
    if (!win || !rendererReady) return;
    const s = buildScreen();
    const j = JSON.stringify(s);
    if (j === lastSent) return;
    lastSent = j;
    send('screen', s);
  }

  // ------------------------------------------------------------ revisar lo instalado
  async function recheck(background) {
    if (FAKE) return;
    checking = !background || setupView;
    push(true);
    let ok = false;
    try { ok = await setup.checkAll(); } catch (e) { log('revisar: ' + e.message); }
    checking = false;
    const snap = setup.snapshot();
    if (ok) { U.writeText(okFile, JSON.stringify({ version: VERSION, at: new Date().toISOString() })); setupView = false; }
    else if (!snap.toolsOk) { setupView = true; try { fs.unlinkSync(okFile); } catch {} }
    else if (!background) setupView = true;   // falta solo la cuenta: se pide en la pantalla de instalacion
    refreshTools();
    push(true);
  }
  function refreshTools() {
    E = ENV.make(dataDir, { skipLoginShell: FAKE });
    const c = ENV.claudeCmd(E);
    if (c.node) E.env.ELECTRON_RUN_AS_NODE = '1';
    runs.o.claude = c; runs.o.env = E.env; runs.o.ffprobe = ENV.which('ffprobe', E);
  }
  setup.on('changed', () => push(true));
  upd.on('changed', () => push(true));
  upd.on('open-url', u => shell.openExternal(u));
  upd.on('restart', () => {
    quietClose = true;
    setTimeout(() => { app.relaunch(); app.exit(0); }, 600);
  });

  // ------------------------------------------------------------ login (pantalla de error o de instalacion)
  let loginTimer = null;
  async function startLogin(fromSetup) {
    if (loginTimer) return;
    const ok = await setup.startLogin(f => shell.openPath(f));
    if (!ok) { send('notice', { title: 'Falta instalar la IA', msg: 'Abre la instalación de nuevo y espera a que termine.' }); return; }
    send('login-wait', { msg: 'Se abrió una ventana para iniciar sesión. Cuando termines, esto sigue solo.' });
    let polling = false;
    loginTimer = setInterval(async () => {
      if (polling) return;
      polling = true;
      const r = await setup.pollLogin().catch(() => false);
      polling = false;
      if (!loginTimer) return;
      if (r === true) {
        clearInterval(loginTimer); loginTimer = null;
        log('cuenta conectada');
        if (fromSetup || setupView) { await recheck(false); }
        else runs.afterLogin();
        push(true);
      } else if (r === 'timeout') {
        clearInterval(loginTimer); loginTimer = null;
        send('login-wait', { msg: 'No se conectó. Toca el botón otra vez.', again: true });
      }
    }, 2500);
    push(true);
  }
  function stopLogin() { if (loginTimer) { clearInterval(loginTimer); loginTimer = null; } setup.login = null; }

  // ------------------------------------------------------------ acciones de la ventana
  function beginEdit(file, note) {
    stopLogin();
    if (setupView) { send('notice', { title: 'Falta terminar la instalación', msg: 'Termina de instalar lo que falta y después elige tu video.' }); return; }
    runs.startEdit(file, note);
    push(true);
  }
  const actions = {
    ready() { rendererReady = true; lastSent = ''; push(true); if (ctx.markStarted) ctx.markStarted(); for (const f of pendingOpen.splice(0)) beginEdit(f, ''); return true; },
    async pick({ note }) {
      const r = await dialog.showOpenDialog(win, { title: 'Elige tu video', properties: ['openFile'], filters: [{ name: 'Videos y audios', extensions: U.VIDEO_EXT.map(x => x.slice(1)) }, { name: 'Todos los archivos', extensions: ['*'] }] });
      if (!r.canceled && r.filePaths[0]) { beginEdit(r.filePaths[0], note); return true; }
      return false;
    },
    drop({ file, note }) { if (!file) return false; if (runs.cur.busy || !['start', 'err'].includes(runs.view)) return false; beginEdit(file, note); return true; },
    open({ dir }) { stopLogin(); runs.openProject(dir); push(true); },
    rename({ dir, name }) { runs.rename(dir, name); push(true); },
    async remove({ dir }) {
      stopLogin();
      const ok = await runs.remove(dir, d => shell.trashItem(d));
      if (!ok) send('notice', { title: 'No pude eliminarlo', msg: 'Puede que el video esté abierto en otro programa. Ciérralo y prueba otra vez.' });
      push(true);
      return ok;
    },
    folder({ dir }) { const fin = path.join(dir || runs.cur.dir, 'final.mp4'); if (U.isFile(fin)) shell.showItemInFolder(fin); else shell.openPath(dir || runs.cur.dir); },
    watch() { if (runs.cur.dir) runs.openVideo(runs.cur); },
    newVideo() { stopLogin(); runs.showStart(); push(true); },
    last() { const l = runs.readLast(); if (l) runs.openProject(l.dir); push(true); },
    send({ text }) { const ok = runs.sendChange(text, false); push(true); return ok; },
    retry() { runs.retry(); push(true); },
    login() { return startLogin(false); },
    back() { stopLogin(); runs.showStart(); push(true); },
    search({ q }) { query = String(q || '').slice(0, 60); push(true); },
    sort({ key }) { if (SORTS[key]) { sort = key; U.writeText(path.join(dataDir, 'orden.txt'), key); } push(true); },
    ig() { shell.openExternal('https://www.instagram.com/zahidangeless/'); },
    updClick() {
      const r = upd.click(runs.anyBusy());
      if (r === 'ask') {
        let msg = 'Zahid Studio se cierra y se vuelve a abrir solo en unos segundos. Tus videos no se tocan.';
        if (upd.man.notas) msg = upd.man.notas + '\n\n' + msg;
        return { ask: true, title: 'Actualizar a la versión ' + upd.man.version, msg };
      }
      push(true);
      return { ask: false };
    },
    updConfirm() { if (!runs.anyBusy()) upd.confirm(); },
    setupInstall() { setup.installAll().then(() => recheck(false)); push(true); },
    setupLogin() { return startLogin(true); },
    setupRecheck() { recheck(false); },
    openLog() { shell.showItemInFolder(setup.logFile); },
    activity({ busy }) { lastInput = Date.now(); uiBusy = !!busy; }
  };
  ipcMain.handle('zs:act', async (_e, name, arg) => {
    lastInput = Date.now();
    const fn = actions[name];
    if (!fn) return null;
    try { return await fn(arg || {}); } catch (e) { log(`accion ${name}: ${e.message}`); return null; }
  });

  // ------------------------------------------------------------ ventana
  const boundsFile = path.join(dataDir, 'ventana.json');
  function createWindow() {
    const opts = {
      width: 920, height: 740, minWidth: 800, minHeight: 580, show: false, backgroundColor: '#0E1012', title: 'Zahid Studio',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
    };
    if (process.platform === 'darwin') Object.assign(opts, { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } });
    let max = false;
    try {
      const b = JSON.parse(fs.readFileSync(boundsFile, 'utf8'));
      const wa = displays.getDisplayMatching(b).workArea;
      if (b.width >= 800 && b.height >= 580 && b.x >= wa.x - 20 && b.y >= wa.y - 20 && b.x + 200 <= wa.x + wa.width && b.y + 100 <= wa.y + wa.height) {
        Object.assign(opts, { x: b.x, y: b.y, width: Math.min(b.width, wa.width), height: Math.min(b.height, wa.height) });
        max = !!b.max;
      }
    } catch {}
    if (process.env.ZS_WIN_SIZE) { const [w, h] = process.env.ZS_WIN_SIZE.split('x').map(Number); Object.assign(opts, { width: w, height: h }); max = false; delete opts.x; delete opts.y; }
    win = new BrowserWindow(opts);
    win.setMenuBarVisibility(false);
    win.loadFile(path.join(__dirname, 'ui', 'index.html'));
    win.once('ready-to-show', () => { if (max) win.maximize(); if (!process.env.ZS_HIDDEN) win.show(); });
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.on('close', e => {
      if (quietClose) return;
      const n = runs.busyCount();
      if (!n) return;
      const q = n === 1 ? 'La IA está editando un video. Si cierras, se detiene (después puedes tocar Reintentar).' : `La IA está editando ${n} videos. Si cierras, se detienen (después puedes tocar Reintentar).`;
      const r = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Cerrar igual', 'Seguir editando'], defaultId: 1, cancelId: 1, message: q, title: 'Zahid Studio' });
      if (r !== 0) e.preventDefault();
    });
    win.on('closed', () => { win = null; });
    const saveBounds = () => { try { if (!win) return; const b = win.getNormalBounds(); U.writeText(boundsFile, JSON.stringify({ ...b, max: win.isMaximized() })); } catch {} };
    win.on('resize', saveBounds); win.on('move', saveBounds);
  }

  // Abrir un video con la app (arrastrarlo al icono del Dock o "Abrir con")
  app.on('open-file', (e, f) => { e.preventDefault(); if (rendererReady && win) beginEdit(f, ''); else pendingOpen.push(f); });
  app.on('second-instance', (_e, argv) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    const f = argv.slice(1).find(a => U.isVideoPath(a));
    if (f) beginEdit(f, '');
  });
  for (const a of process.argv.slice(1)) if (U.isVideoPath(a)) pendingOpen.push(a);

  let ticker = null, updTicker = null;
  app.whenReady().then(() => {
    createWindow();
    ticker = setInterval(() => { try { runs.tick(); } catch (e) { log('tick: ' + e.message); } push(false); }, TICK_MS);
    if (setupView) recheck(false); else recheck(true);
    if (ctx.justUpdated) {
      upd.setPill('¡Zahid Studio actualizado!', 'Ya tienes la versión ' + VERSION, 'ok');
      setTimeout(() => { if (upd.phase === 'idle' && upd.pill && upd.pill.kind === 'ok') upd.hidePill(); }, 12000);
    }
    upd.last = Date.now();
    if (!process.env.ZS_NO_UPDATE) upd.check().catch(e => upd.fail(e.message));
    updTicker = setInterval(() => {
      const idle = !uiBusy && !loginTimer && Date.now() - lastInput >= 4000;
      if (process.env.ZS_NO_UPDATE) return;
      try { upd.step(runs.anyBusy(), idle); } catch (e) { upd.fail(e.message); }
    }, 1000);
    if (process.env.ZS_AUTOTEST) {
      try { require(process.env.ZS_AUTOTEST)({ app, win: () => win, runs, setup, upd, actions, buildScreen, dataDir, videosDir }); } catch (e) { log('autotest: ' + e.message); }
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    clearInterval(ticker); clearInterval(updTicker); stopLogin();
    try { runs.shutdown(); } catch {}
  });
}

module.exports = { start, VERSION };
