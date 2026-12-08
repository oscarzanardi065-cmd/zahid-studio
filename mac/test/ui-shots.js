'use strict';
// Recorre las pantallas con el claude falso y guarda capturas en ZS_SHOTS (prueba visual).
// Se carga con ZS_AUTOTEST=<este archivo> (ver test/probar-ventana.ps1).
const fs = require('fs');
const path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = async function ({ app, win, runs, actions, buildScreen, videosDir }) {
  const out = process.env.ZS_SHOTS;
  fs.mkdirSync(out, { recursive: true });
  const report = [];
  const shot = async name => {
    await sleep(700);
    const img = await win().webContents.capturePage();
    fs.writeFileSync(path.join(out, name + '.png'), img.toPNG());
    const s = buildScreen();
    report.push({ name, view: s.view, pct: s.busy && s.busy.pct, step: s.busy && s.busy.step, err: s.err && s.err.kind, bubbles: s.chat && s.chat.bubbles.map(b => b.text), list: s.list.items.map(i => `${i.name}: ${i.status}`) });
  };
  const until = async (pred, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(200); } return false; };
  const js = code => win().webContents.executeJavaScript(code);
  try {
    if (process.env.ZS_SHOT_SETUP) { await until(() => buildScreen().setup && !buildScreen().setup.checking, 30000); await shot('6-instalacion'); return; }
    await until(() => win() && !win().webContents.isLoading());
    await shot('1-inicio');
    await js(`document.getElementById('tPedido').value = 'subtítulos amarillos'`);
    actions.drop({ file: process.env.FAKE_VIDEO, note: 'subtítulos amarillos' });
    await until(() => runs.cur.pct > 35 && runs.cur.feed.length >= 2);
    await shot('2-editando');
    await until(() => runs.view === 'chat');
    await shot('3-listo-chat');
    await js(`document.getElementById('tCamb').value = 'Subtítulos más grandes'; document.getElementById('bAplicar').click()`);
    await until(() => runs.cur.busy && runs.cur.pct > 20);
    await shot('4-cambiando');
    await until(() => !runs.cur.busy);
    await shot('4b-cambio-hecho');
    const noFin = fs.readdirSync(videosDir).map(d => path.join(videosDir, d)).find(d => !fs.existsSync(path.join(d, 'final.mp4')));
    if (noFin) { actions.open({ dir: noFin }); await shot('5-error'); }
    await js(`document.querySelector('.proj').dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, clientX: 120, clientY: 330}))`);
    await shot('7-menu');
    await js(`document.querySelectorAll('.mi')[1].click()`);
    await shot('8-renombrar');
  } catch (e) { report.push({ error: e.stack }); }
  finally {
    fs.writeFileSync(path.join(out, 'reporte.json'), JSON.stringify(report, null, 2));
    app.exit(0);
  }
};
