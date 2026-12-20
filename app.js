import { Chess } from './vendor/chess.js';
import { firstGame, parseGame, playerLabel, formatClock, resultText } from './pgn.js?v=10';
import { Muxer, ArrayBufferTarget } from './vendor/webm-muxer.mjs';

const $ = (id) => document.getElementById(id);
const FPS = 30;

const HIGHLIGHT = 'rgba(155, 199, 0, 0.41)';
const BAR_BG = '#262421';
const BAR_FG = '#ebebeb';
const BAR_DIM = '#96938e';
const FONT = 'system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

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

// ---------- assets (boards + piece sets, shared with pgn2webm.py) ----------
// If assets.json can't load, keep working with the built-in default board and pieces.
const FALLBACK_ASSETS = {
  boards: [{ id: 'brown', name: 'Brown', light: '#f0d9b5', dark: '#b58863' }],
  pieces: [{ id: 'cburnett', name: 'Cburnett', author: 'Colin M. L. Burnett', license: 'GPLv2+' }],
};
let assetsProblem = '';
const assetsReady = fetch('assets.json?v=11')
  .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
  .then((a) => {
    if (!Array.isArray(a?.boards) || !a.boards.length || !Array.isArray(a?.pieces) || !a.pieces.length) {
      throw new Error('it is malformed');
    }
    return a;
  })
  .catch((e) => {
    assetsProblem = `Couldn't load the board and piece list (${e.message}), so only the default style is available.`;
    return FALLBACK_ASSETS;
  });

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

const pieceSetCache = new Map();
async function loadPieceSet(id) {
  // only sets from assets.json: the id also comes from saved settings, which anything could have written
  const { pieces } = await assetsReady;
  if (!pieces.some((p) => p.id === id)) throw new Error(`Unknown piece set "${String(id).slice(0, 30)}"`);
  if (!pieceSetCache.has(id)) {
    const keys = ['w', 'b'].flatMap((c) => ['P', 'N', 'B', 'R', 'Q', 'K'].map((k) => c + k));
    pieceSetCache.set(id, Promise.all(keys.map((k) => loadImage(`pieces/${id}/${k}.svg`)))
      .then((imgs) => Object.fromEntries(keys.map((k, i) => [k, imgs[i]]))));
  }
  return pieceSetCache.get(id);
}

const boardImageCache = new Map();
async function loadBoard(id) {
  const { boards } = await assetsReady;
  const b = boards.find((x) => x.id === id) || boards[0];
  if (!b.image) return { ...b, img: null };
  if (!boardImageCache.has(b.id)) boardImageCache.set(b.id, loadImage(b.image));
  return { ...b, img: await boardImageCache.get(b.id) };
}

// ---------- renderer ----------
class Renderer {
  constructor(canvas, size, { flip, board, pieces, white, black, showClocks }) {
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
    this.light = board.light;
    this.dark = board.dark;
    this.pieces = pieces;
    this.showClocks = showClocks;
    this.texture = null;
    if (board.img) {
      // scale the board texture once, not every frame
      this.texture = document.createElement('canvas');
      this.texture.width = this.texture.height = this.boardPx;
      const tctx = this.texture.getContext('2d');
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(board.img, 0, 0, this.boardPx, this.boardPx);
    }
    this.white = white;
    this.black = black;
  }

  // square name like "e4" -> top-left pixel of that square on the board
  xy(square) {
    const f = square.charCodeAt(0) - 97;
    const r = +square[1] - 1;
    return this.flip ? [(7 - f) * this.sq, r * this.sq] : [f * this.sq, (7 - r) * this.sq];
  }

  drawBoard(oy, board, lastMove, inCheckSquare) {
    const { ctx, sq } = this;
    if (this.texture) ctx.drawImage(this.texture, 0, oy);
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const name = 'abcdefgh'[f] + (r + 1);
        const [x, y] = this.xy(name);
        if (!this.texture) {
          ctx.fillStyle = (f + r) % 2 === 1 ? this.light : this.dark;
          ctx.fillRect(x, oy + y, sq, sq);
        }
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
    for (const row of board) {
      for (const p of row) {
        if (!p) continue;
        const [x, y] = this.xy(p.square);
        ctx.drawImage(this.pieces[p.color + p.type.toUpperCase()], x, oy + y, sq, sq);
      }
    }
  }

