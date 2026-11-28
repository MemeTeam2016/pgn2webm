import { Chess } from './vendor/chess.js';
import { Muxer, ArrayBufferTarget } from './vendor/webm-muxer.mjs';

const $ = (id) => document.getElementById(id);
const FPS = 30;
const ANIM_SECONDS = 0.22;
const MAX_HOLD_CHUNK = 0.5; // during still holds, repeat the frame at least this often (s)

const THEMES = {
  brown: ['#f0d9b5', '#b58863'],
  green: ['#eeeed2', '#769656'],
  blue: ['#dee3e6', '#8ca2ad'],
  gray: ['#dcdcdc', '#a3a3a3'],
};
const HIGHLIGHT = 'rgba(155, 199, 0, 0.41)';
const BAR_BG = '#262421';
const BAR_FG = '#ebebeb';
const BAR_DIM = '#96938e';
const FONT = 'system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const RESULT_TEXT = { '1-0': '1-0  White wins', '0-1': '0-1  Black wins', '1/2-1/2': '½-½  Draw' };

const EXAMPLE = `[Event "Paris"]
[Site "Paris FRA"]
[Date "1858.??.??"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7
14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0
`;

// ---------- pieces ----------
const pieceImages = {};
const piecesReady = Promise.all(
  ['w', 'b'].flatMap((c) => ['P', 'N', 'B', 'R', 'Q', 'K'].map((k) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => { pieceImages[c + k] = img; res(); };
    img.onerror = () => rej(new Error(`Could not load piece ${c}${k}`));
    img.src = `pieces/${c}${k}.svg`;
  }))),
);

