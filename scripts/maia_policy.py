"""JSON-lines CPU inference worker, run only in the optional Maia virtual environment."""

import json
import sys

import chess
import torch
from maia3.dataset import get_historical_tokens, get_legal_moves_mask, tokenize_board
from maia3.uci import load_model, parse_args
from maia3.utils import get_all_possible_moves, mirror_move


def main() -> None:
    torch.set_num_threads(2)
    config = parse_args()
    model = load_model(config)
    indices = {move: i for i, move in enumerate(get_all_possible_moves())}
    for line in sys.stdin:
        batch = json.loads(line)
        boards = [chess.Board(history[-1]) for history in batch["positions"]]
        features = torch.stack(
            [
                get_historical_tokens(
                    [tokenize_board(chess.Board(fen)) for fen in history[-config.history :]],
                    config,
                    0,
                    0,
                    0,
                    0,
                )
                for history in batch["positions"]
            ]
        )
        elo = torch.full((len(boards),), batch["elo"], dtype=torch.long)
        with torch.inference_mode():
            logits, _, _ = model(features, elo, elo)
            masks = torch.stack([get_legal_moves_mask(board, indices) for board in boards])
            policy = logits.float().masked_fill(~masks, float("-inf")).softmax(-1)
        answers = []
        for board, probs in zip(boards, policy, strict=True):
            answers.append(
                {
                    move.uci(): probs[
                        indices[move.uci() if board.turn else mirror_move(move.uci())]
                    ].item()
                    for move in board.legal_moves
                }
            )
        print(json.dumps(answers, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
