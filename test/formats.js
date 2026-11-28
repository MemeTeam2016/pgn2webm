// Regression tests for real export formats (chess.com, lichess) and how games end.
//   node test/formats.js
import { readFileSync } from 'node:fs';
import { Chess } from '../vendor/chess.js';
import { splitGames, parseGame, resultText, formatClock, firstGame, MAX_PLIES } from '../pgn.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
let failed = 0;
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     expected ${JSON.stringify(expected)}\n     got      ${JSON.stringify(actual)}`}`);
};

function read(text) {
  const games = splitGames(text);
  const g = parseGame(games[0], 0);
  const board = new Chess(g.startFen);
  for (const m of g.moves) board.move({ from: m.from, to: m.to, promotion: m.promotion });
  return { games, g, board, result: resultText(g.headers, board, g.endNote) };
}

// chess.com: comments wrap across lines, carry [%timestamp], clocks have tenths, no increment in TimeControl
{
  const { games, g, board, result } = read(fixture('chesscom.pgn'));
  check('chess.com: one game', games.length, 1);
  check('chess.com: no warnings', g.warnings, []);
  check('chess.com: all 53 half-moves', g.moves.length, 53);
  check('chess.com: final position', board.fen(), 'r5k1/ppp3p1/5q1R/4n3/2P5/2N3Q1/PP6/K6R b - - 0 27');
  check('chess.com: start clocks from TimeControl "180"', g.clocks.start, { w: 180, b: 180 });
  check('chess.com: every move has a clock', g.clocks.after.filter((c) => c == null).length, 0);
  check('chess.com: tenths kept', g.clocks.after.slice(0, 2), [179.4, 178.7]);
  check('chess.com: clock wrapped across lines', g.clocks.after[7], 175.5); // 4... Be7 {[%clk\n0:02:55.5]...}
  check('chess.com: ending from Termination', result, '1-0  White wins by resignation');
}

// lichess: two comments in a row after a move, game ends in checkmate
{
  const { g, board, result } = read(fixture('lichess.pgn'));
  check('lichess: no warnings', g.warnings, []);
  check('lichess: all 78 half-moves', g.moves.length, 78);
  check('lichess: ends in checkmate', board.isCheckmate(), true);
  check('lichess: start clocks from "180+0"', g.clocks.start, { w: 180, b: 180 });
  check('lichess: clock after the double comment', formatClock(g.clocks.after[1]), '3:00');
  check('lichess: ending', result, '0-1  Black wins by checkmate');
}

// endings described different ways
const game = (headers, moves, tail = '') =>
  `${Object.entries(headers).map(([k, v]) => `[${k} "${v}"]`).join('\n')}\n\n${moves} ${tail} ${headers.Result}\n`;
const ending = (headers, moves, tail) => read(game(headers, moves, tail)).result;

check('lichess resignation comment',
  ending({ Result: '1-0', Termination: 'Normal' }, '1. e4 e5 2. Nf3 Nc6', '{ Black resigns. }'),
  '1-0  White wins by resignation');
check('lichess time forfeit',
  ending({ Result: '0-1', Termination: 'Time forfeit' }, '1. e4 e5'), '0-1  Black wins on time');
check('chess.com won on time',
  ending({ Result: '1-0', Termination: 'Someone won on time' }, '1. d4 d5'), '1-0  White wins on time');
check('chess.com timeout vs insufficient material is a draw by material, not "on time"',
  ending({ Result: '1/2-1/2', Termination: 'Game drawn by timeout vs insufficient material' }, '1. e4 e5'),
  '½-½  Draw by insufficient material');
check('chess.com repetition',
  ending({ Result: '1/2-1/2', Termination: 'Game drawn by repetition' }, '1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8'),
  '½-½  Draw by repetition');
check('draw by agreement',
  ending({ Result: '1/2-1/2', Termination: 'Game drawn by agreement' }, '1. e4 e5'), '½-½  Draw by agreement');
check('checkmate on the board wins over a vague header',
  ending({ Result: '0-1', Termination: 'Normal' }, '1. f3 e5 2. g4 Qh4#'), '0-1  Black wins by checkmate');
