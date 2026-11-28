#!/usr/bin/env python3
"""Convert chess PGN files to WebM videos.

Each game in the PGN becomes its own .webm. Moves advance every second (configurable),
with a short slide animation, last-move highlight, check glow and player bars.

Usage:
    python pgn2webm.py game.pgn                  # -> game.webm (or game_1.webm, game_2.webm, ...)
    python pgn2webm.py games.pgn -o out_dir      # write into out_dir
    python pgn2webm.py game.pgn --size 1080 --flip --delay 1.5

Requires: python-chess, Pillow, pymupdf, and ffmpeg (on PATH, or `pip install imageio-ffmpeg`).
"""
import argparse
import io
import os
import shutil
import subprocess
import sys
from pathlib import Path

import chess
import chess.pgn
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
PIECE_DIR = HERE / "pieces"

# ---------- look ----------
LIGHT = (240, 217, 181)
DARK = (181, 136, 99)
HL_LIGHT = (205, 210, 106)   # last-move highlight on light squares
HL_DARK = (170, 162, 58)     # last-move highlight on dark squares
BAR_BG = (38, 36, 33)
BAR_FG = (235, 235, 235)
BAR_DIM = (150, 147, 142)
CHECK = (230, 40, 40)

FPS = 30
ANIM_SECONDS = 0.22


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        sys.exit("ffmpeg not found. Install it or run: pip install imageio-ffmpeg")


def load_font(size, bold=False):
    candidates = (
        ["seguisb.ttf", "segoeuib.ttf", "DejaVuSans-Bold.ttf", "Arial Bold.ttf", "arialbd.ttf"]
        if bold else
        ["segoeui.ttf", "DejaVuSans.ttf", "Arial.ttf", "arial.ttf"]
    )
    for name in candidates:
        for path in (name, os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", name)):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                pass
    return ImageFont.load_default()


def render_pieces(sq):
    """Rasterize the SVG pieces to RGBA images of size sq x sq."""
    import pymupdf
    pieces = {}
    for color in "wb":
        for kind in "PNBRQK":
            data = (PIECE_DIR / f"{color}{kind}.svg").read_bytes()
            doc = pymupdf.open(stream=data, filetype="svg")
            page = doc[0]
            # render at 2x then downscale for clean anti-aliasing
            scale = 2 * sq / page.rect.width
            pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=True)
            img = Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGBA")
            pieces[color + kind] = img.resize((sq, sq), Image.LANCZOS)
    return pieces


