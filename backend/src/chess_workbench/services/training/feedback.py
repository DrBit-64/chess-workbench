"""Practice feedback from exact outcomes or comparable Stockfish scores."""

import asyncio
from math import tanh

import chess

from chess_workbench.schemas.training import Judgement
from chess_workbench.services import ServiceError
from chess_workbench.services.training.opponent import Trainer
from chess_workbench.services.training.oracle import sign

MISTAKE = "失误（Stockfish 估计）"
BLUNDER = "大失误（Stockfish 估计）"


def is_exact(score: Judgement) -> bool:
    return not score.estimated and score.value is not None


def estimated_loss(before: Judgement, after: Judgement, white: bool) -> str:
    """Lichess Advice.scala and scalachess eval.scala, from the mover's side."""
    side = sign(white)
    if before.score_cp is not None and after.score_cp is not None:
        # Winning chances range from -1 to +1. A drop of .20 means 10 percentage points.
        def chances(cp: int) -> float:
            return tanh(0.00368208 * cp / 2)

        drop = side * (chances(before.score_cp) - chances(after.score_cp))
        if drop >= 0.30:
            return BLUNDER
        return MISTAKE if drop >= 0.20 else ""

    # Losing a forced mate and allowing one have their own thresholds. Merely
    # taking longer to mate, or getting mated sooner, does not count.
    if before.score_cp is not None and (after.mate or 0) * side < 0:
        cushion = -before.score_cp * side
    elif (before.mate or 0) * side > 0 and after.score_cp is not None:
        cushion = after.score_cp * side
    elif (before.mate or 0) * side > 0 and (after.mate or 0) * side < 0:
        return BLUNDER
    else:
        return ""
    if cushion > 999:
        return ""
    return MISTAKE if cushion > 700 else BLUNDER


async def check_estimate(
    engine: Trainer, board: chess.Board, before: Judgement, after: Judgement
) -> tuple[Judgement, Judgement, str]:
    """The board includes the student's move. Never downgrade a proven outcome."""
    white = not board.turn
    if (is_exact(after) and after.value == sign(white)) or (
        is_exact(before) and before.value == -sign(white)
    ):
        return before, after, ""
    if not engine.settings.stockfish_path.is_file():
        return before, after, ""
    # Usually both quick scores already exist. Also check old attempts without
    # a baseline and captures crossing the tablebase boundary.
    if (
        before.estimated
        and after.estimated
        and (before.score_cp is not None or before.mate is not None)
        and not estimated_loss(before, after, white)
    ):
        return before, after, ""

    async def confirm(position: chess.Board, score: Judgement) -> Judgement | None:
        if is_exact(score) and score.value == 0:
            # Includes terminal draws, for which UCI has no move to analyze.
            return Judgement(score_cp=0)
        try:
            _, checked = await engine.stockfish(position, 800)
        except ServiceError:
            return None
        return checked.model_copy(update={"claim": score.claim})

    prior = board.copy(stack=1)
    prior.pop()
    left, right = await asyncio.gather(confirm(prior, before), confirm(board, after))
    if left is None or right is None:
        # An unavailable estimate must not interrupt a legal move.
        return before, after, ""
    return (
        before if is_exact(before) else left,
        after if is_exact(after) else right,
        estimated_loss(left, right, white),
    )
