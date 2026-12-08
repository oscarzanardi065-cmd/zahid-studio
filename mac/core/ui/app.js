'use strict';
// Interfaz: dibuja lo que manda main.js (screen) y le pasa los clics. Nada de logica de la IA aca.
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const act = (name, arg) => window.zs.act(name, arg);
let S = null;          // ultima pantalla recibida
let modalOpen = false;
const ERR_ICONS = { warn: 'warn', user: 'user', clock: 'clock', wifi: 'wifi', file: 'file', download: 'download' };

for (const el of document.querySelectorAll('[data-i]')) el.outerHTML = window.icon(el.dataset.i, el.className).replace('<svg ', el.id ? `<svg id="${el.id}" ` : '<svg ');
if (navigator.userAgent.includes('Macintosh')) document.body.classList.add('mac');

// ------------------------------------------------------------ avisos propios (Si/No o escribir)
function ask({ title, msg, ok, danger, value, text }) {
  return new Promise(resolve => {
    modalOpen = true; activity();
    $('mT').textContent = title;
    $('mM').textContent = msg || ''; $('mM').classList.toggle('hidden', !msg);
    $('mIn').classList.toggle('hidden', !text);
    $('mOk').textContent = ok || 'OK';
    $('mOk').classList.toggle('danger', !!danger);
    $('mNo').classList.toggle('hidden', ok === null);
    $('modal').classList.remove('hidden');
    if (text) { $('mIn').value = value || ''; setTimeout(() => { $('mIn').focus(); $('mIn').select(); }, 30); } else setTimeout(() => $('mOk').focus(), 30);
    const done = v => {
      $('modal').classList.add('hidden'); modalOpen = false; activity();
      $('mOk').onclick = $('mNo').onclick = $('mIn').onkeydown = null; document.onkeydown = null;
      resolve(v);
    };
    $('mOk').onclick = () => done(text ? $('mIn').value.trim() : true);
    $('mNo').onclick = () => done(null);
    document.onkeydown = e => { if (e.key === 'Escape') done(null); if (e.key === 'Enter') { e.preventDefault(); $('mOk').click(); } };
  });
}
function notice(title, msg) { return ask({ title, msg, ok: 'Entendido' }); }

// ------------------------------------------------------------ menu contextual
function showMenu(x, y, items) {
  const m = $('menu');
  m.innerHTML = items.map((it, i) => it === '-' ? '<div class="msep"></div>' :
    `<button class="mi ${it.red ? 'red' : ''}" data-k="${i}">${it.check !== undefined ? `<span class="chk">${it.check ? '✓' : ''}</span>` : window.icon(it.icon || 'open')}<span>${esc(it.text)}</span></button>`).join('');
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  m.onclick = e => { const b = e.target.closest('.mi'); if (!b) return; hideMenu(); items[+b.dataset.k].run(); };
}
function hideMenu() { $('menu').classList.add('hidden'); }
addEventListener('mousedown', e => { if (!e.target.closest('#menu')) hideMenu(); });
addEventListener('blur', hideMenu);

// ------------------------------------------------------------ actividad (para no actualizar en medio de algo)
let actT = 0;
function activity() {
  const busy = modalOpen || !!$('tPedido').value.trim() || !!$('tCamb').value.trim();
  const now = Date.now();
  if (now - actT < 800 && !busy === !activity.lastBusy) return;
  actT = now; activity.lastBusy = busy;
  act('activity', { busy });
}
addEventListener('keydown', activity); addEventListener('mousedown', activity);

// ------------------------------------------------------------ dibujar
function setView(v) { for (const id of ['vStart', 'vBusy', 'vDone', 'vErr', 'vSetup']) $(id).classList.toggle('hidden', id !== v); }

function render(s) {
  const prev = S; S = s;
  const v = { start: 'vStart', busy: 'vBusy', chat: 'vDone', err: 'vErr', setup: 'vSetup' }[s.view] || 'vStart';
  setView(v);
  renderList(s);
  renderUpd(s.upd);
  if (s.view === 'start') renderStart(s.start);
  else if (s.view === 'busy') renderBusy(s.busy);
  else if (s.view === 'chat') renderChat(s.chat, prev);
  else if (s.view === 'err') renderErr(s.err, prev);
  else if (s.view === 'setup') renderSetup(s.setup);
}