check('stalemate on the board',
  ending({ Result: '1/2-1/2', SetUp: '1', FEN: '7k/4Q3/6K1/8/8/8/8/8 w - - 0 1' }, '1. Qf7'),
  '½-½  Draw by stalemate');
check('Termination claiming checkmate when the board isn\'t mate is ignored',
  ending({ Result: '1-0', Termination: 'White won by checkmate' }, '1. e4 e5'), '1-0  White wins');
check('no reason given', ending({ Result: '1-0' }, '1. e4 e5'), '1-0  White wins');
check('unfinished game shows nothing', ending({ Result: '*' }, '1. e4 e5'), '');

// en passant, both colours: the captured pawn must leave the board
{
  const { g, board } = read('[White "A"]\n[Black "B"]\n\n1. e4 a5 2. e5 a4 3. b4 axb3 4. axb3 d5 5. exd6 cxd6 *');
  check('en passant: all 10 half-moves', g.moves.length, 10);
  check('en passant: flagged on both captures', g.moves.filter((m) => m.flags.includes('e')).map((m) => m.san), ['axb3', 'exd6']);
  const after = (n) => { const b = new Chess(g.startFen); g.moves.slice(0, n).forEach((m) => b.move(m.san)); return b; };
  check('en passant: 3...axb3 removes the b4 pawn', [after(6).get('b4') ?? null, after(6).get('b3')?.color], [null, 'b']);
  check('en passant: 5.exd6 removes the d5 pawn', [after(9).get('d5') ?? null, after(9).get('d6')?.color], [null, 'w']);
  check('en passant: final position', board.fen(), 'rnbqkbnr/1p2pppp/3p4/8/8/1P6/2PP1PPP/RNBQKBNR w KQkq - 0 6');
}

// promotion to every piece, with captures and checks, from a FEN start
{
  const { g, board } = read('[White "A"]\n[Black "B"]\n[SetUp "1"]\n[FEN "r3k3/1PP3P1/8/8/8/8/1p4p1/R3K3 w - - 0 1"]\n\n'
    + '1. bxa8=Q+ Kd7 2. g8=N bxa1=Q+ 3. Kd2 g1=R 4. c8=B+ Kd6 5. Qd5+ Kxd5 *');
  check('promotion: pieces chosen', g.moves.filter((m) => m.promotion).map((m) => `${m.san}:${m.color}${m.promotion}`),
    ['bxa8=Q+:wq', 'g8=N:wn', 'bxa1=Q+:bq', 'g1=R:br', 'c8=B+:wb']);
  check('promotion: final position', board.fen(), '2B3N1/8/8/3k4/8/8/3K4/q5r1 w - - 0 6');
}

// absurdly long games are cut at MAX_PLIES quickly, and don't claim the game's result
{
  const long = `[Result "1-0"]\n\n${'1. Nf3 Nf6 2. Ng1 Ng8 '.repeat(5000)} 1-0`; // 20,000 half-moves, ~110 KB
  const t0 = performance.now();
  const g = parseGame(long);
  const ms = performance.now() - t0;
  check('long game: cut at MAX_PLIES', [g.moves.length, g.truncated], [MAX_PLIES, true]);
  check('long game: says so', /extremely long/.test(g.warnings.join(' ')), true);
  check('long game: read quickly (under 2 s)', ms < 2000, true);
  check('normal game: not truncated', read(fixture('lichess.pgn')).g.truncated, false);
}

// only the first game is used
{
  const one = '[White "A"]\n[Black "B"]\n\n1. e4 e5 *';
  const two = `${one}\n\n[White "C"]\n[Black "D"]\n\n1. d4 d5 *`;
  check('first game: single game, nothing more', firstGame(one).more, false);
  check('first game: second game is noticed', firstGame(two).more, true);
  check('first game: only the first is returned', parseGame(firstGame(two).text).headers.White, 'A');
  check('first game: stray text before the headers is skipped',
    parseGame(firstGame(`some note\nhttps://example.com\n\n${one}`).text).moves.length, 2);
  check('first game: header-less moves still work', parseGame(firstGame('1. e4 e5 2. Nf3').text).moves.length, 3);
  check('first game: blank input', firstGame('  \n ').text, '');
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