  drawBar(oy, name, active, rightText, clock) {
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
    const nameFont = ctx.font;
    const clockText = this.showClocks ? formatClock(clock) : '';
    const clockFont = `700 ${Math.round(barH * 0.4)}px ui-monospace, Consolas, "SF Mono", Menlo, monospace`;
    ctx.font = clockFont;
    const clockW = clockText ? ctx.measureText(clockText).width + barH * 0.4 : 0;
    ctx.font = `${Math.round(barH * 0.36)}px ${FONT}`;
    const rightW = rightText ? ctx.measureText(rightText).width + pad * 2 : 0;
    ctx.font = nameFont;
    const nameX = pad + 2 * r + pad * 0.7;
    const maxName = width - nameX - pad - rightW - (clockW ? clockW + pad * 0.6 : 0);
    const shown = fit(ctx, name, maxName);
    ctx.fillText(shown, nameX, cy + 1);
    if (clockText) {
      const x = nameX + ctx.measureText(shown).width + pad * 0.6;
      const h = Math.round(barH * 0.62);
      const low = clock < 20;
      ctx.fillStyle = active ? (low ? '#c33a32' : '#e8e6e3') : '#3a3733';
      roundRect(ctx, x, cy - h / 2, clockW, h, h * 0.22);
      ctx.fill();
      ctx.font = clockFont;
      ctx.fillStyle = active ? (low ? '#ffffff' : '#262421') : (low ? '#e88a84' : '#bdbab5');
      ctx.textAlign = 'center';
      ctx.fillText(clockText, x + clockW / 2, cy + 1);
      ctx.textAlign = 'left';
    }
    if (rightText) {
      ctx.textAlign = 'right';
      ctx.font = `${Math.round(barH * 0.36)}px ${FONT}`;
      ctx.fillStyle = BAR_FG;
      ctx.fillText(rightText, width - pad, cy + 1);
    }
  }