function renderStart(st) {
  $('tStartMsg').textContent = st.msg || '';
  $('tStartMsg').classList.toggle('hidden', !st.msg);
  $('bUltimo').classList.toggle('hidden', !st.last);
  if (st.last) { $('tUltimo').textContent = st.last.name; $('bUltimo').dataset.dir = st.last.dir; }
}

let stagesKey = '';
function renderBusy(b) {
  $('tTitle').textContent = b.title;
  $('rPct').textContent = b.pct;
  $('tStep').textContent = b.step;
  $('tTime').textContent = b.time;
  const k = JSON.stringify(b.stages);
  if (k !== stagesKey) {
    stagesKey = k;
    $('stages').innerHTML = b.stages.map(g => `<div class="stg ${g.state}"><span class="sdot">${g.state === 'done' ? window.icon('check') : ''}</span><span>${esc(g.n)}</span></div>`).join('');
  }
  $('liveBox').classList.toggle('hidden', !b.feed.length);
  $('live').innerHTML = b.feed.map((t, i) => {
    const newest = i === b.feed.length - 1;
    return `<div class="${newest ? 'new' : ''}" style="opacity:${newest ? 1 : 0.45 + 0.15 * i}">${newest ? '▸' : '✓'}&nbsp; ${esc(t)}</div>`;
  }).join('');
  moveTruck(b.pct);
}
function moveTruck(p) {
  const road = $('road'), w = road.clientWidth;
  if (w <= 0) return;
  const tw = $('miniTruck').clientWidth || 132;
  const x = (w - tw) * p / 100;
  $('miniTruck').style.transform = `translateX(${x}px)`;
  $('trail').style.width = Math.max(0, p >= 100 ? w - 2 : Math.min(w - 2, x + 24)) + 'px';
}
addEventListener('resize', () => { if (S && S.view === 'busy') moveTruck(S.busy.pct); });

const CHIPS = ['Subtítulos más grandes', 'Quita la música', 'Hazlo más corto', 'Más zooms y efectos'];
$('chips').innerHTML = CHIPS.map(c => `<button class="chip">${esc(c)}</button>`).join('');
$('chips').onclick = e => { const b = e.target.closest('.chip'); if (b) sendChange(b.textContent); };

let chatKey = '';
function renderChat(c, prev) {
  $('tDone').textContent = c.title;
  $('tDoneSub').textContent = c.sub;
  $('pCamb').classList.toggle('off', !c.enabled);
  $('chips').classList.toggle('hidden', !c.enabled);
  $('bNuevo').disabled = false;
  $('bVer').disabled = !c.hasFinal;
  const k = JSON.stringify(c.bubbles);
  if (k === chatKey) return;
  const sc = $('scroll');
  const atEnd = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 40;
  chatKey = k;
  $('chat').innerHTML = c.bubbles.map(b => {
    if (b.who === 'yo') return `<div class="yo-row"><div class="bub yo">${esc(b.text)}</div></div>`;
    const work = b.work ? `<div class="wtrack"><div class="wfill" style="width:${Math.max(8, 250 * b.pct / 100)}px"></div></div><div class="wsub">${esc(b.sub)}</div>` : '';
    return `<div class="row"><div class="av">Z</div><div class="bub ia ${b.work ? 'work' : ''}"><div>${esc(b.text)}</div>${work}</div></div>`;
  }).join('');
  if (atEnd || !prev || prev.view !== 'chat') sc.scrollTop = sc.scrollHeight;
  if (c.enabled && (!prev || prev.view !== 'chat' || !prev.chat.enabled)) setTimeout(() => $('tCamb').focus(), 50);
}

let loginMsg = '';
function renderErr(e, prev) {
  $('tErrIcon').outerHTML = window.icon(ERR_ICONS[e.icon] || 'warn').replace('<svg ', '<svg id="tErrIcon" ');
  $('tErrT').textContent = e.title;
  if (!prev || prev.view !== 'err' || prev.err.kind !== e.kind) loginMsg = '';
  $('tErr').textContent = loginMsg || e.msg;
  $('bRetry').classList.toggle('hidden', !e.retry);
  $('bLogin').classList.toggle('hidden', !e.login);
  $('bSetup').classList.toggle('hidden', !e.setup);
}