// ---------- PGN ----------
function splitGames(text) {
  text = text.replace(/\r\n?/g, '\n').replace(/^﻿/, '').trim();
  if (!text) return [];
  // a new game starts at a header block that follows move text
  const parts = text.split(/\n\s*\n(?=\s*\[Event\s)/);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseGame(pgn, index) {
  const chess = new Chess();
  try {
    chess.loadPgn(pgn);
  } catch (e) {
    throw new Error(`Game ${index + 1}: ${e.message}`);
  }
  const headers = chess.getHeaders();
  const moves = chess.history({ verbose: true });
  const start = new Chess(moves.length ? moves[0].before : chess.fen());
  return { headers, moves, startFen: start.fen() };
}

function playerLabel(headers, color) {
  let name = headers[color];
  if (!name || name === '?') name = color;
  const elo = headers[color + 'Elo'];
  return elo && elo !== '?' && elo !== '-' ? `${name} (${elo})` : name;
}

// ---------- renderer ----------
class Renderer {
  constructor(canvas, size, { flip, theme, white, black }) {
    this.sq = Math.floor(size / 8);
    this.boardPx = this.sq * 8;
    this.barH = Math.floor(Math.max(36, Math.round(this.boardPx * 0.07)) / 2) * 2;
    this.width = this.boardPx;
    this.height = this.boardPx + 2 * this.barH;
    canvas.width = this.width;
    canvas.height = this.height;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.flip = flip;
    [this.light, this.dark] = THEMES[theme] || THEMES.brown;
    this.white = white;
    this.black = black;
  }

  // square name like "e4" -> top-left pixel of that square on the board
  xy(square) {
    const f = square.charCodeAt(0) - 97;
    const r = +square[1] - 1;
    return this.flip ? [(7 - f) * this.sq, r * this.sq] : [f * this.sq, (7 - r) * this.sq];
  }

  drawBoard(oy, board, lastMove, moving, t, inCheckSquare) {
    const { ctx, sq } = this;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const name = 'abcdefgh'[f] + (r + 1);
        const [x, y] = this.xy(name);
        const isLight = (f + r) % 2 === 1;
        ctx.fillStyle = isLight ? this.light : this.dark;
        ctx.fillRect(x, oy + y, sq, sq);
        if (lastMove && (name === lastMove.from || name === lastMove.to)) {
          ctx.fillStyle = HIGHLIGHT;
          ctx.fillRect(x, oy + y, sq, sq);
        }
      }
    }
    // coordinates
    const pad = Math.max(2, Math.round(sq / 20));
    ctx.font = `bold ${Math.max(10, Math.round(sq * 0.17))}px ${FONT}`;
    for (let i = 0; i < 8; i++) {
      const file = this.flip ? 7 - i : i;
      const fsq = 'abcdefgh'[file] + (this.flip ? 8 : 1);
      let [x, y] = this.xy(fsq);
      ctx.fillStyle = (file + (this.flip ? 7 : 0)) % 2 === 1 ? this.dark : this.light;
      ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
      ctx.fillText('abcdefgh'[file], x + sq - pad, oy + y + sq - pad + 1);
      const rank = this.flip ? i : 7 - i;
      const rsq = (this.flip ? 'h' : 'a') + (rank + 1);
      [x, y] = this.xy(rsq);
      ctx.fillStyle = ((this.flip ? 7 : 0) + rank) % 2 === 1 ? this.dark : this.light;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(String(rank + 1), x + pad, oy + y + pad);
    }
    // check glow
    if (inCheckSquare) {
      const [x, y] = this.xy(inCheckSquare);
      const cx = x + sq / 2, cy = oy + y + sq / 2;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, sq * 0.5);
      g.addColorStop(0, 'rgba(255, 0, 0, 1)');
      g.addColorStop(0.25, 'rgba(231, 0, 0, 1)');
      g.addColorStop(0.89, 'rgba(169, 0, 0, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x, oy + y, sq, sq);
    }
    // pieces
    const hidden = moving && t < 1 ? moving.to : null;
    for (const row of board) {
      for (const p of row) {
        if (!p || p.square === hidden) continue;
        const [x, y] = this.xy(p.square);
        ctx.drawImage(pieceImages[p.color + p.type.toUpperCase()], x, oy + y, sq, sq);
      }
    }
    if (moving && t < 1) {
      const [x0, y0] = this.xy(moving.from);
      const [x1, y1] = this.xy(moving.to);
      const e = 1 - (1 - t) ** 3; // ease-out cubic
      ctx.drawImage(pieceImages[moving.key], x0 + (x1 - x0) * e, oy + y0 + (y1 - y0) * e, sq, sq);
    }
  }

  drawBar(oy, name, active, rightText) {
    const { ctx, width, barH } = this;
    ctx.fillStyle = BAR_BG;
    ctx.fillRect(0, oy, width, barH);
    const cy = oy + barH / 2;
    const pad = Math.round(barH * 0.35);
    const r = Math.round(barH * 0.13);
    ctx.beginPath();
    ctx.arc(pad + r, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = active ? '#78c85a' : '#504e4a';
    ctx.fill();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `600 ${Math.round(barH * 0.42)}px ${FONT}`;
    ctx.fillStyle = active ? BAR_FG : BAR_DIM;
    const maxName = width - 2 * pad - 2 * r - pad * 0.7 - (rightText ? ctx.measureText(rightText).width + pad * 2 : 0);
    ctx.fillText(fit(ctx, name, maxName), pad + 2 * r + pad * 0.7, cy + 1);
    if (rightText) {
      ctx.textAlign = 'right';
      ctx.font = `${Math.round(barH * 0.36)}px ${FONT}`;
      ctx.fillStyle = BAR_FG;
      ctx.fillText(rightText, width - pad, cy + 1);
    }
  }

  // state: { chess, lastMove, moving, t, label, result }
  draw({ chess, lastMove = null, moving = null, t = 1, label = '', result = '' }) {
    const turn = chess.turn();
    const over = !!result;
    const topIsWhite = this.flip;
    let checkSq = null;
    if (chess.inCheck()) {
      for (const row of chess.board()) for (const p of row) {
        if (p && p.type === 'k' && p.color === turn) checkSq = p.square;
      }
    }
    this.drawBar(0, topIsWhite ? this.white : this.black, !over && (turn === 'w') === topIsWhite, result);
    this.drawBoard(this.barH, chess.board(), lastMove, moving, t, checkSq);
    this.drawBar(this.barH + this.boardPx, topIsWhite ? this.black : this.white,
      !over && (turn === 'w') !== topIsWhite, label);
  }
}

function fit(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  while (text.length > 1 && ctx.measureText(text + '…').width > maxW) text = text.slice(0, -1);
  return text + '…';
}

// Builds the list of frames: each has a state to draw and a duration in seconds.
function* timeline(game, opts) {
  const chess = new Chess(game.startFen);
  const animFrames = opts.animate ? Math.round(ANIM_SECONDS * FPS) : 0;
  const hold = Math.max(opts.delay, 1 / FPS);
  yield { state: { chess, label: 'Start' }, duration: hold };
  for (let i = 0; i < game.moves.length; i++) {
    const m = game.moves[i];
    const before = new Chess(m.before);
    const num = before.turn() === 'w' ? `${before.moveNumber()}.` : `${before.moveNumber()}...`;
    const label = `${num} ${m.san}`;
    chess.move({ from: m.from, to: m.to, promotion: m.promotion });
    const last = i === game.moves.length - 1;
    const moving = { key: m.color + m.piece.toUpperCase(), from: m.from, to: m.to };
    const lastMove = { from: m.from, to: m.to };
    const animTime = Math.min(animFrames / FPS, hold * 0.6);
    const n = Math.round(animTime * FPS);
    for (let f = 0; f < n; f++) {
      yield { state: { chess, lastMove, moving, t: (f + 1) / (n + 1), label }, duration: 1 / FPS };
    }
    const result = last ? (RESULT_TEXT[game.headers.Result] || '') : '';
    yield { state: { chess, lastMove, label, result }, duration: hold - n / FPS + (last ? opts.endHold : 0) };
  }
  if (!game.moves.length) yield { state: { chess }, duration: opts.endHold };
}

function totalDuration(game, opts) {
  return opts.delay * (game.moves.length + 1) + opts.endHold;
}

// ---------- encoding ----------
async function pickEncoderConfig(width, height) {
  if (!('VideoEncoder' in window)) return null;
  const base = { width, height, framerate: FPS, latencyMode: 'quality' };
  // Constant-quality mode keeps every frame sharp. Bitrate-targeted modes starve the frames
  // where pieces move and leave blocky, blurry squares, so they are only a fallback, set generously.
  const bitrate = Math.round(width * height * 1.7); // ~1 Mbps at 720 px
  const vp9 = 'vp09.00.40.08';
  const candidates = [
    { codec: vp9, mux: 'V_VP9', bitrateMode: 'quantizer', hardwareAcceleration: 'prefer-software' },
    { codec: vp9, mux: 'V_VP9', bitrateMode: 'quantizer' },
    { codec: vp9, mux: 'V_VP9', bitrate, bitrateMode: 'variable', hardwareAcceleration: 'prefer-software' },
    { codec: vp9, mux: 'V_VP9', bitrate },
    { codec: 'vp8', mux: 'V_VP8', bitrate: Math.round(bitrate * 1.5) },
  ];
  for (const c of candidates) {
    const { mux, ...cfg } = c;
    try {
      const { supported } = await VideoEncoder.isConfigSupported({ ...base, ...cfg });
      if (supported) return { config: { ...base, ...cfg }, mux };
    } catch { /* try next */ }
  }
  return null;
}

async function encodeWebCodecs(renderer, game, opts, onProgress, signal) {
  const picked = await pickEncoderConfig(renderer.width, renderer.height);
  if (!picked) return null;
  const { config, mux } = picked;
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: mux, width: renderer.width, height: renderer.height, frameRate: FPS },
  });
  let error = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { error = e; },
  });
  encoder.configure(config);
  // VP9 quantizer runs 0 (best) to 63. 40 measured ~48 dB PSNR against the canvas: visually clean,
  // while lower values add size for differences you can't see.
  const frameOpts = config.bitrateMode === 'quantizer' ? { vp9: { quantizer: 40 } } : {};

  const total = totalDuration(game, opts);
  let time = 0;
  let lastKey = -Infinity;
  const emit = async (duration) => {
    const key = time - lastKey >= 10;
    if (key) lastKey = time;
    const frame = new VideoFrame(renderer.canvas, {
      timestamp: Math.round(time * 1e6), duration: Math.round(duration * 1e6),
    });
    encoder.encode(frame, { ...frameOpts, keyFrame: key });
    frame.close();
    time += duration;
    if (encoder.encodeQueueSize > 8) {
      await new Promise((r) => encoder.addEventListener('dequeue', r, { once: true }));
    }
    if (error) throw error;
  };

  for (const { state, duration } of timeline(game, opts)) {
    if (signal.aborted) { encoder.close(); throw new DOMException('Cancelled', 'AbortError'); }
    renderer.draw(state);
    // split long holds so every player shows the still frame for its full length
    let left = duration;
    while (left > 1e-6) {
      const d = left > MAX_HOLD_CHUNK + 1e-6 ? MAX_HOLD_CHUNK : left;
      await emit(d);
      left -= d;
    }
    onProgress(time / total);
  }
  // players ignore the last frame's duration, so close with a short repeat of the final frame
  await emit(1 / FPS);
  await encoder.flush();
  encoder.close();
  if (error) throw error;
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/webm' });
}

