# PGN → WebM

Turn chess games (PGN) into WebM videos: one move per second, last-move highlight, a red glow on a
king in check, player name bars, and the players' clocks when the PGN has them.

## Use it online

**<https://memeteam2016.github.io/pgn2webm/>**

Paste a PGN (or open / drop a `.pgn` file), pick the options and press **Make video**.
Everything runs in your browser; nothing is uploaded. One game per video: if a PGN holds several games,
only the first is used (and the page says so).

- **Board**: 10 flat colour schemes and 18 textures (wood, marble, metal, …).
- **Pieces**: 28 sets. Hover a set to see its author and licence.
- **Show clocks**: uses the `[%clk]` times that lichess and chess.com put in their PGN exports.
- **How the game ended** is shown on the final frame, e.g. "1-0 White wins by resignation", "on time",
  "by checkmate" or "Draw by repetition", from the final position, chess.com's `Termination` header
  or lichess's closing comment.
- **Board size**: 480, 720 or 1080 px (default). At 1080 px on a flat board, a game takes about
  22–27 KB per half-move (a 40-move game is about 2 MB); 720 px is about a third smaller. Textured boards make files roughly 1.5–1.7× bigger.
- **Seconds per move**, **hold on the final position**, **view from Black's side**.

Your choices are remembered in the browser.

Standard chess and **Chess960** are supported (lichess and chess.com exports, castling rights
written either as `KQkq` or as rook files); other variants such as Crazyhouse or Atomic get a clear
message instead of a wrong video.

Damaged or unusual PGNs don't stop the page: if a move is illegal or the text is broken, the video
keeps every legal move up to that point and the page says where it stopped.

Videos are encoded with WebCodecs (VP9), so they're made much faster than real time in Chrome, Edge,
Firefox 130+ and recent Safari. Browsers without WebCodecs fall back to recording in real time.
Videos are a constant 30 fps, so they play in VLC and other desktop players as well as in browsers.

## Privacy and security

- The page never uploads anything: the PGN is read and the video made inside your browser, and it
  loads no outside scripts, fonts, trackers or analytics. A Content-Security-Policy enforces that.
- PGNs are treated as untrusted: names and comments are only ever drawn as text, damaged or hostile
  files are fuzz-tested, and games stop after 1,000 half-moves so a giant file can't freeze the page.
- The Python script strips control characters from anything it prints, so a PGN can't send escape
  codes to your terminal, and runs ffmpeg without a shell.

## Command line (Python)

`pgn2webm.py` does the same thing offline with ffmpeg.

```
pip install chess pillow resvg-py imageio-ffmpeg
python pgn2webm.py game.pgn                 # -> game.webm (first game in the file)
python pgn2webm.py game.pgn -o videos       # -> videos/game.webm
python pgn2webm.py game.pgn --size 1080 --flip --delay 1.5 --board wood4 --pieces maestro
python pgn2webm.py --list                   # boards and piece sets
```

Options: `--size`, `--delay`, `--end-hold`, `--flip`, `--board`, `--pieces`, `--no-clocks`,
`--crf` (lower = better quality, bigger file). `imageio-ffmpeg` is only needed if ffmpeg isn't
already on your PATH.

## Run the web page locally

ES modules don't load from `file://`, so serve the folder:

```
python -m http.server 8000
```

then open <http://localhost:8000>.

## Tests

`npm test` runs all three test files. `test/chess960.js` replays 150 random Chess960 games made by
python-chess (`python test/gen960.py` regenerates them) and checks the page's reader agrees after
every move, including every awkward castling case. `test/formats.js` checks real chess.com and lichess exports
(anonymised, in `test/fixtures/`): every move, the final position, every clock and how the game
ended. `test/fuzz.js [iterations] [seed]` damages PGNs at random (deleted characters,
lines and tokens, stray brackets, truncation) and checks the PGN reader never crashes or hangs, and
only ever keeps legal moves.

## Credits

Piece sets and board textures come from [lichess](https://github.com/lichess-org/lila), by their
authors; lichess's full list is in [`licenses/lichess-assets-COPYING.md`](licenses/lichess-assets-COPYING.md).
Alpha and the sets under CC BY-NC-SA 4.0 may not be used commercially.

| Pieces | Author | Licence |
|---|---|---|
| Cburnett | Colin M. L. Burnett | GPLv2+ |
| Merida | Armando Hernandez Marroquin | GPLv2+ |
| Alpha | Eric Bentzen | Free for personal non-commercial use |
| California | Jerry S. | CC BY-NC-SA 4.0 |
| Maestro | sadsnake1 | CC BY-NC-SA 4.0 |
| Staunty | sadsnake1 | CC BY-NC-SA 4.0 |
| Cardinal | sadsnake1 | CC BY-NC-SA 4.0 |
| Fresca | sadsnake1 | CC BY-NC-SA 4.0 |
| Tatiana | sadsnake1 | CC BY-NC-SA 4.0 |
| Gioco | sadsnake1 | CC BY-NC-SA 4.0 |
| Dubrovny | sadsnake1 | CC BY-NC-SA 4.0 |
| IC pieces | sadsnake1 | CC BY-NC-SA 4.0 |
| Chessnut | Alexis Luengas | Apache 2.0 |
| Fantasy | Maurizio Monge | MIT |
| Spatial | Maurizio Monge | MIT |
| Celtic | Maurizio Monge | MIT |
| Cooke | fejfar | CC BY-NC-SA 4.0 |
| Pirouetti | pirouetti | AGPLv3+ |
| MPChess | Maxime Chupin | GPLv3+ |
| Papercut | Nikolay Anzarov | CC BY 4.0 |
| Totoy | Kosal Sen | CC BY 4.0 |
| Kiwen-suwi | neverRare | CC BY 4.0 |
| Anarcandy | caderek | CC BY-NC-SA 4.0 |
| Caliente | avi | CC BY-NC-SA 4.0 |
| Shapes | flugsio | CC BY-SA 4.0 |
| Letter | usolando | AGPLv3+ |
| Pixel | therealqtpi | AGPLv3+ |
| RhosGFX | RhosGFX | CC0 1.0 |

- Board textures (Wood, Wood 2, Wood 3, Wood 4, Maple, Maple 2, Olive, Marble, Blue marble, Grey, Metal, Leather, Canvas, Green plastic, Blue 2, Blue 3, Pink pyramid, Purple diagonal): the lila authors and pirouetti, AGPLv3+.
- Flat colour schemes (Brown, Blue, Green, Tournament, Purple, IC, Gray, Sand, Slate, Rose): plain colours, no licence needed.
- [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause) for PGN parsing.
- [webm-muxer](https://github.com/Vanilagy/webm-muxer) (MIT) for writing the WebM file.

License texts are in [`licenses/`](licenses).