  // state: { chess, lastMove, label, result, clocks: { w, b } }
  draw({ chess, lastMove = null, label = '', result = '', clocks = null }) {
    const turn = chess.turn();
    const over = !!result;
    const topIsWhite = this.flip;
    let checkSq = null;
    if (chess.inCheck()) {
      for (const row of chess.board()) for (const p of row) {
        if (p && p.type === 'k' && p.color === turn) checkSq = p.square;
      }
    }
    const top = topIsWhite ? 'w' : 'b';
    const bottom = topIsWhite ? 'b' : 'w';
    this.drawBar(0, topIsWhite ? this.white : this.black, !over && turn === top, result, clocks?.[top]);
    this.drawBoard(this.barH, chess.board(), lastMove, checkSq);
    this.drawBar(this.barH + this.boardPx, topIsWhite ? this.black : this.white,
      !over && turn === bottom, label, clocks?.[bottom]);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  while (text.length > 1 && ctx.measureText(text + '…').width > maxW) text = text.slice(0, -1);
  return text + '…';
}

// Builds the list of frames: each has a state to draw and a duration in seconds.
function* timeline(game, opts) {
  let chess = new Chess(game.startFen);
  const hold = Math.max(opts.delay, 1 / FPS);
  const clocks = game.clocks ? { ...game.clocks.start } : null;
  yield { state: { chess, label: 'Start', clocks: clocks && { ...clocks } }, duration: hold };
  for (let i = 0; i < game.moves.length; i++) {
    const m = game.moves[i];
    const before = new Chess(m.before);
    const num = before.turn() === 'w' ? `${before.moveNumber()}.` : `${before.moveNumber()}...`;
    const label = `${num} ${m.san}`;
    chess = new Chess(m.after); // the recorded position, so Chess960 castling shows as played
    const last = i === game.moves.length - 1;
    const lastMove = { from: m.from, to: m.to };
    const result = last && !game.truncated ? resultText(game.headers, chess, game.endNote) : '';
    if (clocks && game.clocks.after[i] != null) clocks[m.color] = game.clocks.after[i];
    yield {
      state: { chess, lastMove, label, result, clocks: clocks && { ...clocks } },
      duration: hold + (last ? opts.endHold : 0),
    };
  }
  if (!game.moves.length) yield { state: { chess, clocks }, duration: opts.endHold };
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

  // Every frame is written at a constant 30 fps, repeating the still board while a move is held.
  // Fewer, longer frames look fine in browsers, but VLC then shows only the first frame: its
  // decoder holds back several frames, and at 0.5 s each it drops them all as "late".
  // Repeated identical frames cost a few dozen bytes each.
  const total = totalDuration(game, opts);
  const frameUs = 1e6 / FPS;
  const keyEvery = FPS * 10; // a keyframe every 10 s keeps seeking quick
  let frameNo = 0;
  let elapsed = 0;
  for (const { state, duration } of timeline(game, opts)) {
    if (signal.aborted) { encoder.close(); throw new DOMException('Cancelled', 'AbortError'); }
    renderer.draw(state);
    elapsed += duration;
    const endFrame = Math.max(frameNo + 1, Math.round(elapsed * FPS)); // whole frames, no drift
    const still = new VideoFrame(renderer.canvas, { timestamp: 0 });
    try {
      for (; frameNo < endFrame; frameNo++) {
        const frame = new VideoFrame(still, { timestamp: Math.round(frameNo * frameUs), duration: Math.round(frameUs) });
        encoder.encode(frame, { ...frameOpts, keyFrame: frameNo % keyEvery === 0 });
        frame.close();
        if (encoder.encodeQueueSize > 8) {
          await new Promise((r) => encoder.addEventListener('dequeue', r, { once: true }));
        }
        if (error) throw error;
      }
    } finally {
      still.close();
    }
    onProgress(frameNo / FPS / total);
  }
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
const SETTINGS_KEY = 'pgn2webm.settings';
const settings = { board: 'brown', pieces: 'cburnett', ...loadSettings() };

// kind: '' (normal), 'warn' or 'err'. Extra lines (warnings) go underneath.
function setStatus(text, kind = '', lines = []) {
  if (kind === true) kind = 'err';
  statusEl.textContent = [text, ...lines].filter(Boolean).join('\n');
  statusEl.classList.toggle('err', kind === 'err');
  statusEl.classList.toggle('warn', kind === 'warn');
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
    board: settings.board,
    pieces: settings.pieces,
    flip: $('flip').checked,
    clocks: $('clocks').checked,
  };
}

function safeName(s) {
  return String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60);
}

// "Paul_Morphy_vs_Duke_Karl.webm"; unknown players ("?") give "White_vs_Black.webm"
function videoFileName(g) {
  const name = (color) => safeName(g.headers[color]) || color;
  return `${name('White')}_vs_${name('Black')}.webm`;
}

// "Game 1: it has no moves…" -> "It has no moves…" (the page only ever reads one game)
const plain = (msg) => msg.replace(/^Game 1: /, '').replace(/^./, (c) => c.toUpperCase());

const ONLY_FIRST = 'This PGN has more than one game, so only the first is used.';

function updateCount() {
  $('count').textContent = firstGame(pgnEl.value).more ? 'Only the first game will be used' : '';
}

// Loads the chosen board and pieces, falling back to the defaults if a file won't load.
async function makeRenderer(opts, white, black, warnings = []) {
  let board;
  try {
    board = await loadBoard(opts.board);
  } catch (e) {
    warnings.push(`${e.message}; using the plain brown board instead.`);
    board = { ...FALLBACK_ASSETS.boards[0], img: null };
  }
  let pieces;
  try {
    pieces = await loadPieceSet(opts.pieces);
  } catch (e) {
    pieceSetCache.delete(opts.pieces); // allow a retry later
    if (opts.pieces === 'cburnett') throw e;
    warnings.push(`${e.message}; using the Cburnett pieces instead.`);
    pieces = await loadPieceSet('cburnett');
  }
  return new Renderer(canvas, opts.size, {
    flip: opts.flip, board, pieces, white, black, showClocks: opts.clocks,
  });
}