// Fallback for browsers without WebCodecs: record the canvas in real time.
async function encodeRealtime(renderer, game, opts, onProgress, signal) {
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error('This browser cannot record WebM video. Try Chrome, Edge or Firefox.');
  const stream = renderer.canvas.captureStream(FPS);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_500_000 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((r) => { rec.onstop = r; });
  const total = totalDuration(game, opts);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = performance.now();
  let time = 0;
  rec.start();
  for (const { state, duration } of timeline(game, opts)) {
    if (signal.aborted) { rec.stop(); throw new DOMException('Cancelled', 'AbortError'); }
    renderer.draw(state);
    time += duration;
    await sleep(Math.max(0, t0 + time * 1000 - performance.now()));
    onProgress(time / total);
  }
  rec.stop();
  await done;
  return new Blob(chunks, { type: 'video/webm' });
}

// ---------- UI ----------
const pgnEl = $('pgn');
const statusEl = $('status');
const barEl = $('bar');
const canvas = $('preview');
let controller = null;

function setStatus(text, isErr = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('err', isErr);
}

function options() {
  const num = (id, def, min, max) => {
    const v = parseFloat($(id).value);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
  };
  return {
    size: parseInt($('size').value, 10),
    delay: num('delay', 1, 0.2, 10),
    endHold: num('hold', 3, 0, 30),
    theme: $('theme').value,
    flip: $('flip').checked,
    animate: $('animate').checked,
  };
}

