"""Read only imported mainline identity. A rescan never reschedules a review."""

import re
from typing import Any
from uuid import UUID, uuid4

import chess
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from chess_workbench.config import Settings
from chess_workbench.schemas.training import Finding, Progress, ScanFilter
from chess_workbench.services.jobs import JobService
from chess_workbench.services.training.catalog import prefs
from chess_workbench.services.training.opponent import Trainer
from chess_workbench.services.training.oracle import sign
from chess_workbench.services.training.sources import game_source, invalid, store
from chess_workbench.services.worker import JobHandler
from chess_workbench.store.database import Database
from chess_workbench.store.models import PersonalGame, PersonalGameNode, TrainingScan


async def enqueue(db: AsyncSession, profile: ScanFilter, game_id: UUID | None = None) -> Progress:
    if not profile.username.strip() and profile.side == "auto":
        raise invalid("请填写本人账号或指定执色。")
    if profile.start and profile.end and profile.start > profile.end:
        raise invalid("起始日期应早于结束日期。")
    key = uuid4()
    progress = Progress(status="queued")
    db.add(TrainingScan(id=key, progress=progress.model_dump()))
    await JobService(db).enqueue(
        kind="endgame_scan",
        payload={
            "id": str(key),
            "filter": profile.model_dump(mode="json"),
            "game": str(game_id) if game_id else None,
        },
        idempotency_key=str(key),
    )
    return progress


async def after_import(db: AsyncSession, game: PersonalGame) -> None:
    settings = await prefs(db)
    profile = settings.profile
    if (
        settings.incremental
        and profile.username.strip()
        and matches(game, profile)
        and player(game, profile) is not None
    ):
        await enqueue(db, profile, game.id)


def player(game: PersonalGame, profile: ScanFilter) -> bool | None:
    username = profile.username.strip().casefold()
    if not username:
        return None if profile.side == "auto" else profile.side == "w"
    white = game.white.casefold() == username
    black = game.black.casefold() == username
    if white == black or (profile.side != "auto" and (profile.side == "w") != white):
        return None
    return white


def matches(game: PersonalGame, profile: ScanFilter) -> bool:
    if profile.platform and game.platform != profile.platform:
        return False
    if profile.clock and game.time_control != profile.clock:
        return False
    if profile.start or profile.end:
        date = game.order_at.date() if game.order_at else None
        if (
            not date
            or (profile.start and profile.start > date)
            or (profile.end and profile.end < date)
        ):
            return False
    return True


async def inspect_game(
    trainer: Trainer,
    nodes: list[PersonalGameNode],
    white: bool,
    online: bool,
    estimate: bool,
    result: str,
    counts: dict[str, int],
) -> list[tuple[UUID, Finding]]:
    found = []
    if not nodes:
        return []
    board = chess.Board(nodes[0].fen)
    for node in nodes[1:]:
        if not node.uci:
            break
        if board.turn != white or chess.popcount(board.occupied) > (12 if estimate else 7):
            board.push_uci(node.uci)
            continue
        counts["positions"] += 1
        before = await trainer.judge(board, online, estimate=estimate, background=True)
        board.push_uci(node.uci)
        after = await trainer.judge(board, online, estimate=estimate, background=True)
        if before.value is None or after.value is None or before.estimated != after.estimated:
            counts["unknown"] += 1
            continue
        if (before.value - after.value) * sign(white) > 0:
            clock = re.search(r"\[%clk\s+([^\]]+)\]", node.comment)
            found.append(
                (
                    node.id,
                    Finding(
                        before=before.value * sign(white),
                        after=after.value * sign(white),
                        estimated=before.estimated,
                        side="w" if white else "b",
                        clock=clock[1] if clock else "",
                        result=result,
                        ply=node.ply,
                    ),
                )
            )
    return found


async def persist(
    session: AsyncSession, key: UUID, progress: Progress, found: list[tuple[UUID, Finding]]
) -> None:
    row = await session.get(TrainingScan, key)
    if row:
        row.progress = progress.model_dump()
    for node_id, finding in found:
        node = await session.get(PersonalGameNode, node_id)
        if (
            node
            and node.parent_id
            and (parent := await session.get(PersonalGameNode, node.parent_id))
        ):
            entry = await store(session, await game_source(session, parent, node))
            if not entry.finding or entry.finding["estimated"] or not finding.estimated:
                entry.finding = finding.model_dump()


def scan_handler(trainer: Trainer) -> JobHandler:
    async def process(
        database: Database, settings: Settings, payload: dict[str, Any]
    ) -> dict[str, Any]:
        profile = ScanFilter.model_validate(payload["filter"])
        key = UUID(payload["id"])
        counts = dict(scanned=0, positions=0, unknown=0, unidentified=0, found=0, total=0)

        async def report(
            status: str, found: list[tuple[UUID, Finding]], error: str = ""
        ) -> Progress:
            progress = Progress.model_validate(dict(counts, status=status, error=error))
            await database.run_write(lambda db: persist(db, key, progress, found))
            return progress

        try:
            async with database.session() as db:
                query = (
                    select(PersonalGame)
                    .where(PersonalGame.archived_at.is_(None))
                    .options(
                        defer(PersonalGame.original_pgn),
                        defer(PersonalGame.headers),
                        defer(PersonalGame.summary),
                    )
                )
                if payload.get("game"):
                    query = query.where(PersonalGame.id == UUID(payload["game"]))
                games = [g for g in await db.scalars(query) if matches(g, profile)]
            counts["total"] = len(games)
            await report("running", [])
            for game in games:
                white = player(game, profile)
                if white is None:
                    counts["unidentified"] += 1
                    continue
                async with database.session() as db:
                    online = (await prefs(db)).online
                    nodes = list(
                        await db.scalars(
                            select(PersonalGameNode)
                            .where(
                                PersonalGameNode.game_id == game.id,
                                PersonalGameNode.is_mainline.is_(True),
                            )
                            .order_by(PersonalGameNode.ply)
                        )
                    )
                found = await inspect_game(
                    trainer, nodes, white, online, profile.estimate, game.result, counts
                )
                counts["scanned"] += 1
                counts["found"] += len(found)
                if found or counts["scanned"] % 5 == 0:
                    await report("running", found)
            return (await report("succeeded", [])).model_dump()
        except Exception:
            await report("failed", [], "扫描中断，可重试。已保存的发现不会重复。")
            raise

    return process
