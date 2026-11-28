"""Generate random Chess960 games with python-chess for test/chess960.js.

Each game starts from a random Chess960 position and plays random legal moves, castling whenever
it can, so every castling case comes up: king already on g1/c1, rook already on f1/d1, king and
rook swapping places, rights lost after a rook or king moves, castling with check.
Writes test/fixtures/chess960-random.json: [{pgn, positions: [board FEN after each half-move]}].

    python test/gen960.py [games] [seed]
"""
import json
import random
import sys
from pathlib import Path

import chess
import chess.pgn

n_games = int(sys.argv[1]) if len(sys.argv) > 1 else 150
rng = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 960)
out = []
castles = 0
for _ in range(n_games):
    board = chess.Board.from_chess960_pos(rng.randrange(960))
    game = chess.pgn.Game()
    game.setup(board)
    game.headers["Variant"] = "Chess960"
    node = game
    positions = []
    for _ in range(rng.randrange(20, 90)):
        legal = list(board.legal_moves)
        if not legal:
            break
        castling = [m for m in legal if board.is_castling(m)]
        move = rng.choice(castling) if castling and rng.random() < 0.8 else rng.choice(legal)
        castles += board.is_castling(move)
        node = node.add_variation(move)
        board.push(move)
        positions.append(board.board_fen())
    out.append({"pgn": str(game), "positions": positions})

path = Path(__file__).parent / "fixtures" / "chess960-random.json"
path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
print(f"{len(out)} games, {sum(len(g['positions']) for g in out)} half-moves, {castles} castles -> {path}")
