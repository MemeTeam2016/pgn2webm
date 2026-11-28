// PGN reading for the web page. Kept free of DOM code so the fuzz test can run it in Node.
import { Chess } from './vendor/chess.js';

const HEADER_LINE = /^\s*\[\s*([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*$/;
const isHeaderLine = (line) => /^\s*\[/.test(line);

// Splits a PGN file into games. A new game starts at a header line that follows move text.
export function splitGames(text) {
  text = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^﻿/, '').trim();
  if (!text) return [];
  const games = [];
  let current = [];
  let seenMoves = false;
  for (const line of text.split('\n')) {
    if (isHeaderLine(line) && seenMoves) {
      games.push(current.join('\n'));
      current = [];
      seenMoves = false;
    }
    if (line.trim() && !isHeaderLine(line)) seenMoves = true;
    current.push(line);
  }
  games.push(current.join('\n'));
  return games.map((g) => g.trim()).filter(Boolean);
}

// The first game of a PGN, and whether more follow. Stops reading at the second game,
// so a pasted multi-game file costs no more than its first game.
export function firstGame(text) {
  text = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^﻿/, '').trim();
  // skip stray text before the first header (a note, a URL) when it holds no move numbers
  const all = text.split('\n');
  const firstHeader = all.findIndex(isHeaderLine);
  if (firstHeader > 0 && !/\d\s*\./.test(all.slice(0, firstHeader).join(' '))) {
    text = all.slice(firstHeader).join('\n');
  }
  const lines = [];
  let seenMoves = false;
  for (const line of text.split('\n')) {
    if (isHeaderLine(line) && seenMoves) return { text: lines.join('\n').trim(), more: true };
    if (line.trim() && !isHeaderLine(line)) seenMoves = true;
    lines.push(line);
  }
  return { text: lines.join('\n').trim(), more: false };
}

// chess.js rejects two comments in a row, which lichess writes ("{ [%clk 0:03:00] } { A80 Dutch Defense }")
function mergeAdjacentComments(pgn) {
  return pgn.replace(/\}(\s*)\{/g, ' ');
}

// "[%clk 0:02:59]" (or "[%clk 2:59.4]") -> seconds
export function parseClock(comment) {
  const m = /\[%clk\s+(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)\s*\]/.exec(comment || '');
  if (!m) return null;
  const sec = (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + parseFloat(m[3]);
  return Number.isFinite(sec) ? sec : null;
}

export function formatClock(sec) {
  if (sec == null || !Number.isFinite(sec)) return '';
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(Math.floor(n)).padStart(2, '0');
  if (h) return `${h}:${pad(m)}:${pad(s)}`;
  // tenths under 10 s, when the PGN records them
  if (sec < 10 && s % 1) return `${m}:${pad(s)}.${Math.floor((s % 1) * 10)}`;
  return `${m}:${pad(s)}`;
}

export function playerLabel(headers, color) {
  let name = String(headers[color] ?? '').trim();
  if (!name || name === '?') name = color;
  const elo = String(headers[color + 'Elo'] ?? '').trim();
  return elo && elo !== '?' && elo !== '-' ? `${name} (${elo})` : name;
}

// Clock left after each move, plus each side's starting time. Null when the PGN has no clocks.
function clockInfo(after, headers, moves) {
  if (!after.some((c) => c != null)) return null;
  const base = /^(\d+)(?:\+\d+(?:\.\d+)?)?$/.exec(String(headers.TimeControl || '').trim());
  const first = (color) => after.find((c, i) => c != null && moves[i].color === color) ?? null;
  return {
    start: { w: base ? +base[1] : first('w'), b: base ? +base[1] : first('b') },
    after,
  };
}

function strictParse(pgn) {
  const chess = new Chess();
  chess.loadPgn(mergeAdjacentComments(pgn));
  const headers = chess.getHeaders();
  const moves = chess.history({ verbose: true });
  const startFen = moves.length ? moves[0].before : chess.fen();
  const comments = {};
  for (const { fen, comment } of chess.getComments()) comments[fen] = comment;
  const after = moves.map((m) => parseClock(comments[m.after]));
  const lastComment = moves.length ? comments[moves[moves.length - 1].after] || '' : '';
  return { headers, moves, startFen, after, lastComment };
}

// ---------- Chess960 ----------
// chess.js only knows standard castling, so for Chess960 games it plays from positions with
// castling turned off, and castling is done here: king to g/c, rook to f/d, as long as the
// right is still there, the squares between are empty and the king doesn't pass through check.
const FILES = 'abcdefgh';

// Castling rights from the FEN field: "KQkq" (outermost rook on that side) or Shredder "HAha".
function castlingRights960(chess, field) {
  const rights = { w: { h: null, a: null }, b: { h: null, a: null } };
  for (const ch of field === '-' ? '' : field) {
    const color = ch === ch.toUpperCase() ? 'w' : 'b';
    const rank = color === 'w' ? '1' : '8';
    const kingFile = [...FILES].findIndex((f) => {
      const p = chess.get(f + rank);
      return p && p.type === 'k' && p.color === color;
    });
    if (kingFile < 0) continue;
    const rookFiles = [...FILES].map((f, i) => i).filter((i) => {
      const p = chess.get(FILES[i] + rank);
      return p && p.type === 'r' && p.color === color;
    });
    const c = ch.toLowerCase();
    if (c === 'k') rights[color].h = rookFiles.filter((i) => i > kingFile).pop() ?? null;
    else if (c === 'q') rights[color].a = rookFiles.find((i) => i < kingFile) ?? null;
    else if (FILES.includes(c) && rookFiles.includes(FILES.indexOf(c))) {
      rights[color][FILES.indexOf(c) > kingFile ? 'h' : 'a'] = FILES.indexOf(c);
    }
  }
  return rights;
}

function withoutCastling(fen) {
  const parts = fen.trim().split(/\s+/);
  if (parts.length >= 3) parts[2] = '-';
  return parts.join(' ');
}

// Plays O-O (side 'h') or O-O-O (side 'a'). Returns { chess, move } or null if it isn't legal.
function castle960(chess, rights, side) {
  const c = chess.turn();
  const opp = c === 'w' ? 'b' : 'w';
  const rank = c === 'w' ? '1' : '8';
  const kf = [...FILES].findIndex((f) => { const p = chess.get(f + rank); return p && p.type === 'k' && p.color === c; });
  const rf = rights[c][side];
  if (kf < 0 || rf == null) return null;
  const rook = chess.get(FILES[rf] + rank);
  if (!rook || rook.type !== 'r' || rook.color !== c) return null;
  const kTo = side === 'h' ? 6 : 2;
  const rTo = side === 'h' ? 5 : 3;
  for (let f = Math.min(kf, rf, kTo, rTo); f <= Math.max(kf, rf, kTo, rTo); f++) {
    if (f !== kf && f !== rf && chess.get(FILES[f] + rank)) return null; // something in the way
  }
  for (let f = Math.min(kf, kTo); f <= Math.max(kf, kTo); f++) {
    if (chess.isAttacked(FILES[f] + rank, opp)) return null; // in, through or into check
  }
  const before = chess.fen();
  const next = new Chess(before);
  next.remove(FILES[kf] + rank);
  next.remove(FILES[rf] + rank);
  next.put({ type: 'k', color: c }, FILES[kTo] + rank);
  next.put({ type: 'r', color: c }, FILES[rTo] + rank);
  const parts = next.fen().split(' ');
  parts[1] = opp;
  parts[2] = '-';
  parts[3] = '-';
  parts[4] = String(+parts[4] + 1);
  if (c === 'b') parts[5] = String(+parts[5] + 1);
  const after = parts.join(' ');
  const moved = new Chess(after);
  const san = (side === 'h' ? 'O-O' : 'O-O-O') + (moved.isCheckmate() ? '#' : moved.inCheck() ? '+' : '');
  rights[c] = { h: null, a: null };
  // highlight the king's square and the rook's, as lichess does for Chess960
  return { chess: moved, move: { color: c, piece: 'k', from: FILES[kf] + rank, to: FILES[rf] + rank, san, flags: side === 'h' ? 'k' : 'q', before, after } };
}

// After an ordinary move: a king move loses both rights, a rook moving or being taken loses one.
function updateRights960(rights, move) {
  if (move.piece === 'k') rights[move.color] = { h: null, a: null };
  for (const color of ['w', 'b']) {
    const rank = color === 'w' ? '1' : '8';
    for (const side of ['h', 'a']) {
      const f = rights[color][side];
      if (f != null && (move.from === FILES[f] + rank || move.to === FILES[f] + rank)) rights[color][side] = null;
    }
  }
}

const VARIANTS_OK = /^(standard|chess|from position|fromposition|chess960|fischerandom|fischer random|freestyle|960)$/i;
const variantOf = (pgn) => (/^\s*\[\s*Variant\s+"([^"]*)"/m.exec(pgn)?.[1] || '').trim();
const is960 = (variant) => /960|fischer|freestyle/i.test(variant);

// Anything shaped like a move ("Ned3", "Nbxd2", "exd6", "e8=Q+", "O-O") is never skipped as header junk.
const SAN_SHAPE = /^(?:\d+\.+)?(?:[NBRQK][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=?[NBRQ])?|O-O(?:-O)?)[+#]?[!?]*$/;

// The longest real games run to about 600 half-moves. A PGN with tens of thousands (easy to make,
// e.g. Nf3 Nf6 Ng1 Ng8 repeated) would freeze the page and ask for a day-long video, so games stop
// here, and PGN text this big skips chess.js (which reads it all) for the reader below, which stops.
export const MAX_PLIES = 1000;
const BIG_PGN = 100 * 1024;

// Lenient reader for PGNs chess.js rejects: keeps every legal move up to the first problem.
function lenientParse(pgn, { chess960 = false } = {}) {
  const headers = {};
  const body = [];
  for (const line of pgn.split('\n')) {
    const h = HEADER_LINE.exec(line);
    if (h) headers[h[1]] = h[2].replace(/\\(.)/g, '$1');
    // drop broken headers ([Site "Paris  /  Event "Paris"]) and % escape lines
    else if (!isHeaderLine(line) && !/^%/.test(line) && !/"\s*\]\s*$/.test(line)) body.push(line);
  }
  const warnings = [];
  let chess = new Chess();
  if (headers.FEN) {
    try {
      chess = new Chess(chess960 ? withoutCastling(headers.FEN) : headers.FEN);
    } catch {
      warnings.push(`its FEN header isn't a valid position, so it starts from the normal position`);
    }
  }
  // Chess960: castling rights live here, not in chess.js (whose castling would be the standard kind)
  const rights = chess960
    ? castlingRights960(chess, headers.FEN ? (headers.FEN.trim().split(/\s+/)[2] || '-') : 'KQkq')
    : null;
  if (chess960) chess = new Chess(withoutCastling(chess.fen()));
  const startFen = chess.fen();
  const moves = [];
  const s = body.join('\n');
  const after = [];
  let lastComment = ''; // comments after the final move, e.g. lichess's "{ White resigns. }"
  let stop = null;
  let i = 0;
  while (i < s.length && !stop && moves.length <= MAX_PLIES) {
    const ch = s[i];
    if (/\s/.test(ch) || ch === ')' || ch === '}') { i++; continue; } // stray closers
    if (ch === '{') { // comment; a clock in it belongs to the move before
      const j = s.indexOf('}', i);
      const end = j < 0 ? s.length : j + 1;
      const c = parseClock(s.slice(i, end));
      if (c != null && after.length) after[after.length - 1] = c;
      lastComment += ` ${s.slice(i, end)}`;
      i = end;
      continue;
    }
    if (ch === ';') { const j = s.indexOf('\n', i); i = j < 0 ? s.length : j + 1; continue; }
    if (ch === '(') { // variation (may nest, may hold comments): skip it
      let depth = 0;
      while (i < s.length) {
        const c = s[i];
        if (c === '{') { const j = s.indexOf('}', i); i = j < 0 ? s.length : j + 1; continue; }
        if (c === '(') depth++;
        else if (c === ')' && --depth === 0) { i++; break; }
        i++;
      }
      continue;
    }
    const tok = /^[^\s{}();]+/.exec(s.slice(i))[0];
    i += tok.length;
    if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)) break; // game result ends the moves
    if (/^\$\d+$/.test(tok) || /^[!?]+$/.test(tok)) continue; // NAGs, loose annotations
    if (/["[\]\\]/.test(tok) || (!after.length && /^[A-Z][a-z]{2,}/.test(tok) && !SAN_SHAPE.test(tok))) {
      continue; // pieces of a broken header ("Paris", Event, Paul"]) never are moves; Ned3 is one
    }
    let san = tok.replace(/^\d+\s*\.+/, '').replace(/^\.+/, ''); // "12.", "12...", "1.e4"
    if (!san || /^\d+$/.test(san)) continue; // a bare move number
    san = san.replace(/[!?]+$/, '').replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
    try {
      const castling = chess960 && /^O-O(-O)?[+#]?$/.exec(san);
      if (castling) {
        const done = castle960(chess, rights, castling[1] ? 'a' : 'h');
        if (!done) throw new Error('illegal castling');
        chess = done.chess;
        moves.push(done.move);
      } else {
        const m = chess.move(san, { strict: false });
        if (rights) updateRights960(rights, m);
        moves.push(m);
      }
      after.push(null);
      lastComment = '';
    } catch {
      stop = tok;
    }
  }
  return { headers, moves, startFen, after, lastComment, stop, warnings };
}

// Reads one game. Never throws for damaged move text: it keeps the legal moves before the damage
// and explains what happened in `warnings`. Throws only when nothing usable is there at all.
export function parseGame(pgn, index = 0) {
  const label = `Game ${index + 1}`;
  let g;
  const warnings = [];
  const variant = variantOf(pgn);
  if (variant && !VARIANTS_OK.test(variant)) {
    throw new Error(`${label}: ${variant} games aren't supported; only standard chess and Chess960 can be made into videos.`);
  }
  try {
    if (is960(variant)) throw new Error('Chess960'); // chess.js can't castle in Chess960: use the reader below
    if (pgn.length > BIG_PGN) throw new Error('big'); // the reader below stops at MAX_PLIES
    g = strictParse(pgn);
  } catch (strictError) {
    g = lenientParse(pgn, { chess960: is960(variant) });
    warnings.push(...g.warnings);
    if (g.stop) {
      const n = g.moves.length;
      const last = g.moves[n - 1];
      const startNo = new Chess(g.startFen).moveNumber();
      const where = n === 0 ? 'at the first move'
        : `after ${startNo + Math.floor((n - 1 + (g.moves[0].color === 'b' ? 1 : 0)) / 2)}${last.color === 'w' ? '.' : '...'} ${last.san}`;
      warnings.push(`"${g.stop.slice(0, 20)}" ${where} isn't a legal move, so the video stops there`);
    } else if (!g.moves.length && !Object.keys(g.headers).length) {
      void strictError;
      throw new Error(`${label}: couldn't find any moves or game details in it.`);
    } else if (g.moves.length && !is960(variant) && pgn.length <= BIG_PGN) {
      warnings.push(`it has formatting problems, but all ${g.moves.length} half-moves were read`);
    }
  }
  if (!g.moves.length) warnings.push('it has no moves, so the video only shows the starting position');
  const truncated = g.moves.length > MAX_PLIES;
  if (truncated) {
    g.moves = g.moves.slice(0, MAX_PLIES);
    g.after = g.after.slice(0, MAX_PLIES);
    g.lastComment = '';
    warnings.push(`it's extremely long, so the video stops after ${MAX_PLIES} half-moves (move ${MAX_PLIES / 2})`);
  }
  return {
    headers: g.headers,
    moves: g.moves,
    startFen: g.startFen,
    clocks: clockInfo(g.after, g.headers, g.moves),
    endNote: g.lastComment || '',
    truncated, // cut short: the final frame mustn't claim the game's result
    warnings: warnings.map((w) => `${label}: ${w}.`),
  };
}

// How the game ended, for the final frame: "1-0  White wins by resignation", "½-½  Draw by repetition".
// The board decides checkmate/stalemate; otherwise chess.com's Termination header
// ("X won by resignation") or lichess's last comment ("White resigns.", "Time forfeit") tells us.
const END_REASONS = [
  [/checkmate/, 'by checkmate'],
  [/resign/, 'by resignation'],
  [/abandon/, 'by abandonment'],
  [/stalemate/, 'by stalemate'],
  [/insufficient/, 'by insufficient material'],
  [/repetition/, 'by repetition'],
  [/agree/, 'by agreement'],
  [/50|fifty/, 'by the 50-move rule'],
  [/time|flag/, 'on time'],
];

export function resultText(headers, board, endNote = '') {
  const result = String(headers.Result || '').trim();
  const who = { '1-0': 'White wins', '0-1': 'Black wins', '1/2-1/2': 'Draw' }[result];
  if (!who) return '';
  const score = result === '1/2-1/2' ? '½-½' : result;
  let why = '';
  if (board?.isCheckmate?.()) why = 'by checkmate';
  else if (board?.isStalemate?.() && result === '1/2-1/2') why = 'by stalemate';
  else {
    const text = `${headers.Termination || ''} ${String(endNote).replace(/\[%[^\]]*\]/g, '')}`.toLowerCase();
    why = END_REASONS.find(([re]) => re.test(text))?.[1] || '';
    if (why === 'by checkmate' || (why === 'by stalemate' && result !== '1/2-1/2')) why = ''; // not what the board shows
  }
  return `${score}  ${who}${why ? ` ${why}` : ''}`;
}
