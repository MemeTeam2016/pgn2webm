# PGN → WebM

Turn chess games (PGN) into WebM videos: one move per second, a smooth slide for each move,
last-move highlight, a red glow on a king in check, and player name bars.

## Use it online

**<https://memeteam2016.github.io/pgn2webm/>**

Paste a PGN (or open / drop a `.pgn` file), pick the options and press **Make video**.
Everything runs in your browser; nothing is uploaded. A PGN with several games gives one video per game.

- **Board size**: 480, 720 (recommended) or 1080 px. At 720 px a game takes roughly 20 KB per second of video (a 40-move game is about 1.6 MB).
- **Seconds per move**, **hold on the final position**, **theme**, **view from Black's side**, **slide pieces**.

Videos are encoded with WebCodecs (VP9), so they're made much faster than real time in Chrome, Edge,
Firefox 130+ and recent Safari. Browsers without WebCodecs fall back to recording in real time.

## Command line (Python)

`pgn2webm.py` does the same thing offline with ffmpeg.

```
pip install chess pillow pymupdf imageio-ffmpeg
python pgn2webm.py game.pgn                 # -> game.webm
python pgn2webm.py games.pgn -o videos      # one file per game
python pgn2webm.py game.pgn --size 1080 --flip --delay 1.5
```

Options: `--size`, `--delay`, `--end-hold`, `--flip`, `--no-animate`, `--crf` (lower = better quality, bigger file).
`imageio-ffmpeg` is only needed if ffmpeg isn't already on your PATH.

## Run the web page locally

ES modules don't load from `file://`, so serve the folder:

```
python -m http.server 8000
```

then open <http://localhost:8000>.

## Credits

- Pieces: Colin M. L. Burnett's set (GPLv2+ / CC BY-SA 3.0), taken from
  [chessground](https://github.com/lichess-org/chessground) (GPL-3.0).
- [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause) for PGN parsing.
- [webm-muxer](https://github.com/Vanilagy/webm-muxer) (MIT) for writing the WebM file.

License texts are in [`licenses/`](licenses).
