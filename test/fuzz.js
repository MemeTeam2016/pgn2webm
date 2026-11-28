// Fuzz test for pgn.js: damage real PGNs at random and check the reader never crashes.
// Every damaged game must either parse (with only legal moves, maybe with warnings)
// or fail with a readable "Game N: ..." error.
//   node test/fuzz.js [iterations] [seed]
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { Chess } from '../vendor/chess.js';
import { splitGames, parseGame, formatClock } from '../pgn.js';

const iterations = +(process.argv[2] || 3000);
let seed = +(process.argv[3] || 12345);
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

const here = new URL('.', import.meta.url);
const sources = [readFileSync(new URL('../sample.pgn', here), 'utf8')];
for (const extra of ['../.lichess-test.pgn']) {
  const u = new URL(extra, here);
  if (existsSync(u)) sources.push(readFileSync(u, 'utf8'));
}
// a variation, NAGs, a FEN start, a semicolon comment and two games in one file
sources.push(`[Event "Variations"]
[White "A"]
[Black "B"]
[Result "*"]

1. e4 $1 e5 (1... c5 2. Nf3 {Sicilian} (2. c3) d6) 2. Nf3!? Nc6 ; a comment
3. Bb5 a6 *

[Event "From FEN"]
[SetUp "1"]
[FEN "8/8/8/4k3/8/8/4P3/4K3 w - - 0 1"]
[Result "1/2-1/2"]

1. e4+ Kxe4 1/2-1/2
`);

// ways to damage a PGN
const mutations = {
  deleteChars(t) { const i = Math.floor(rand() * t.length); return t.slice(0, i) + t.slice(i + 1 + Math.floor(rand() * 8)); },
  deleteSpan(t) { const i = Math.floor(rand() * t.length); return t.slice(0, i) + t.slice(i + Math.floor(rand() * 120)); },
  deleteToken(t) { const parts = t.split(/(\s+)/); parts.splice(Math.floor(rand() * parts.length), 1); return parts.join(''); },
  deleteLine(t) { const l = t.split('\n'); l.splice(Math.floor(rand() * l.length), 1); return l.join('\n'); },
  deleteBrace(t) { const idx = [...t.matchAll(/[{}()[\]"]/g)].map((m) => m.index); if (!idx.length) return t; const i = pick(idx); return t.slice(0, i) + t.slice(i + 1); },
  truncate(t) { return t.slice(0, Math.floor(rand() * t.length)); },
  insertJunk(t) { const i = Math.floor(rand() * t.length); return t.slice(0, i) + pick(['{', '}', '(', ')', '[', '"', '\\', '%', ';', '$', 'Zz9', '\u0000', '1-0', '…', '\r']) + t.slice(i); },
};
const names = Object.keys(mutations);

const stats = { ok: 0, warned: 0, failedCleanly: 0, games: 0 };
const problems = [];
const seenWarnings = new Map();
for (let it = 0; it < iterations; it++) {
  let text = pick(sources);
  const applied = [];
  for (let k = 1 + Math.floor(rand() * 4); k > 0; k--) {
    const m = pick(names);
    applied.push(m);
    text = mutations[m](text);
  }
  let games;
  try {
    games = splitGames(text);
  } catch (e) {
    problems.push({ what: 'splitGames threw', e, applied, text });
    continue;
  }
  games.forEach((g, gi) => {
    stats.games++;
    if (process.env.FUZZ_TRACE) writeFileSync(process.env.FUZZ_TRACE, g); // the last one written hangs
    const t0 = performance.now();
    try {
      const game = parseGame(g, gi);
      const ms = performance.now() - t0;
      if (ms > 1000) problems.push({ what: `slow (${ms.toFixed(0)} ms)`, e: new Error('slow'), applied, text: g });
      // replay the moves to prove they're legal from the stated start
      const board = new Chess(game.startFen);
      for (const m of game.moves) board.move({ from: m.from, to: m.to, promotion: m.promotion });
      if (game.clocks) {
        for (const c of [game.clocks.start.w, game.clocks.start.b, ...game.clocks.after]) {
          if (c != null && (!Number.isFinite(c) || c < 0)) throw new Error(`bad clock ${c}`);
          formatClock(c);
        }
        if (game.clocks.after.length !== game.moves.length) throw new Error('clock count mismatch');
      }
      if (game.warnings.length) {
        stats.warned++;
        const key = game.warnings[0].replace(/^Game \d+: /, '').replace(/"[^"]*"/, '"…"').replace(/after .*? isn't/, "after … isn't");
        seenWarnings.set(key, (seenWarnings.get(key) || 0) + 1);
      } else stats.ok++;
    } catch (e) {
      if (/^Game \d+: /.test(e.message)) stats.failedCleanly++;
      else problems.push({ what: 'unexpected error', e, applied, text: g });
    }
  });
}

console.log(`${iterations} damaged PGNs, ${stats.games} games: ${stats.ok} clean, ${stats.warned} with warnings, ` +
  `${stats.failedCleanly} rejected with a message, ${problems.length} unexpected`);
console.log('warnings seen:');
for (const [w, n] of [...seenWarnings].sort((a, b) => b[1] - a[1])) console.log(`  ${n}× ${w}`);
for (const p of problems.slice(0, 5)) {
  console.log(`\n--- ${p.what} after ${p.applied.join(', ')}: ${p.e.stack}\n${JSON.stringify(p.text.slice(0, 400))}`);
}
process.exit(problems.length ? 1 : 0);