class Renderer:
    def __init__(self, size, flip, white, black):
        self.sq = size // 8
        self.board_px = self.sq * 8
        self.bar_h = max(36, round(self.board_px * 0.07)) // 2 * 2
        self.width = self.board_px
        self.height = self.board_px + 2 * self.bar_h
        self.flip = flip
        self.white, self.black = white, black
        self.pieces = render_pieces(self.sq)
        self.font = load_font(round(self.bar_h * 0.42), bold=True)
        self.font_small = load_font(round(self.bar_h * 0.36))
        self.coord_font = load_font(max(10, round(self.sq * 0.17)), bold=True)
        self._base = self._draw_squares()
        self._hl_cache = {}

    # board geometry
    def sq_xy(self, square):
        f, r = chess.square_file(square), chess.square_rank(square)
        if self.flip:
            f, r = 7 - f, r
            return f * self.sq, r * self.sq
        return f * self.sq, (7 - r) * self.sq

    def _draw_squares(self, highlight=()):
        img = Image.new("RGB", (self.board_px, self.board_px))
        d = ImageDraw.Draw(img)
        for s in chess.SQUARES:
            x, y = self.sq_xy(s)
            light = (chess.square_file(s) + chess.square_rank(s)) % 2 == 1
            col = (HL_LIGHT if light else HL_DARK) if s in highlight else (LIGHT if light else DARK)
            d.rectangle([x, y, x + self.sq - 1, y + self.sq - 1], fill=col)
        # coordinates: files along the bottom edge, ranks along the left edge
        pad = max(2, self.sq // 20)
        for i in range(8):
            file_idx = 7 - i if self.flip else i
            rank_idx = i if self.flip else 7 - i
            fsq = chess.square(file_idx, 7 if self.flip else 0)  # bottom row
            x, y = self.sq_xy(fsq)
            light = (chess.square_file(fsq) + chess.square_rank(fsq)) % 2 == 1
            d.text((x + self.sq - pad, y + self.sq - pad), chess.FILE_NAMES[file_idx],
                   font=self.coord_font, fill=DARK if light else LIGHT, anchor="rd")
            rsq = chess.square(7 if self.flip else 0, rank_idx)
            x, y = self.sq_xy(rsq)
            light = (chess.square_file(rsq) + chess.square_rank(rsq)) % 2 == 1
            d.text((x + pad, y + pad), chess.RANK_NAMES[rank_idx],
                   font=self.coord_font, fill=DARK if light else LIGHT, anchor="lt")
        return img

    def _check_glow(self):
        if not hasattr(self, "_glow"):
            s = self.sq
            # radial gradient: solid red in the middle fading out toward the square's edge
            c = (s - 1) / 2
            alpha = Image.new("L", (s, s))
            alpha.putdata([
                max(0, min(255, round(255 * (1 - (((x - c) ** 2 + (y - c) ** 2) ** 0.5 / (s * 0.5)) ** 1.6) * 1.15)))
                for y in range(s) for x in range(s)
            ])
            g = Image.new("RGBA", (s, s), CHECK + (0,))
            g.putalpha(alpha)
            self._glow = g
        return self._glow

    def _bar(self, name, active, text_right):
        bar = Image.new("RGB", (self.width, self.bar_h), BAR_BG)
        d = ImageDraw.Draw(bar)
        cy = self.bar_h // 2
        pad = round(self.bar_h * 0.35)
        dot_r = round(self.bar_h * 0.13)
        d.ellipse([pad, cy - dot_r, pad + 2 * dot_r, cy + dot_r],
                  fill=(120, 200, 90) if active else (80, 78, 74))
        d.text((pad + 2 * dot_r + pad // 1.5, cy), name, font=self.font,
               fill=BAR_FG if active else BAR_DIM, anchor="lm")
        if text_right:
            d.text((self.width - pad, cy), text_right, font=self.font_small, fill=BAR_FG, anchor="rm")
        return bar

    def frame(self, board, last_move=None, moving=None, t=1.0, move_label="", result_label=""):
        """Render one frame.

        board      -- position to show (after the move if animating)
        moving     -- (piece_key, from_sq, to_sq) piece to draw sliding; hidden on to_sq meanwhile
        t          -- animation progress 0..1
        """
        hl = (last_move.from_square, last_move.to_square) if last_move else ()
        if hl not in self._hl_cache:
            self._hl_cache = {hl: self._draw_squares(hl)}  # one move's highlight at a time
        bimg = self._hl_cache[hl].copy() if hl else self._base.copy()
        if board.is_check():
            ks = board.king(board.turn)
            if ks is not None:
                bimg.paste(self._check_glow(), self.sq_xy(ks), self._check_glow())
        hidden = moving[2] if moving and t < 1 else None
        for s, p in board.piece_map().items():
            if s == hidden:
                continue
            key = ("w" if p.color else "b") + p.symbol().upper()
            img = self.pieces[key]
            bimg.paste(img, self.sq_xy(s), img)
        if moving and t < 1:
            key, fs, ts = moving
            (x0, y0), (x1, y1) = self.sq_xy(fs), self.sq_xy(ts)
            e = 1 - (1 - t) ** 3  # ease-out cubic
            x, y = round(x0 + (x1 - x0) * e), round(y0 + (y1 - y0) * e)
            img = self.pieces[key]
            bimg.paste(img, (x, y), img)

        top_white = self.flip
        turn = board.turn
        over = bool(result_label)
        top_name = self.white if top_white else self.black
        bot_name = self.black if top_white else self.white
        top_active = (turn == chess.WHITE) == top_white and not over
        bot_active = (turn == chess.WHITE) != top_white and not over

        out = Image.new("RGB", (self.width, self.height), BAR_BG)
        out.paste(self._bar(top_name, top_active, result_label), (0, 0))
        out.paste(bimg, (0, self.bar_h))
        out.paste(self._bar(bot_name, bot_active, move_label), (0, self.bar_h + self.board_px))
        return out


def player_label(headers, color):
    name = headers.get(color, "?")
    if name in ("", "?"):
        name = color
    elo = headers.get(color + "Elo", "")
    return f"{name} ({elo})" if elo and elo not in ("?", "-") else name


RESULT_TEXT = {"1-0": "1-0  White wins", "0-1": "0-1  Black wins", "1/2-1/2": "½-½  Draw"}


def encode_game(game, out_path, size, delay, end_hold, flip, animate, ffmpeg, crf):
    white = player_label(game.headers, "White")
    black = player_label(game.headers, "Black")
    r = Renderer(size, flip, white, black)
    board = game.board()

    cmd = [ffmpeg, "-y", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{r.width}x{r.height}", "-r", str(FPS),
           "-i", "-",
           "-c:v", "libvpx-vp9", "-crf", str(crf), "-b:v", "0", "-pix_fmt", "yuv420p",
           "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", "-g", str(FPS * 10),
           "-an", str(out_path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)

    def emit(img, n=1):
        data = img.tobytes()
        for _ in range(n):
            proc.stdin.write(data)

    hold_frames = max(1, round(delay * FPS))
    anim_frames = round(ANIM_SECONDS * FPS) if animate else 0

    emit(r.frame(board, move_label="Start"), hold_frames)

    nodes = list(game.mainline())
    for i, node in enumerate(nodes):
        move = node.move
        prev = board.copy(stack=False)
        san = prev.san(move)
        num = f"{prev.fullmove_number}." if prev.turn == chess.WHITE else f"{prev.fullmove_number}..."
        label = f"{num} {san}"
        piece = prev.piece_at(move.from_square)
        key = ("w" if piece.color else "b") + piece.symbol().upper()
        board.push(move)
        if move.promotion:
            key = key[0] + "P"  # slide the pawn, then show the promoted piece
        last = i == len(nodes) - 1
        result = RESULT_TEXT.get(game.headers.get("Result", "*"), "") if last else ""

        for f in range(anim_frames):
            t = (f + 1) / (anim_frames + 1)
            emit(r.frame(board, move, (key, move.from_square, move.to_square), t, label))
        still = r.frame(board, move, move_label=label, result_label=result)
        emit(still, max(1, hold_frames - anim_frames) + (round(end_hold * FPS) if last else 0))

    if not nodes:
        emit(r.frame(board), round(end_hold * FPS))

    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg failed for {out_path}")


def main():
    ap = argparse.ArgumentParser(description="Convert chess PGN games to WebM videos.")
    ap.add_argument("pgn", help="PGN file (may contain several games)")
    ap.add_argument("-o", "--out", help="output .webm file (single game) or directory")
    ap.add_argument("--size", type=int, default=720,
                    help="board size in pixels (default 720; video adds player bars)")
    ap.add_argument("--delay", type=float, default=1.0, help="seconds per move (default 1)")
    ap.add_argument("--end-hold", type=float, default=3.0,
                    help="extra seconds to hold the final position (default 3)")
    ap.add_argument("--flip", action="store_true", help="show the board from Black's side")
    ap.add_argument("--no-animate", action="store_true", help="jump pieces instead of sliding")
    ap.add_argument("--crf", type=int, default=34, help="VP9 quality, lower = better/larger (default 34)")
    args = ap.parse_args()

    ffmpeg = find_ffmpeg()
    src = Path(args.pgn)
    games = []
    with open(src, encoding="utf-8-sig", errors="replace") as fh:
        while (g := chess.pgn.read_game(fh)) is not None:
            games.append(g)
    if not games:
        sys.exit("No games found in PGN.")

    out = Path(args.out) if args.out else None
    if out and (len(games) > 1 or out.is_dir() or not out.suffix):
        out.mkdir(parents=True, exist_ok=True)
    for i, g in enumerate(games, 1):
        if out and out.suffix and len(games) == 1:
            path = out
        else:
            stem = src.stem if len(games) == 1 else f"{src.stem}_{i}"
            path = (out if out else src.parent) / f"{stem}.webm"
        for err in g.errors:
            print(f"warning (game {i}): {err}", file=sys.stderr)
        print(f"[{i}/{len(games)}] {g.headers.get('White', '?')} vs {g.headers.get('Black', '?')} -> {path}")
        encode_game(g, path, args.size, args.delay, args.end_hold, args.flip,
                    not args.no_animate, ffmpeg, args.crf)


if __name__ == "__main__":
    main()
