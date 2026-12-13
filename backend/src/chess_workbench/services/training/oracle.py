"""All outcomes exposed by this module use White's perspective. No PV truncation."""

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from time import monotonic
from typing import Any

import chess
import chess.syzygy
import httpx

from chess_workbench.schemas.training import Judgement


def child(board: chess.Board, uci: str) -> chess.Board:
    result = board.copy()
    result.push_uci(uci)
    return result


def sign(turn: bool) -> int:
    return 1 if turn else -1


def claimable(board: chess.Board) -> bool:
    return (board.halfmove_clock >= 99 and board.can_claim_fifty_moves()) or (
        len(board.move_stack) >= 7 and board.can_claim_threefold_repetition()
    )


def terminal(board: chess.Board) -> Judgement | None:
    result = board.outcome()
    if result is None:
        return None
    return Judgement(value=0 if result.winner is None else sign(result.winner), source="规则")


def adjudicate(
    board: chess.Board, wdl: int | None, dtz: int | None, source: str, *, precise: bool = False
) -> Judgement:
    end = terminal(board)
    if end:
        return end
    claim = claimable(board)
    if wdl is None:
        return Judgement(claim=claim)
    value = 0 if abs(wdl) < 2 else sign(wdl > 0)
    if value < 0 and claim:
        value = 0
    if value and board.halfmove_clock and not (value > 0 and dtz == 1):
        if dtz is None:
            return Judgement(claim=claim)
        # DTZ may be rounded by one ply at the 50-move boundary.
        distance = abs(dtz) + board.halfmove_clock
        if not precise and distance == 100 and abs(dtz) > 1:
            return Judgement(claim=claim)
        if distance > 100:
            value = 0
    return Judgement(value=value * sign(board.turn), source=source, claim=claim)


@dataclass
class Probe:
    verdict: Judgement
    moves: dict[str, Judgement]
    distances: dict[str, int]

    def safe(self, turn: bool) -> list[str]:
        target = self.verdict.value
        known = [v.value for v in self.moves.values() if v.value is not None]
        if target is None:
            if not known or len(known) != len(self.moves):
                return []
            target = (max if turn else min)(known)
        return [m for m, v in self.moves.items() if v.value == target]


CATEGORIES = {"win": 2, "loss": -2, "cursed-win": 1, "blessed-loss": -1, "draw": 0}


def online_probe(board: chess.Board, data: dict[str, Any]) -> Probe:
    def read(position: chess.Board, row: dict[str, Any]) -> Judgement:
        exact = row.get("precise_dtz")
        return adjudicate(
            position,
            CATEGORIES.get(row["category"]),
            exact if exact is not None else row.get("dtz"),
            "在线表库",
            precise=exact is not None,
        )

    rows = {entry["uci"]: entry for entry in data["moves"]}
    moves = {}
    distances = {}
    for move in board.legal_moves:
        uci = move.uci()
        after = child(board, uci)
        moves[uci] = read(after, rows[uci]) if uci in rows else terminal(after) or Judgement()
        distances[uci] = abs(rows.get(uci, {}).get("dtz") or 0)
    return Probe(read(board, data), moves, distances)


class Oracle:
    def __init__(self, path: Path):
        self.path = path
        self.lock = asyncio.Lock()
        self.cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self.retry_at = 0.0
        self.interactive = 0

    def local(self, board: chess.Board, all_moves: bool) -> Probe:
        def lookup(b: chess.Board) -> tuple[Judgement, int]:
            end = terminal(b)
            if end:
                return end, 0
            wdl = tables.get_wdl(b)
            dtz = tables.get_dtz(b) if wdl else None
            return adjudicate(b, wdl, dtz, "本地表库"), abs(dtz or 0)

        with chess.syzygy.open_tablebase(str(self.path)) as tables:
            result, _ = lookup(board)
            moves = {}
            distances = {}
            if all_moves:
                for move in board.legal_moves:
                    uci = move.uci()
                    moves[uci], distances[uci] = lookup(child(board, uci))
            return Probe(result, moves, distances)

    async def remote(self, fen: str, background: bool) -> dict[str, Any] | None:
        if background and self.interactive:
            await asyncio.sleep(0.1)
        async with self.lock:
            if fen in self.cache:
                return self.cache[fen]
            if monotonic() < self.retry_at or (background and self.interactive):
                return None
            async with asyncio.timeout(8), httpx.AsyncClient(timeout=7) as client:
                res = await client.get(
                    "https://tablebase.lichess.ovh/standard", params={"fen": fen}
                )
            if res.status_code == 429:
                self.retry_at = monotonic() + 60
                return None
            res.raise_for_status()
            data: dict[str, Any] = res.json()
            if data.get("category") not in CATEGORIES:
                return None
            self.cache[fen] = data
            if len(self.cache) > 2048:
                self.cache.popitem(last=False)
            return data

    async def probe(
        self, board: chess.Board, online: bool, *, moves: bool = False, background: bool = False
    ) -> Probe:
        end = terminal(board)
        fallback = Probe(end or Judgement(claim=claimable(board)), {}, {})
        count = chess.popcount(board.occupied)
        if end or count > 7 or board.castling_rights:
            return fallback
        if self.path.is_dir():
            try:
                fallback = await asyncio.to_thread(self.local, board, moves)
                if fallback.verdict.value is not None and all(
                    v.value is not None for v in fallback.moves.values()
                ):
                    return fallback
            except (KeyError, OSError, ValueError, IndexError):
                pass
        if not online or count < 6:
            return fallback
        if not background:
            self.interactive += 1
        try:
            data = await self.remote(board.fen(en_passant="fen"), background)
            if data:
                return online_probe(board, data)
        except (httpx.HTTPError, TimeoutError, KeyError, ValueError, TypeError, AttributeError):
            pass
        finally:
            if not background:
                self.interactive -= 1
        return fallback