function safeName(s) {
  return s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 80) || 'game';
}

function updateCount() {
  const n = splitGames(pgnEl.value).length;
  $('count').textContent = n ? `${n} game${n > 1 ? 's' : ''}` : '';
}

async function showPreview() {
  await piecesReady;
  const opts = options();
  let game = null;
  try {
    const games = splitGames(pgnEl.value);
    if (games.length) game = parseGame(games[0], 0);
  } catch { /* keep the start position */ }
  const r = new Renderer(canvas, opts.size, {
    flip: opts.flip, theme: opts.theme,
    white: game ? playerLabel(game.headers, 'White') : 'White',
    black: game ? playerLabel(game.headers, 'Black') : 'Black',
  });
  r.draw({ chess: new Chess(game ? game.startFen : undefined), label: game ? 'Start' : '' });
}

async function render() {
  const texts = splitGames(pgnEl.value);
  if (!texts.length) { setStatus('Paste a PGN first.', true); return; }
  let games;
  try {
    games = texts.map(parseGame);
  } catch (e) {
    setStatus(e.message, true);
    return;
  }
  await piecesReady;
  const opts = options();
  controller = new AbortController();
  $('render').disabled = true;
  $('cancel').hidden = false;
  barEl.style.width = '0';
  const results = $('results');
  try {
    for (let i = 0; i < games.length; i++) {
      const g = games[i];
      const white = playerLabel(g.headers, 'White');
      const black = playerLabel(g.headers, 'Black');
      const r = new Renderer(canvas, opts.size, { flip: opts.flip, theme: opts.theme, white, black });
      const prefix = games.length > 1 ? `Game ${i + 1}/${games.length}: ` : '';
      const onProgress = (p) => {
        barEl.style.width = `${((i + Math.min(1, p)) / games.length) * 100}%`;
        setStatus(`${prefix}rendering… ${Math.round(Math.min(1, p) * 100)}%`);
      };
      const t0 = performance.now();
      let blob = await encodeWebCodecs(r, g, opts, onProgress, controller.signal);
      if (!blob) {
        setStatus(`${prefix}recording in real time (this browser lacks WebCodecs)…`);
        blob = await encodeRealtime(r, g, opts, onProgress, controller.signal);
      }
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      addResult(results, blob, `${white} vs ${black}`,
        `${safeName(g.headers.White || 'White')}_vs_${safeName(g.headers.Black || 'Black')}${games.length > 1 ? `_${i + 1}` : ''}.webm`,
        secs);
    }
    barEl.style.width = '100%';
    setStatus(`Done: ${games.length} video${games.length > 1 ? 's' : ''} below.`);
  } catch (e) {
    if (e.name === 'AbortError') setStatus('Cancelled.');
    else { console.error(e); setStatus(`Error: ${e.message || e}`, true); }
  } finally {
    $('render').disabled = false;
    $('cancel').hidden = true;
    controller = null;
  }
}