function renderSetup(s) {
  $('sSteps').innerHTML = s.steps.map(t => `<div class="sstep ${s.checking && t.state === 'todo' ? '' : t.state}"><span class="sdot">${t.state === 'ok' ? window.icon('check') : ''}</span><span>${esc(t.name)}</span></div>`).join('');
  $('sStatus').textContent = s.status ? `${s.status}${s.pct ? '  ·  ' + s.pct + '%' : ''}` : '';
  $('sStatus').classList.toggle('hidden', !s.status);
  $('sErr').textContent = s.error;
  $('sErr').classList.toggle('hidden', !s.error);
  const allTools = s.toolsOk;
  $('sTitle').textContent = s.checking ? 'Revisando tu Mac…' : (s.running ? 'Instalando…' : (allTools ? (s.needLogin ? 'Falta conectar tu cuenta' : '¡Todo listo!') : 'Preparando Zahid Studio'));
  $('sSub').textContent = allTools && s.needLogin ? 'La IA trabaja con tu cuenta de Claude (Pro o Max). Toca el botón, inicia sesión y vuelve aquí.' : 'La primera vez hay que instalar algunas cosas para que la IA pueda editar. Es automático: solo espera.';
  $('bInstall').classList.toggle('hidden', allTools || s.checking);
  $('bInstall').disabled = s.running;
  $('bInstall').querySelector('span').textContent = s.error ? 'Reintentar' : (s.running ? 'Instalando…' : 'Instalar lo que falta');
  $('bSLogin').classList.toggle('hidden', !(allTools && s.needLogin) || s.checking);
  $('bSLogin').disabled = s.loggingIn;
  $('sLoginMsg').classList.toggle('hidden', !s.loggingIn);
  $('sLoginMsg').textContent = s.loggingIn ? 'Se abrió una ventana de la Terminal para iniciar sesión. Cuando termines, esto sigue solo.' : '';
  $('bLog').classList.toggle('hidden', !s.error);
}

function renderUpd(u) {
  $('bUpd').classList.toggle('hidden', !u);
  if (!u) return;
  $('tUpdT').textContent = u.title; $('tUpd').textContent = u.sub;
  $('bUpd').className = 'upd ' + (u.kind || '');
  const ic = { ok: 'check', wait: 'clock', err: 'warn' }[u.kind] || 'download';
  $('tUpdIco') && ($('tUpdIco').outerHTML = window.icon(ic).replace('<svg ', '<svg id="tUpdIco" '));
}

let listKey = '';
function renderList(s) {
  const L = s.list;
  $('tProjCount').textContent = L.count;
  $('tNoProj').textContent = L.empty;
  $('tNoProj').classList.toggle('hidden', L.items.length > 0);
  $('tSort').textContent = s.sort.label;
  const k = JSON.stringify(L.items);
  if (k === listKey) return;
  listKey = k;
  $('projList').innerHTML = L.items.map(it => {
    const th = it.thumb ? `style="background-image:url('${it.thumb.replace(/'/g, '%27')}')"` : '';
    const cls = it.live ? 'live' : (it.bad ? 'bad' : (it.strong ? 'strong' : ''));
    return `<div class="proj ${it.sel ? 'sel' : ''}" data-dir="${esc(it.dir)}" title="${esc(it.name)}">
      <div class="thumb" ${th}>${it.thumb ? '' : window.icon('video')}</div>
      <div class="ptxt"><div class="pname">${esc(it.name)}</div><div class="psub ${cls}"><span class="dot ${it.dot}"></span><span>${esc(it.status)}</span></div></div></div>`;
  }).join('');
}

