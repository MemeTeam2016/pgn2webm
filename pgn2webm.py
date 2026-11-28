#!/usr/bin/env python3
"""Convert a chess game (PGN) to a WebM video.

Only the first game in the file is used. Moves advance every second (configurable), with
last-move highlight, check glow, player bars and (when the PGN has [%clk] times) clocks.

Usage:
    python pgn2webm.py game.pgn                  # -> game.webm
    python pgn2webm.py game.pgn -o out_dir       # write into out_dir
    python pgn2webm.py game.pgn --size 1080 --flip --delay 1.5 --board wood4 --pieces maestro
    python pgn2webm.py --list                    # show the boards and piece sets

Requires: python-chess, Pillow, resvg-py, and ffmpeg (on PATH, or `pip install imageio-ffmpeg`).
"""
import argparse
import io
import json
import logging
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import chess
import chess.pgn
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
ASSETS = HERE / "assets.json"

# ---------- look ----------
HIGHLIGHT = (155, 199, 0, 105)   # last-move overlay, same as the web page
BAR_BG = (38, 36, 33)
BAR_FG = (235, 235, 235)
BAR_DIM = (150, 147, 142)
CHECK = (230, 40, 40)
FPS = 30


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def load_assets():
    try:
        return json.loads(ASSETS.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        sys.exit(f"Could not read {ASSETS}: {e}")


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        sys.exit("ffmpeg not found. Install it or run: pip install imageio-ffmpeg")


def load_font(size, bold=False, mono=False):
    if mono:
        candidates = ["consolab.ttf", "DejaVuSansMono-Bold.ttf", "Menlo.ttc", "courbd.ttf"]
    elif bold:
        candidates = ["seguisb.ttf", "segoeuib.ttf", "DejaVuSans-Bold.ttf", "Arial Bold.ttf", "arialbd.ttf"]
    else:
        candidates = ["segoeui.ttf", "DejaVuSans.ttf", "Arial.ttf", "arial.ttf"]
    for name in candidates:
        for path in (name, os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", name)):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                pass
    return ImageFont.load_default()


def render_pieces(piece_dir, sq):
    """Rasterize a set's SVG pieces to RGBA images of size sq x sq.

    Uses resvg, which handles the gradients, CSS and filters these sets use (PyMuPDF drew
    half of them with black "white" pieces).
    """
    try:
        import resvg_py
    except ImportError:
        sys.exit("resvg-py is missing. Run: pip install resvg-py")
    pieces = {}
    for color in "wb":
        for kind in "PNBRQK":
            path = piece_dir / f"{color}{kind}.svg"
            try:
                svg = path.read_text(encoding="utf-8")
                # sizes in mm/pt confuse the scaling; the viewBox alone gives the shape
                for _ in range(2):
                    svg = re.sub(r'(<svg\b[^>]*?)\s(?:width|height)="[^"]*"', r"\1", svg, count=1)
                png = resvg_py.svg_to_bytes(svg_string=svg, width=sq, height=sq)
                pieces[color + kind] = Image.open(io.BytesIO(bytes(png))).convert("RGBA")
            except (OSError, ValueError) as e:
                sys.exit(f"Could not load piece {path}: {e}")
    return pieces


def format_clock(sec):
    if sec is None:
        return ""
    sec = max(0.0, sec)
    h, rem = divmod(int(sec), 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h}:{m:02d}:{s:02d}"
    if sec < 10 and sec % 1:
        return f"{m}:{s:02d}.{int((sec % 1) * 10)}"
    return f"{m}:{s:02d}"


class Renderer:
    def __init__(self, size, flip, white, black, board, piece_dir, show_clocks):
        self.sq = size // 8
        self.board_px = self.sq * 8
        self.bar_h = max(36, round(self.board_px * 0.07)) // 2 * 2
        self.width = self.board_px
        self.height = self.board_px + 2 * self.bar_h
        self.flip = flip
        self.white, self.black = white, black
        self.show_clocks = show_clocks
        self.light, self.dark = hex_rgb(board["light"]), hex_rgb(board["dark"])
        self.texture = None
        if board.get("image"):
            try:
                tex = Image.open(HERE / board["image"]).convert("RGB")
            except OSError as e:
                sys.exit(f"Could not load board texture {board['image']}: {e}")
            self.texture = tex.resize((self.board_px, self.board_px), Image.LANCZOS)
        self.pieces = render_pieces(HERE / "pieces" / piece_dir, self.sq)
        self.font = load_font(round(self.bar_h * 0.42), bold=True)
        self.font_small = load_font(round(self.bar_h * 0.36))
        self.font_clock = load_font(round(self.bar_h * 0.4), mono=True)
        self.coord_font = load_font(max(10, round(self.sq * 0.17)), bold=True)
        self._hl_cache = {}

    # board geometry
    def sq_xy(self, square):
        f, r = chess.square_file(square), chess.square_rank(square)
        if self.flip:
            return (7 - f) * self.sq, r * self.sq
        return f * self.sq, (7 - r) * self.sq

    def _draw_squares(self, highlight=()):
        if self.texture:
            img = self.texture.copy()
        else:
            img = Image.new("RGB", (self.board_px, self.board_px))
            d = ImageDraw.Draw(img)
            for s in chess.SQUARES:
                x, y = self.sq_xy(s)
                light = (chess.square_file(s) + chess.square_rank(s)) % 2 == 1
                d.rectangle([x, y, x + self.sq - 1, y + self.sq - 1], fill=self.light if light else self.dark)
        if highlight:
            overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
            od = ImageDraw.Draw(overlay)
            for s in highlight:
                x, y = self.sq_xy(s)
                od.rectangle([x, y, x + self.sq - 1, y + self.sq - 1], fill=HIGHLIGHT)
            img = Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")
        d = ImageDraw.Draw(img)
        # coordinates: files along the bottom edge, ranks along the left edge
        pad = max(2, self.sq // 20)
        for i in range(8):
            file_idx = 7 - i if self.flip else i
            rank_idx = i if self.flip else 7 - i
            fsq = chess.square(file_idx, 7 if self.flip else 0)  # bottom row
            x, y = self.sq_xy(fsq)
            light = (chess.square_file(fsq) + chess.square_rank(fsq)) % 2 == 1
            d.text((x + self.sq - pad, y + self.sq - pad), chess.FILE_NAMES[file_idx],
                   font=self.coord_font, fill=self.dark if light else self.light, anchor="rd")
            rsq = chess.square(7 if self.flip else 0, rank_idx)
            x, y = self.sq_xy(rsq)
            light = (chess.square_file(rsq) + chess.square_rank(rsq)) % 2 == 1
            d.text((x + pad, y + pad), chess.RANK_NAMES[rank_idx],
                   font=self.coord_font, fill=self.dark if light else self.light, anchor="lt")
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

    def _fit(self, d, text, font, max_w):
        if d.textlength(text, font=font) <= max_w:
            return text
        while len(text) > 1 and d.textlength(text + "…", font=font) > max_w:
            text = text[:-1]
        return text + "…"

    def _bar(self, name, active, text_right, clock):
        bar = Image.new("RGB", (self.width, self.bar_h), BAR_BG)
        d = ImageDraw.Draw(bar)
        cy = self.bar_h // 2
        pad = round(self.bar_h * 0.35)
        dot_r = round(self.bar_h * 0.13)
        d.ellipse([pad, cy - dot_r, pad + 2 * dot_r, cy + dot_r],
                  fill=(120, 200, 90) if active else (80, 78, 74))
        clock_text = format_clock(clock) if self.show_clocks else ""
        clock_w = d.textlength(clock_text, font=self.font_clock) + self.bar_h * 0.4 if clock_text else 0
        right_w = d.textlength(text_right, font=self.font_small) + pad * 2 if text_right else 0
        name_x = pad + 2 * dot_r + pad * 0.7
        max_name = self.width - name_x - pad - right_w - (clock_w + pad * 0.6 if clock_w else 0)
        shown = self._fit(d, name, self.font, max_name)
        d.text((name_x, cy), shown, font=self.font, fill=BAR_FG if active else BAR_DIM, anchor="lm")
        if clock_text:
            x = name_x + d.textlength(shown, font=self.font) + pad * 0.6
            h = round(self.bar_h * 0.62)
            low = clock < 20
            bg = ((195, 58, 50) if low else (232, 230, 227)) if active else (58, 55, 51)
            fg = ((255, 255, 255) if low else (38, 36, 33)) if active else ((232, 138, 132) if low else (189, 186, 181))
            d.rounded_rectangle([x, cy - h / 2, x + clock_w, cy + h / 2], radius=h * 0.22, fill=bg)
            d.text((x + clock_w / 2, cy), clock_text, font=self.font_clock, fill=fg, anchor="mm")
        if text_right:
            d.text((self.width - pad, cy), text_right, font=self.font_small, fill=BAR_FG, anchor="rm")
        return bar

    def frame(self, board, last_move=None, move_label="", result_label="", clocks=None):
        hl = (last_move.from_square, last_move.to_square) if last_move else ()
        if hl not in self._hl_cache:
            self._hl_cache = {hl: self._draw_squares(hl)}  # one move's highlight at a time
        bimg = self._hl_cache[hl].copy()
        if board.is_check():
            ks = board.king(board.turn)
            if ks is not None:
                bimg.paste(self._check_glow(), self.sq_xy(ks), self._check_glow())
        for s, p in board.piece_map().items():
            img = self.pieces[("w" if p.color else "b") + p.symbol().upper()]
            bimg.paste(img, self.sq_xy(s), img)

        clocks = clocks or {}
        top = chess.WHITE if self.flip else chess.BLACK
        over = bool(result_label)
        out = Image.new("RGB", (self.width, self.height), BAR_BG)
        out.paste(self._bar(self.white if top == chess.WHITE else self.black,
                            board.turn == top and not over, result_label, clocks.get(top)), (0, 0))
        out.paste(bimg, (0, self.bar_h))
        out.paste(self._bar(self.black if top == chess.WHITE else self.white,
                            board.turn != top and not over, move_label, clocks.get(not top)),
                  (0, self.bar_h + self.board_px))
        return out


def player_label(headers, color):
    name = headers.get(color, "?")
    if name in ("", "?"):
        name = color
    elo = headers.get(color + "Elo", "")
    return f"{name} ({elo})" if elo and elo not in ("?", "-") else name


# How the game ended (same rules as resultText in pgn.js): the board decides checkmate and
# stalemate, otherwise chess.com's Termination header or lichess's last comment says why.
END_REASONS = [
    (r"checkmate", "by checkmate"), (r"resign", "by resignation"), (r"abandon", "by abandonment"),
    (r"stalemate", "by stalemate"), (r"insufficient", "by insufficient material"),
    (r"repetition", "by repetition"), (r"agree", "by agreement"), (r"50|fifty", "by the 50-move rule"),
    (r"time|flag", "on time"),
]


def result_text(game, board, end_note=""):
    result = game.headers.get("Result", "*").strip()
    who = {"1-0": "White wins", "0-1": "Black wins", "1/2-1/2": "Draw"}.get(result)
    if not who:
        return ""
    score = "½-½" if result == "1/2-1/2" else result
    if board.is_checkmate():
        why = "by checkmate"
    elif board.is_stalemate() and result == "1/2-1/2":
        why = "by stalemate"
    else:
        text = (game.headers.get("Termination", "") + " " + re.sub(r"\[%[^\]]*\]", "", end_note)).lower()
        why = next((w for pat, w in END_REASONS if re.search(pat, text)), "")
        if why == "by checkmate" or (why == "by stalemate" and result != "1/2-1/2"):
            why = ""  # not what the board shows
    return f"{score}  {who} {why}".rstrip()


def starting_clocks(game, nodes):
    """Each side's clock before the first move: TimeControl base, else its first [%clk]."""
    clocks = [n.clock() for n in nodes]
    if not any(c is not None for c in clocks):
        return None
    m = re.fullmatch(r"(\d+)(?:\+\d+(?:\.\d+)?)?", game.headers.get("TimeControl", "").strip())
    if m:
        return {chess.WHITE: float(m.group(1)), chess.BLACK: float(m.group(1))}
    start = {}
    for n, c in zip(nodes, clocks):
        mover = not n.board().turn  # side that just moved
        if c is not None and mover not in start:
            start[mover] = c
    return start


def encode_game(game, out_path, opts, board_cfg, ffmpeg):
    white = player_label(game.headers, "White")
    black = player_label(game.headers, "Black")
    r = Renderer(opts.size, opts.flip, white, black, board_cfg, opts.pieces, not opts.no_clocks)
    board = game.board()
    nodes = list(game.mainline())
    truncated = len(nodes) > MAX_PLIES
    nodes = nodes[:MAX_PLIES]
    clocks = starting_clocks(game, nodes)

    cmd = [ffmpeg, "-y", "-loglevel", "error",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{r.width}x{r.height}", "-r", str(FPS),
           "-i", "-",
           "-c:v", "libvpx-vp9", "-crf", str(opts.crf), "-b:v", "0", "-pix_fmt", "yuv420p",
           "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", "-g", str(FPS * 10),
           "-an", str(out_path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)

    def emit(img, n=1):
        data = img.tobytes()
        for _ in range(n):
            proc.stdin.write(data)

    hold_frames = max(1, round(opts.delay * FPS))
    try:
        emit(r.frame(board, move_label="Start", clocks=dict(clocks) if clocks else None), hold_frames)
        for i, node in enumerate(nodes):
            move = node.move
            prev = board.copy(stack=False)
            san = prev.san(move)
            num = f"{prev.fullmove_number}." if prev.turn == chess.WHITE else f"{prev.fullmove_number}..."
            board.push(move)
            last = i == len(nodes) - 1
            result = result_text(game, board, node.comment) if last and not truncated else ""
            if clocks is not None and node.clock() is not None:
                clocks[prev.turn] = node.clock()
            still = r.frame(board, move, f"{num} {san}", result, dict(clocks) if clocks else None)
            emit(still, hold_frames + (round(opts.end_hold * FPS) if last else 0))
        if not nodes:
            emit(r.frame(board), max(1, round(opts.end_hold * FPS)))
        proc.stdin.close()
    except BrokenPipeError:
        pass  # ffmpeg exited early; its exit code below says why
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg failed for {out_path}")


MAX_PLIES = 1000  # same cap as the web page: the longest real games run to about 600 half-moves


def printable(text):
    """PGN text with control characters removed, so a name can't send escape codes to the terminal."""
    return re.sub(r"[\x00-\x1f\x7f-\x9f]", "", str(text))


def describe_error(game, err):
    """python-chess keeps the moves before a bad one; say in plain words where the video stops."""
    m = re.search(r"(?:illegal|invalid|ambiguous) san: '([^']*)'", str(err))
    if not m:
        return printable(f"{err} (the video shows the moves read before this)")
    nodes = list(game.mainline())
    if not nodes:
        return printable(f"\"{m.group(1)}\" at the first move isn't a legal move, so the video only shows the start")
    last = nodes[-1]
    prev = last.parent.board()
    num = f"{prev.fullmove_number}." if prev.turn == chess.WHITE else f"{prev.fullmove_number}..."
    return printable(f"\"{m.group(1)}\" after {num} {prev.san(last.move)} isn't a legal move, so the video stops there")


def main():
    # player names can hold characters a Windows console can't show; don't crash over them
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    logging.getLogger("chess.pgn").setLevel(logging.CRITICAL)  # we report parse problems ourselves
    assets = load_assets()
    board_ids = [b["id"] for b in assets["boards"]]
    piece_ids = [p["id"] for p in assets["pieces"]]

    ap = argparse.ArgumentParser(description="Convert a chess game (PGN) to a WebM video.")
    ap.add_argument("pgn", nargs="?", help="PGN file (only its first game is used)")
    ap.add_argument("-o", "--out", help="output .webm file or directory (default: next to the PGN)")
    ap.add_argument("--size", type=int, default=1080,
                    help="board size in pixels, 240-2160 (default 1080; video adds player bars)")
    ap.add_argument("--delay", type=float, default=1.0, help="seconds per move (default 1)")
    ap.add_argument("--end-hold", type=float, default=3.0,
                    help="extra seconds to hold the final position (default 3)")
    ap.add_argument("--flip", action="store_true", help="show the board from Black's side")
    ap.add_argument("--board", default="brown", choices=board_ids, metavar="NAME",
                    help="board colours or texture (default brown; see --list)")
    ap.add_argument("--pieces", default="cburnett", choices=piece_ids, metavar="NAME",
                    help="piece set (default cburnett; see --list)")
    ap.add_argument("--no-clocks", action="store_true", help="hide [%%clk] clock times")
    ap.add_argument("--crf", type=int, default=34, help="VP9 quality 0-63, lower = better/larger (default 34)")
    ap.add_argument("--list", action="store_true", help="list boards and piece sets, then exit")
    args = ap.parse_args()

    if args.list:
        print("Boards:", ", ".join(board_ids))
        print("Pieces:")
        for p in assets["pieces"]:
            print(f"  {p['id']:<12} {p['author']} ({p['license']})")
        return
    if not args.pgn:
        ap.error("the PGN file is required")
    if not 240 <= args.size <= 2160:
        ap.error("--size must be between 240 and 2160")
    if not 0.1 <= args.delay <= 60:
        ap.error("--delay must be between 0.1 and 60 seconds")
    if not 0 <= args.end_hold <= 600:
        ap.error("--end-hold must be between 0 and 600 seconds")
    if not 0 <= args.crf <= 63:
        ap.error("--crf must be between 0 and 63")

    src = Path(args.pgn)
    # only the first game is used; a second one is just noted
    try:
        with open(src, encoding="utf-8-sig", errors="replace") as fh:
            game = None
            while (g := chess.pgn.read_game(fh)) is not None:  # skip empty leading junk
                if g.mainline_moves() or any(v not in ("?", "", "*", "????.??.??") for v in g.headers.values()):
                    game = g
                    break
            more = game is not None and chess.pgn.read_headers(fh) is not None
    except OSError as e:
        sys.exit(f"Could not read {src}: {e}")
    if game is None:
        sys.exit("No game found in the PGN.")
    # python-chess plays Crazyhouse, Atomic and so on by their own rules, but the video can't show
    # them properly (pockets, explosions), so only standard chess and Chess960 are made into videos
    if game.board().uci_variant != "chess":
        sys.exit(f"{printable(game.headers.get('Variant', 'Variant'))} games aren't supported; "
                 "only standard chess and Chess960 can be made into videos.")
    if more:
        print("note: this PGN has more than one game, so only the first is used", file=sys.stderr)

    out = Path(args.out) if args.out else src.with_suffix(".webm")
    if out.is_dir() or (args.out and not out.suffix):
        out.mkdir(parents=True, exist_ok=True)
        out = out / f"{src.stem}.webm"
    for err in game.errors:
        print(f"warning: {describe_error(game, err)}", file=sys.stderr)
    n = len(list(game.mainline_moves()))
    if n > MAX_PLIES:
        print(f"warning: the game is extremely long, so the video stops after {MAX_PLIES} half-moves", file=sys.stderr)
    print(f"{printable(game.headers.get('White', '?'))} vs {printable(game.headers.get('Black', '?'))} "
          f"({min(n, MAX_PLIES)} half-moves) -> {out}")
    board_cfg = next(b for b in assets["boards"] if b["id"] == args.board)
    try:
        encode_game(game, out, args, board_cfg, find_ffmpeg())
    except (RuntimeError, OSError, ValueError) as e:
        sys.exit(f"error: {e}")

if __name__ == "__main__":
    main()