function addResult(container, blob, title, filename, secs) {
  const url = URL.createObjectURL(blob);
  const card = document.createElement('div');
  card.className = 'result';
  const video = document.createElement('video');
  video.src = url;
  video.controls = true;
  video.muted = true;
  video.playsInline = true;
  const meta = document.createElement('div');
  meta.className = 'meta';
  const info = document.createElement('div');
  info.style.minWidth = '0';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = title;
  name.title = title;
  const size = document.createElement('div');
  size.className = 'hint';
  size.textContent = `${(blob.size / 1024).toFixed(0)} KB · made in ${secs}s`;
  info.append(name, size);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.textContent = 'Download';
  meta.append(info, a);
  card.append(video, meta);
  container.prepend(card);
}

// file input + drag & drop
$('open').onclick = () => $('file').click();
$('file').onchange = async (e) => {
  const f = e.target.files[0];
  if (f) { pgnEl.value = await f.text(); onPgnChange(); }
  e.target.value = '';
};
pgnEl.addEventListener('dragover', (e) => { e.preventDefault(); pgnEl.classList.add('drag'); });
pgnEl.addEventListener('dragleave', () => pgnEl.classList.remove('drag'));
pgnEl.addEventListener('drop', async (e) => {
  e.preventDefault();
  pgnEl.classList.remove('drag');
  const f = e.dataTransfer.files[0];
  if (f) { pgnEl.value = await f.text(); onPgnChange(); }
});
$('example').onclick = () => { pgnEl.value = EXAMPLE; onPgnChange(); };
$('render').onclick = render;
$('cancel').onclick = () => controller && controller.abort();

let previewTimer = 0;
function onPgnChange() {
  updateCount();
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { if (!controller) showPreview(); }, 200);
}
pgnEl.addEventListener('input', onPgnChange);
for (const id of ['size', 'theme', 'flip']) $(id).addEventListener('change', () => { if (!controller) showPreview(); });

showPreview().catch((e) => setStatus(e.message, true));
