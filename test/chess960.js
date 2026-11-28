// Chess960: the web reader must agree with python-chess after every half-move of hundreds of random
// games (test/fixtures/chess960-random.json, made by test/gen960.py), plus a real lichess game.
//   node test/chess960.js
import { readFileSync } from 'node:fs';
import { parseGame } from '../pgn.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
let failed = 0;
let plies = 0;
let castles = 0;
const games = JSON.parse(fixture('chess960-random.json'));
games.forEach(({ pgn, positions }, n) => {
  let g;
  try {
    g = parseGame(pgn, n);
  } catch (e) {
    failed++;
    console.log(`FAIL game ${n}: ${e.message}`);
    return;
  }
  const got = g.moves.map((m) => m.after.split(' ')[0]);
  const bad = positions.findIndex((p, i) => got[i] !== p);
  if (bad >= 0 || g.moves.length !== positions.length || g.warnings.length) {
    failed++;
    if (failed <= 5) {
      console.log(`FAIL game ${n} at half-move ${bad + 1} (${g.moves[bad]?.san ?? 'missing'}): expected ${positions[bad]}, got ${got[bad]}`);
      console.log(`     warnings: ${JSON.stringify(g.warnings)}\n${pgn.slice(0, 600)}\n`);
    }
  }
  plies += positions.length;
  castles += g.moves.filter((m) => m.san.startsWith('O-O')).length;
});
console.log(`${games.length} random Chess960 games, ${plies} half-moves, ${castles} castles: ` +
  `${games.length - failed} match python-chess, ${failed} differ`);

// a real lichess Chess960 game (anonymised): both sides castle short with the king on d1/d8
{
  const g = parseGame(fixture('lichess960.pgn'));
  const end = g.moves[g.moves.length - 1].after.split(' ')[0];
  const ok = g.moves.length === 101 && !g.warnings.length && end === '8/8/8/1ppPB1k1/2P1PN2/5K2/7P/6R1'
    && g.moves[16].san === 'O-O' && g.moves[16].after.split(' ')[0].endsWith('/1BR2RK1') // 9. O-O: Kg1, Rf1
    && g.moves[21].san === 'O-O' && g.moves[21].after.startsWith('2r2rk1/');            // 11... O-O: Kg8, Rf8
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} lichess Chess960 game: ${g.moves.length} half-moves, ends ${end}`);
}

// castling rights written the X-FEN way (KQkq) or the Shredder way (file letters) mean the same;
// without the kingside right, O-O is refused
{
  const game = (rights) => parseGame('[Variant "Chess960"]\n[SetUp "1"]\n'
    + `[FEN "nbrknqbr/pppppppp/8/8/8/8/PPPPPPPP/NBRKNQBR w ${rights} - 0 1"]\n\n`
    + '1. e4 f6 2. Nb3 Bf7 3. f3 c6 4. d4 Nb6 5. c3 e6 6. Nd3 d6 7. Be3 g6 8. Qf2 Ng7 9. O-O Bc7 10. Nd2 Qe7 11. c4 O-O *');
  for (const [rights, plies] of [['KQkq', 22], ['HChc', 22], ['Hh', 22], ['Kk', 22], ['Qq', 16], ['-', 16]]) {
    const n = game(rights).moves.length;
    if (n !== plies) failed++;
    console.log(`${n === plies ? 'ok  ' : 'FAIL'} castling rights "${rights}": ${n} half-moves (expected ${plies})`);
  }
}

// impossible castling stops the video there instead of making something up
{
  const g = parseGame('[Variant "Chess960"]\n[SetUp "1"]\n[FEN "nbrknqbr/pppppppp/8/8/8/8/PPPPPPPP/NBRKNQBR w KQkq - 0 1"]\n\n1. O-O *');
  const ok = g.moves.length === 0 && /O-O/.test(g.warnings.join(' '));
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} castling through pieces is refused: ${JSON.stringify(g.warnings)}`);
}

// other variants get a clear message
{
  let msg = '';
  try { parseGame('[Variant "Crazyhouse"]\n\n1. e4 *'); } catch (e) { msg = e.message; }
  const ok = /Crazyhouse games aren't supported/.test(msg);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} Crazyhouse is refused with a message`);
}

process.exit(failed ? 1 : 0);