// ------------------------------------------------------------ lista de videos
$('projList').addEventListener('click', e => { const p = e.target.closest('.proj'); if (p) act('open', { dir: p.dataset.dir }); });
$('projList').addEventListener('contextmenu', e => {
  const p = e.target.closest('.proj');
  if (!p) return;
  e.preventDefault();
  const dir = p.dataset.dir, name = p.title;
  showMenu(e.clientX, e.clientY, [
    { text: 'Abrir', icon: 'open', run: () => act('open', { dir }) },
    { text: 'Cambiar nombre', icon: 'rename', run: () => renameProj(dir, name) },
    { text: 'Mostrar en Finder', icon: 'folder', run: () => act('folder', { dir }) },
    '-',
    { text: 'Eliminar', icon: 'trash', red: true, run: () => removeProj(dir, name) }]);
});
async function renameProj(dir, old) {
  const nn = await ask({ title: 'Cambiar nombre', ok: 'Guardar', text: true, value: old });
  if (nn && nn !== old) act('rename', { dir, name: nn });
}
async function removeProj(dir, name) {
  const it = S && S.list.items.find(i => i.dir === dir);
  let msg = 'Se va a la Papelera, así que puedes recuperarlo desde ahí.';
  if (it && it.live && it.status.startsWith('Editando') || (it && it.live && it.status.startsWith('Cambiando'))) msg = 'La IA está trabajando en este video: se va a detener. ' + msg;
  if (await ask({ title: `¿Eliminar «${name}»?`, msg, ok: 'Eliminar', danger: true })) act('remove', { dir });
}
$('bSort').onclick = e => {
  const r = $('bSort').getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, Object.entries(S.sort.all).map(([k, label]) => ({ text: label, check: k === S.sort.key, run: () => act('sort', { key: k }) })));
  e.stopPropagation();
};
$('tBuscar').addEventListener('input', () => { $('bBuscarX').classList.toggle('hidden', !$('tBuscar').value); act('search', { q: $('tBuscar').value }); });
$('tBuscar').addEventListener('keydown', e => { if (e.key === 'Escape') { $('tBuscar').value = ''; $('bBuscarX').classList.add('hidden'); act('search', { q: '' }); } });
$('bBuscarX').onclick = () => { $('tBuscar').value = ''; $('bBuscarX').classList.add('hidden'); act('search', { q: '' }); $('tBuscar').focus(); };

// ------------------------------------------------------------ botones
const note = () => $('tPedido').value.trim();
async function pick() { if (await act('pick', { note: note() })) { $('tPedido').value = ''; autoGrow($('tPedido')); } }
$('bElegir').onclick = pick;
$('bSideNew').onclick = () => act('newVideo');
$('bNuevo').onclick = () => act('newVideo');
$('bUltimo').onclick = () => act('last');
$('bVer').onclick = () => act('watch');
$('bCarpeta').onclick = () => act('folder', {});
$('bRetry').onclick = () => act('retry');
$('bLogin').onclick = async () => { $('bLogin').disabled = true; await act('login'); setTimeout(() => { $('bLogin').disabled = false; }, 4000); };
$('bSetup').onclick = () => act('setupRecheck');
$('bVolver').onclick = () => act('back');
$('bIG').onclick = () => act('ig');
$('bInstall').onclick = () => act('setupInstall');
$('bSLogin').onclick = () => act('setupLogin');
$('bLog').onclick = () => act('openLog');
$('bUpd').onclick = async () => {
  const r = await act('updClick');
  if (r && r.ask && await ask({ title: r.title, msg: r.msg, ok: 'Actualizar' })) act('updConfirm');
};

function autoGrow(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
for (const t of [$('tPedido'), $('tCamb')]) t.addEventListener('input', () => { autoGrow(t); activity(); });
$('tPedido').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pick(); } });
function sendChange(text) {
  if (!text.trim()) return;
  act('send', { text }).then(ok => { if (ok) { $('tCamb').value = ''; autoGrow($('tCamb')); activity(); } });
}
$('bAplicar').onclick = () => sendChange($('tCamb').value);
$('tCamb').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendChange($('tCamb').value); } });

// ------------------------------------------------------------ arrastrar un video
function dropOk() { return S && (S.view === 'start' || S.view === 'err'); }
let dragDepth = 0;
addEventListener('dragenter', e => { e.preventDefault(); if (dropOk()) { dragDepth++; $('drop').classList.add('hot'); } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('hot'); } });
addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = dropOk() ? 'copy' : 'none'; });
addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; $('drop').classList.remove('hot');
  if (!dropOk()) return;
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  const p = window.zs.pathForFile(f);
  if (p) act('drop', { file: p, note: note() }).then(ok => { if (ok) { $('tPedido').value = ''; autoGrow($('tPedido')); } });
});

// ------------------------------------------------------------ mensajes de main
window.zs.on('screen', render);
window.zs.on('notice', n => notice(n.title, n.msg));
window.zs.on('login-wait', w => { loginMsg = w.msg; if (S && S.view === 'err') $('tErr').textContent = w.msg; if (w.again) $('bLogin').disabled = false; });
act('ready');
