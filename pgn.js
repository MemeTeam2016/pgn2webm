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

// Lenient reader for PGNs chess.js rejects: keeps every legal move up to the first problem.
function lenientParse(pgn) {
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
      chess = new Chess(headers.FEN);
    } catch {
      warnings.push(`its FEN header isn't a valid position, so it starts from the normal position`);
    }
  }
  const startFen = chess.fen();
  const s = body.join('\n');
  const after = [];
  let lastComment = ''; // comments after the final move, e.g. lichess's "{ White resigns. }"
  let stop = null;
  let i = 0;
  while (i < s.length && !stop) {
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
    if (/["[\]\\]/.test(tok) || (!after.length && /^[A-Z][a-z]{2,}/.test(tok))) {
      continue; // pieces of a broken header ("Paris", Event, Paul"]) never are moves
    }
    let san = tok.replace(/^\d+\s*\.+/, '').replace(/^\.+/, ''); // "12.", "12...", "1.e4"
    if (!san || /^\d+$/.test(san)) continue; // a bare move number
    san = san.replace(/[!?]+$/, '').replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
    try {
      chess.move(san, { strict: false });
      after.push(null);
      lastComment = '';
    } catch {
      stop = tok;
    }
  }
  const moves = chess.history({ verbose: true });
  return { headers, moves, startFen, after, lastComment, stop, warnings };
}

// Reads one game. Never throws for damaged move text: it keeps the legal moves before the damage
// and explains what happened in `warnings`. Throws only when nothing usable is there at all.
export function parseGame(pgn, index = 0) {
  const label = `Game ${index + 1}`;
  let g;
  const warnings = [];
  try {
    g = strictParse(pgn);
  } catch (strictError) {
    g = lenientParse(pgn);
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
    } else if (g.moves.length) {
      warnings.push(`it has formatting problems, but all ${g.moves.length} half-moves were read`);
    }
  }
  if (!g.moves.length) warnings.push('it has no moves, so the video only shows the starting position');
  return {
    headers: g.headers,
    moves: g.moves,
    startFen: g.startFen,
    clocks: clockInfo(g.after, g.headers, g.moves),
    endNote: g.lastComment || '',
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