async function showPreview() {
  const opts = options();
  let game = null;
  let problem = '';
  const notes = [];
  try {
    const { text, more } = firstGame(pgnEl.value);
    if (more) notes.push(ONLY_FIRST);
    if (text) {
      game = parseGame(text, 0);
      notes.push(...game.warnings.map((w) => plain(w)));
    }
  } catch (e) {
    problem = e.message.replace(/^Game 1: /, ''); // keep showing the start position
  }
  const r = await makeRenderer(opts,
    game ? playerLabel(game.headers, 'White') : 'White',
    game ? playerLabel(game.headers, 'Black') : 'Black', notes);
  if (controller) return; // a render started meanwhile and owns the canvas
  if (assetsProblem) notes.unshift(assetsProblem);
  if (problem) setStatus(problem, 'err', notes);
  else if (notes.length) setStatus('', 'warn', notes);
  else setStatus('');
  r.draw({
    chess: new Chess(game ? game.startFen : undefined),
    label: game ? 'Start' : '',
    clocks: game?.clocks?.start ?? null,
  });
}

async function render() {
  clearTimeout(previewTimer); // a pending preview would overwrite this render's messages
  const { text, more } = firstGame(pgnEl.value);
  if (!text) { setStatus('Paste a PGN first.', 'err'); return; }
  const notes = [];
  if (more) notes.push(ONLY_FIRST);
  let g;
  try {
    g = parseGame(text, 0);
  } catch (e) {
    setStatus(e.message.replace(/^Game 1: /, ''), 'err', notes);
    return;
  }
  notes.push(...g.warnings.map((w) => plain(w)));
  const opts = options();
  controller = new AbortController();
  $('render').disabled = true;
  $('cancel').hidden = false;
  barEl.style.width = '0';
  try {
    const white = playerLabel(g.headers, 'White');
    const black = playerLabel(g.headers, 'Black');
    const r = await makeRenderer(opts, white, black, notes);
    const onProgress = (p) => {
      barEl.style.width = `${Math.min(1, p) * 100}%`;
      setStatus(`Rendering… ${Math.round(Math.min(1, p) * 100)}%`);
    };
    const t0 = performance.now();
    let blob = null;
    try {
      blob = await encodeWebCodecs(r, g, opts, onProgress, controller.signal);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.error(e);
      notes.push(`The fast video encoder failed (${e.message || e}), so it was recorded in real time.`);
    }
    if (!blob) {
      setStatus('Recording in real time…');
      blob = await encodeRealtime(r, g, opts, onProgress, controller.signal);
    }
    if (!blob.size) throw new Error('the video came out empty');
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    addResult($('results'), blob, `${white} vs ${black}`, videoFileName(g), secs);
    barEl.style.width = '100%';
    setStatus('Done: your video is below.', notes.length ? 'warn' : '', notes);
  } catch (e) {
    if (e.name === 'AbortError') setStatus('Cancelled.', '', notes);
    else { console.error(e); setStatus(`Couldn't make the video: ${e.message || e}`, 'err', notes); }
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
// One game is a few KB (a long one with clocks, maybe 50 KB), so for a big file read just its start.
const MAX_READ = 512 * 1024;
async function loadFile(f) {
  try {
    pgnEl.value = await (f.size > MAX_READ ? f.slice(0, MAX_READ) : f).text();
    onPgnChange();
  } catch (e) {
    setStatus(`Couldn't read ${f.name}: ${e.message || e}`, 'err');
  }
}
$('file').onchange = async (e) => {
  const f = e.target.files[0];
  if (f) await loadFile(f);
  e.target.value = '';
};
pgnEl.addEventListener('dragover', (e) => { e.preventDefault(); pgnEl.classList.add('drag'); });
pgnEl.addEventListener('dragleave', () => pgnEl.classList.remove('drag'));
pgnEl.addEventListener('drop', async (e) => {
  e.preventDefault();
  pgnEl.classList.remove('drag');
  const f = e.dataTransfer.files[0];
  if (f) await loadFile(f);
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
$('size').addEventListener('change', () => { settings.boardSize = $('size').value; });
for (const id of ['size', 'flip', 'clocks']) {
  $(id).addEventListener('change', () => { saveSettings(); if (!controller) showPreview(); });
}
for (const id of ['delay', 'hold']) $(id).addEventListener('change', saveSettings);

// ---------- board / piece pickers ----------
async function buildPickers() {
  const { boards, pieces } = await assetsReady;
  if (assetsProblem) setStatus(assetsProblem, 'warn');
  if (!boards.some((b) => b.id === settings.board)) settings.board = boards[0].id;
  if (!pieces.some((p) => p.id === settings.pieces)) settings.pieces = pieces[0].id;
  buildPicker($('boardPicker'), boards, 'board', (b, btn) => {
    if (b.thumb) {
      btn.style.backgroundImage = `url("${b.thumb}")`;
    } else {
      // 4x4 checker of the board's two colours, light square in the top-left corner
      btn.style.backgroundImage =
        `conic-gradient(${b.dark} 0 25%, ${b.light} 0 50%, ${b.dark} 0 75%, ${b.light} 0)`;
      btn.style.backgroundSize = '50% 50%';
    }
  });
  buildPicker($('piecePicker'), pieces, 'pieces', (p, btn) => {
    const img = document.createElement('img');
    img.src = `pieces/${p.id}/wN.svg`;
    img.alt = '';
    img.loading = 'lazy';
    btn.append(img);
  });
  markSelected(boards, pieces);
}

function buildPicker(el, items, key, decorate) {
  el.replaceChildren();
  for (const it of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch';
    btn.title = it.license ? `${it.name} by ${it.author} (${it.license})` : it.name;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-label', it.name);
    btn.dataset.id = it.id;
    decorate(it, btn);
    btn.addEventListener('click', async () => {
      settings[key] = it.id;
      const { boards, pieces } = await assetsReady;
      markSelected(boards, pieces);
      saveSettings();
      if (!controller) showPreview();
    });
    el.append(btn);
  }
}

function markSelected(boards, pieces) {
  const board = boards.find((b) => b.id === settings.board);
  const set = pieces.find((p) => p.id === settings.pieces);
  for (const [elId, id] of [['boardPicker', settings.board], ['piecePicker', settings.pieces]]) {
    for (const btn of $(elId).children) {
      const on = btn.dataset.id === id;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', String(on));
    }
  }
  $('boardName').textContent = board.name;
  $('pieceName').textContent = `${set.name} · ${set.author} · ${set.license}`;
  // show the piece thumbnails on the chosen board's colours
  $('piecePicker').style.setProperty('--swatch-light', board.light);
  $('piecePicker').style.setProperty('--swatch-dark', board.dark);
}

// ---------- saved settings ----------
function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
  } catch {
    return {};
  }
}

function saveSettings() {
  Object.assign(settings, {
    delay: $('delay').value, hold: $('hold').value,
    flip: $('flip').checked, clocks: $('clocks').checked,
  });
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
}

delete settings.size; // saved by older versions whenever anything changed; 1080 is now the default
if (['480', '720', '1080'].includes(settings.boardSize)) $('size').value = settings.boardSize;
if (settings.delay) $('delay').value = settings.delay;
if (settings.hold) $('hold').value = settings.hold;
if (settings.flip != null) $('flip').checked = !!settings.flip;
if (settings.clocks != null) $('clocks').checked = !!settings.clocks;

buildPickers()
  .then(showPreview)
  .catch((e) => setStatus(e.message, true));
