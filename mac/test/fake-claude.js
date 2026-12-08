#!/usr/bin/env node
'use strict';
// Claude FALSO para probar Zahid Studio sin gastar nada y sin la IA de verdad.
// Imita "claude -p --output-format stream-json": lee el pedido por stdin y escribe eventos JSON.
// El comportamiento sale de .fake.json en la carpeta del proyecto, o de ZS_FAKE_MODE:
//   ok | nofinal | broken | limit | login | nosession | hang | crash | net
// Video que "renderiza": FAKE_VIDEO (se copia como final.mp4).
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (args[0] === 'auth' && args[1] === 'status') { process.stdout.write(JSON.stringify({ loggedIn: process.env.FAKE_LOGGED_OUT !== '1', authMethod: 'claude.ai' }) + '\n'); process.exit(0); }
if (args[0] === 'auth') process.exit(0);

const cwd = process.cwd();
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(cwd, '.fake.json'), 'utf8')); } catch {}
const mode = cfg.mode || process.env.ZS_FAKE_MODE || 'ok';
const chatMode = cfg.chat || 'ok';
const delay = Number(cfg.delay != null ? cfg.delay : (process.env.FAKE_DELAY || 120));
const video = process.env.FAKE_VIDEO;

fs.appendFileSync(path.join(cwd, '.fake-args.txt'), JSON.stringify(args) + '\n');
const stdin = (() => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } })();
fs.writeFileSync(path.join(cwd, '.fake-stdin.txt'), stdin);
const isChat = stdin.includes('The user, who is not technical');
const resumed = args.includes('--resume') || args.includes('--continue');
const sid = cfg.session || 'sess-' + path.basename(cwd).slice(-6);

const out = o => process.stdout.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let n = 0;
const say = t => out({ type: 'assistant', message: { content: [{ type: 'text', text: '» ' + t }] }, session_id: sid });
async function tool(name, input) {
  const id = 'tu_' + (++n);
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, session_id: sid });
  await sleep(delay);
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
}
function render(broken) {
  const fin = path.join(cwd, 'final.mp4');
  if (broken) fs.writeFileSync(fin, Buffer.alloc(5000, 7));
  else if (video) { fs.copyFileSync(video, fin); const t = new Date(); fs.utimesSync(fin, t, t); }
  else fs.writeFileSync(fin, Buffer.alloc(5000, 1));
}

(async () => {
  if (mode === 'crash') process.exit(3);
  if (mode === 'nosession' && resumed) { console.error('No conversation found with session ID: ' + sid); process.exit(1); }
  out({ type: 'system', subtype: 'init', session_id: sid, cwd });
  await sleep(delay);
  if (mode === 'login') { out('Invalid API key · Please run /login'); out({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login', session_id: sid }); process.exit(1); }
  if (mode === 'limit') {
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600 } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached', session_id: sid });
    process.exit(1);
  }
  if (mode === 'net') { console.error('API Error: Connection error (ECONNRESET)'); process.exit(1); }
  if (isChat) {
    say('Entendiendo tu pedido');
    await tool('Edit', { file_path: path.join(cwd, 'compositions', 'index.html') });
    if (chatMode === 'question') { out({ type: 'result', subtype: 'success', is_error: false, result: 'Tu video dura 30 segundos.', session_id: sid }); return; }
    say('Creando el video nuevo');
    await tool('Bash', { command: 'npx hyperframes render --output final.mp4' });
    if (chatMode === 'broken') render(true); else if (chatMode !== 'none') render(false);
    await sleep(delay);
    out({ type: 'result', subtype: 'success', is_error: false, result: '» Revisando\n**¡Listo!** Puse los subtítulos más grandes.', session_id: sid });
    return;
  }
  say('Escuchando tu video');
  await tool('Bash', { command: 'npx hyperframes transcribe original.mp4 --engine parakeet' });
  say('Armando la edición con subtítulos');
  await tool('Write', { file_path: path.join(cwd, 'compositions', 'index.html') });
  if (mode === 'hang') { say('Pensando'); await sleep(10 * 60 * 1000); return; }
  say('Creando el video final');
  await tool('Bash', { command: 'npx hyperframes render --output final.mp4' });
  if (mode === 'ok' || mode === 'nosession') render(false);
  if (mode === 'broken') render(true);
  if (mode === 'noresult') { render(false); await sleep(10 * 60 * 1000); return; }   // renderizo pero nunca dice "result"
  await sleep(delay);
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: sid });
})();
