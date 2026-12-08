'use strict';
// Pedidos a la IA: los mismos textos que usa la version de Windows (app.ps1).

const EDIT = `Use /hyperframes. In this folder there is a file called "original.*" (a video or an audio). Edit it into a finished, scroll-stopping short video, fully on autopilot: the user is not technical and will NOT answer questions, so decide everything yourself with good defaults.
- Keep the original aspect ratio; talking heads or vertical sources go out vertical 9:16.
- If the source is HDR (HLG or PQ, for example an iPhone .MOV), convert it to SDR bt709 first so the colors do not look washed out.
- Transcribe it. Captions in the SAME language that is spoken, 3-4 words at a time, never over the face.
- Strong hook in the first 2 seconds. Cut silences, mistakes and boring parts.
- A visual change every 3-4 seconds (zoom, punch-in, animated text, simple graphic), matching sound effects and soft background music.
- Audio only: build the visuals with animated text and graphics. Never invent facts, numbers or screenshots.
- Keep the editable HyperFrames project in this folder. Render to "final.mp4" here and check a few frames. Work fast: do not over-polish.`;

const CONTINUE = `The previous run stopped before it finished. Continue the same job from where it stopped: look at what is already in this folder, finish the edit and render "final.mp4" here. Do not start over unless the project is broken.`;

const CHAT = `The user, who is not technical, wrote this about the video in this folder (a HyperFrames project; final.mp4 was rendered from original.*): "{{PEDIDO}}"
Use /hyperframes if you need to edit. If they ask for a change, apply ONLY that change, keep everything else the same, re-render final.mp4 and check a few frames. If it is only a question, just answer it and do not re-render.
Your final message is shown to the user in a chat: reply in the user's language, warm and very simple, 1-3 short sentences, no technical words, no file paths.`;

const NOTE = `The user also wrote this request for the edit. Follow it; it wins over the defaults above (but never ask questions): "{{NOTA}}"`;

const FEED = `- Progress for the user: before each step, print ONE short line that starts with "» " and says in very simple Spanish (max 6 words) what you are doing now, for example "» Escuchando tu video". These progress lines must never say that it is finished or ready.
- Never ask the user anything: decide yourself.
- Do not start preview servers or anything that keeps running. If you start a background job, wait for it to finish before you end.`;

function oneLine(s) { return String(s).replace(/"/g, "'").replace(/\r/g, ' ').replace(/\n/g, ' '); }

function editPrompt(base, note) {
  if (!note) return base;
  return base.trimEnd() + '\n' + NOTE.replace('{{NOTA}}', () => oneLine(note));
}
function chatPrompt(ask) { return CHAT.replace('{{PEDIDO}}', () => String(ask).replace(/"/g, "'")); }

module.exports = { EDIT, CONTINUE, CHAT, NOTE, FEED, editPrompt, chatPrompt };
