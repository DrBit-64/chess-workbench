"""Pure session transitions except for bounded, read-only chess engine calls."""

import chess

from chess_workbench.schemas.training import Command, Judgement, Mistake, Run, Snapshot, Step
from chess_workbench.services.training.feedback import check_estimate, is_exact
from chess_workbench.services.training.opponent import Reply, Trainer
from chess_workbench.services.training.oracle import sign
from chess_workbench.services.training.sources import invalid


def board_at(source: Snapshot, steps: list[Step] | None = None) -> chess.Board:
    board = chess.Board(source.root)
    for uci in source.history:
        board.push_uci(uci)
    if board.fen(en_passant="fen") != chess.Board(source.fen).fen(en_passant="fen"):
        raise invalid("起始局面与走棋历史不一致。")
    for move in steps or []:
        board.push_uci(move.uci)
    return board


def outcome(board: chess.Board) -> str:
    result = board.outcome()
    if not result:
        return ""
    reason = {
        chess.Termination.CHECKMATE: "将死",
        chess.Termination.STALEMATE: "逼和",
        chess.Termination.INSUFFICIENT_MATERIAL: "子力不足",
        chess.Termination.FIVEFOLD_REPETITION: "五次重复",
        chess.Termination.SEVENTYFIVE_MOVES: "七十五回合",
    }.get(result.termination, "终局")
    return reason + " · " + result.result()


def loss(before: Judgement, after: Judgement, white: bool) -> str:
    if before.estimated or after.estimated or before.value is None or after.value is None:
        return ""
    start = before.value * sign(white)
    end = after.value * sign(white)
    return {(1, 0): "胜转和", (1, -1): "胜转负", (0, -1): "和转负"}.get((start, end), "")


def lines(run: Run) -> list[list[str]]:
    prefix = [s.uci for s in run.steps]
    return [line[len(prefix) :] for line in run.source.lines if line[: len(prefix)] == prefix]


def assisted(run: Run, label: str) -> list[str]:
    return list(dict.fromkeys([*run.assisted, label]))


async def advance(run: Run, cmd: Command, engine: Trainer, online: bool) -> Run:
    if run.result:
        raise invalid("本轮已结束。")
    opt = run.options
    scripted = opt.mode == "line"
    board = board_at(run.source, run.steps)
    player = opt.side == "w"
    mine = board.turn == player
    action = cmd.action
    if action == "finish":
        result = outcome(board) if not scripted else ""
        return run.model_copy(update=dict(result=result or "提前结束", pending=False))
    if action == "source":
        return run.model_copy(update=dict(revealed=True, assisted=assisted(run, "原文或答案")))
    if action == "claim" and mine and board.can_claim_draw():
        return run.model_copy(update=dict(result="申和 · 1/2-1/2"))
    if action in ("retry", "undo"):
        cut = next((i for i in range(len(run.steps) - 1, -1, -1) if run.steps[i].by == "我"), None)
        if cut is None or (action == "retry" and not run.pending):
            raise invalid("没有可以退回的着法。")
        return run.model_copy(
            update=dict(
                steps=run.steps[:cut],
                discarded=[*run.discarded, run.steps],
                pending=False,
                assisted=assisted(run, "悔棋"),
                hint="",
                revealed=False,
            )
        )
    if action == "continue" and run.pending and not scripted:
        return run.model_copy(update=dict(pending=False, result=outcome(board)))
    if action == "standard" and not mine:
        return run.model_copy(update=dict(standard=True))
    if action == "hint":
        if run.pending:
            board.pop()
        elif not mine:
            raise invalid("请等待对手应招。")
        if scripted:
            valid = lines(run.model_copy(update={"steps": run.steps[:-1]}) if run.pending else run)
            moves = list(dict.fromkeys(line[0] for line in valid if line))
            label = "谱中着法"
        else:
            probe = await engine.oracle.probe(board, online, moves=True)
            moves = probe.safe(board.turn)
            label = probe.verdict.source
            if not moves:
                moves = [(await engine.stockfish(board, opt.budget))[0]]
                label = "Stockfish 估计"
        hints = "、".join(board.san(chess.Move.from_uci(m)) for m in moves)
        return run.model_copy(
            update=dict(hint=f"{label} · {hints}", assisted=assisted(run, "提示"))
        )
    if run.pending or action != ("move" if mine else "reply"):
        raise invalid("当前不能走棋，请检查回合。")
    before = run.steps[-1].verdict if run.steps else run.initial
    if (
        not mine
        and not scripted
        and before.claim
        and (before.value is None or before.value * sign(board.turn) <= 0)
    ):
        return run.model_copy(update=dict(result="对方申和 · 1/2-1/2"))
    if mine:
        reply = Reply(cmd.uci or "", "我")
    elif scripted:
        reply = Reply(lines(run)[0][0], "原谱")
    else:
        reply = await engine.reply(
            board, opt.model_copy(update={"opponent": "stockfish"}) if run.standard else opt, online
        )
    try:
        move = board.parse_uci(reply.uci)
        if not move:
            raise ValueError
    except ValueError as exc:
        raise invalid("这个局面不能走这步。") from exc
    san = board.san(move)
    fen = board.fen(en_passant="fen")
    board.push(move)
    verdict = Judgement() if scripted else await engine.judge(board, online)
    error = ""
    result = outcome(board)
    if scripted:
        valid = [line for line in lines(run) if line and line[0] == reply.uci]
        if not valid:
            error = "不在答案中"
        elif any(len(line) == 1 for line in valid):
            result = "按谱完成"
    elif mine and is_exact(before) and is_exact(verdict):
        error = loss(before, verdict, player)
    elif mine:
        checked, verdict, error = await check_estimate(engine, board, before, verdict)
        if checked is not before:
            if run.steps:
                previous = run.steps[-1].model_copy(update={"verdict": checked})
                run = run.model_copy(update={"steps": [*run.steps[:-1], previous]})
            else:
                run = run.model_copy(update={"initial": checked})
    step = Step(
        uci=reply.uci,
        san=san,
        fen=board.fen(en_passant="fen"),
        verdict=verdict,
        by=reply.by,
        notice=reply.notice,
        error=error,
        risks=reply.risks,
    )
    errors = run.errors
    if error:
        errors = [*errors, Mistake(ply=len(run.steps) + 1, san=san, fen=fen, reason=error)]
    pending = bool(error and (scripted or opt.feedback == "instant"))
    return run.model_copy(
        update=dict(
            steps=[*run.steps, step],
            errors=errors,
            pending=pending,
            result="" if pending else result,
            hint="",
        )
    )
