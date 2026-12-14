"""One student decision of lookahead, with a separate exact outcome constraint."""

import asyncio
import json
import math
import random
from dataclasses import dataclass, field
from time import monotonic

import chess

from chess_workbench.config import PROJECT_ROOT, Settings
from chess_workbench.schemas.engine import EngineParameters
from chess_workbench.schemas.training import Judgement, Options
from chess_workbench.services import ServiceError
from chess_workbench.services.training.oracle import Oracle, Probe, child, sign, terminal
from chess_workbench.services.uci import EngineError, UciEngine

type Policy = dict[str, float]


class PolicyEngine:
    """At most one resident CPU model. Discard the pipe on cancellation or timeout."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.process: asyncio.subprocess.Process | None = None
        self.name = ""
        self.lock = asyncio.Lock()

    def has_weights(self, model: str) -> bool:
        return (self.settings.maia_path / (model + ".pt")).is_file()

    def installed(self, model: str) -> bool:
        return self.settings.maia_python.is_file() and self.has_weights(model)

    async def close(self) -> None:
        process, self.process = self.process, None
        if process:
            if process.returncode is None:
                process.kill()
            await process.wait()

    async def policies(self, positions: list[chess.Board], options: Options) -> list[Policy]:
        if not self.installed(options.model):
            raise ValueError("Maia-3 未安装")
        histories = []
        for b in positions:
            copy = b.copy(stack=7)
            history = [copy.fen()]
            while copy.move_stack:
                copy.pop()
                history.append(copy.fen())
            histories.append(history[::-1])
        async with self.lock:
            cold = (
                not self.process
                or self.process.returncode is not None
                or self.name != options.model
            )
            if cold:
                await self.close()
                self.name = options.model
                self.process = await asyncio.create_subprocess_exec(
                    str(self.settings.maia_python),
                    str(PROJECT_ROOT / "scripts/maia_policy.py"),
                    "--model",
                    options.model,
                    "--checkpoint",
                    str(self.settings.maia_path / (options.model + ".pt")),
                    "--device",
                    "cpu",
                    "--local-files-only",
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    limit=1024 * 1024,
                )
            process = self.process
            assert process and process.stdin and process.stdout
            try:
                async with asyncio.timeout(40 if cold else options.budget / 1000):
                    process.stdin.write(
                        json.dumps({"positions": histories, "elo": options.elo}).encode() + b"\n"
                    )
                    await process.stdin.drain()
                    policies: list[Policy] = json.loads(await process.stdout.readline())
                    for b, p in zip(positions, policies, strict=True):
                        if set(p) != {m.uci() for m in b.legal_moves} or not math.isclose(
                            sum(p.values()), 1, abs_tol=1e-5
                        ):
                            raise ValueError("模型未覆盖所有合法着")
                    return policies
            except BaseException:
                await self.close()
                raise


@dataclass
class Reply:
    uci: str
    by: str
    notice: str = ""
    risks: Policy = field(default_factory=dict)


def risk(
    student: bool, baseline: int, answers: dict[str, Judgement], policy: Policy
) -> float | None:
    if (
        not policy
        or policy.keys() != answers.keys()
        or any(v.value is None or v.estimated for v in answers.values())
    ):
        return None
    return sum(
        p
        for m, p in policy.items()
        if (value := answers[m].value) is not None and (value - baseline) * sign(student) < 0
    )


class Trainer:
    def __init__(self, settings: Settings):
        self.oracle = Oracle(settings.syzygy_path)
        self.model = PolicyEngine(settings)
        self.settings = settings
        self.uci = UciEngine(
            settings.stockfish_path,
            max_threads=settings.engine_max_threads,
            max_hash_mb=settings.engine_max_hash_mb,
            max_time_ms=settings.engine_max_time_ms,
        )

    async def stockfish(self, board: chess.Board, budget: int) -> tuple[str, Judgement]:
        try:
            answer = await self.uci.analyze(
                board.fen(en_passant="fen"),
                EngineParameters(
                    multipv=1,
                    hash_mb=min(self.settings.engine_max_hash_mb, 64),
                    movetime_ms=min(budget, self.settings.engine_max_time_ms),
                ),
            )
            line = answer.lines[0]
            value = None
            if line.mate is not None:
                value = sign(line.mate > 0)
            elif line.score_cp is not None:
                value = (
                    sign(line.score_cp > 0)
                    if abs(line.score_cp) >= 250
                    else (0 if abs(line.score_cp) <= 60 else None)
                )
            return line.uci[0], Judgement(
                value=value,
                source="Stockfish",
                estimated=True,
                score_cp=line.score_cp,
                mate=line.mate,
            )
        except (EngineError, IndexError, OSError, TimeoutError) as exc:
            raise ServiceError(
                "engine_unavailable", 503, "Stockfish 暂不可用，请安装或重试。"
            ) from exc

    async def judge(
        self, board: chess.Board, online: bool, estimate: bool = True, background: bool = False
    ) -> Judgement:
        v = (await self.oracle.probe(board, online, background=background)).verdict
        if v.value is None and estimate and self.settings.stockfish_path.is_file():
            try:
                _, approx = await self.stockfish(board, 150)
                return approx.model_copy(update={"claim": v.claim})
            except ServiceError:
                pass
        return v

    async def reply(self, board: chess.Board, opt: Options, online: bool) -> Reply:
        notice = ""
        if opt.opponent == "maia":
            try:
                policy = (await self.model.policies([board], opt))[0]
                move = random.choices(list(policy), weights=list(policy.values()), k=1)[0]
                return Reply(move, "Maia-3")
            except (ValueError, OSError, TimeoutError):
                notice = "Maia-3 缺失或超时，改用标准引擎"
        if opt.opponent == "resist":
            probe = await self.oracle.probe(board, online, moves=True)
            safe = probe.safe(board.turn)
            if safe:
                return await self.defend(board, opt, online, probe, safe)
            notice = "没有完整可靠的表库判定，改用标准引擎"
        try:
            uci, _ = await self.stockfish(board, opt.budget)
            return Reply(uci, "Stockfish", notice)
        except ServiceError:
            probe = await self.oracle.probe(board, online, moves=True)
            safe = probe.safe(board.turn)
            if not safe:
                raise
            return Reply(safe[0], "表库", "引擎不可用，按表库应招")

    async def defend(
        self, board: chess.Board, opt: Options, online: bool, probe: Probe, safe: list[str]
    ) -> Reply:
        positions = {m: child(board, m) for m in safe}
        winning = probe.verdict.value == sign(board.turn)

        def priority(m: str) -> tuple[bool, int]:
            b = positions[m]
            distance = (
                0 if b.halfmove_clock == 0 or b.is_checkmate() else probe.distances.get(m, 0) + 1
            )
            return not b.is_repetition(2), -distance if winning else distance

        # Rotate equal defenses only after preserving the theoretical outcome.
        random.shuffle(safe)
        best = max(safe, key=priority)
        if winning or len(safe) == 1:
            return Reply(best, "表库")
        active = [m for m in safe if not terminal(positions[m])]
        if not active:
            return Reply(best, "表库")
        try:
            policies = await self.model.policies([positions[m] for m in active], opt)
        except (ValueError, OSError, TimeoutError):
            return Reply(best, "表库", "Maia-3 缺失、加载失败或超时，仅使用保值着法")
        deadline = monotonic() + opt.budget / 1000
        risks: Policy = {}
        for m, p in zip(active, policies, strict=True):
            b = positions[m]
            try:
                async with asyncio.timeout_at(deadline):
                    answers = await self.oracle.probe(b, online, moves=True)
            except TimeoutError:
                break
            baseline = probe.moves[m].value
            if (
                baseline is not None
                and (score := risk(b.turn, baseline, answers.moves, p)) is not None
            ):
                risks[m] = score
        if not risks:
            return Reply(best, "表库", "应手覆盖不足，仅按表库应招")
        near = [m for m in risks if risks[m] >= max(risks.values()) - 1e-5]
        selected = max(near, key=priority)
        return Reply(
            selected, "顽强防守", "仅比较了部分候选" if len(risks) < len(active) else "", risks
        )
