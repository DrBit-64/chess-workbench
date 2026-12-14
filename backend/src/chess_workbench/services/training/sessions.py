"""Do engine work off the write path. Compare both attempt and review versions."""

from uuid import UUID, uuid4

import fsrs
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from chess_workbench.schemas.domain import OccurrenceMoveCreate
from chess_workbench.schemas.notebook_tree import NotebookRecordMove
from chess_workbench.schemas.training import (
    Attempt,
    Command,
    History,
    Options,
    Prepare,
    Receipt,
    Run,
    Snapshot,
)
from chess_workbench.services.content import ContentService
from chess_workbench.services.notebook_tree import record_move
from chess_workbench.services.personal_games import check_notebook_version
from chess_workbench.services.training.opponent import Trainer
from chess_workbench.services.training.oracle import sign
from chess_workbench.services.training.play import advance, board_at, outcome
from chess_workbench.services.training.sources import availability, invalid, required
from chess_workbench.store.database import Database
from chess_workbench.store.models import (
    CourseOccurrence,
    MoveEdge,
    TrainingAttempt,
    TrainingCard,
    TrainingItem,
    utc_now,
)


def history(row: TrainingAttempt) -> History:
    run = Run.model_validate(row.state)
    return History(
        id=row.id,
        updated_at=row.updated_at,
        title=run.source.title,
        fen=run.source.fen,
        result=run.result,
        rating=run.rating,
        moves=len(run.steps),
    )


async def view(db: AsyncSession, row: TrainingAttempt) -> Attempt:
    run = Run.model_validate(row.state)
    available, source_version = await availability(db, run.source)
    return Attempt(
        id=row.id,
        version=row.version,
        item_id=row.item_id,
        state=run,
        updated_at=row.updated_at,
        available=available,
        source_version=source_version,
    )


async def schedule(
    db: AsyncSession, item: UUID, opt: Options, *, create: bool
) -> TrainingCard | None:
    key = f"{item}/{opt.mode}/{opt.side}/{opt.goal}"
    card = await db.scalar(
        select(TrainingCard).where(TrainingCard.identity == key).with_for_update()
    )
    if not card and create:
        state = fsrs.Card(card_id=uuid4().int >> 80)
        card = TrainingCard(
            item_id=item,
            identity=key,
            due=state.due,
            schedule=state.to_json(),
            options=opt.model_dump(),
        )
        db.add(card)
        await db.flush()
    return card


async def prepare(database: Database, engine: Trainer, online: bool, req: Prepare) -> Receipt:
    async with database.session() as db:
        item = await required(db, TrainingItem, req.item_id)
        source = Snapshot.model_validate(item.source)
    opt = req.options
    scripted = opt.mode == "line"
    board = board_at(source)
    if scripted and (not source.lines or opt.side != source.fen.split()[1]):
        raise invalid("按谱练习需有已录制的答案，并执先走一方。")
    initial = await engine.judge(board, online, estimate=req.action == "start" and not scripted)
    if (
        not scripted
        and opt.goal != "free"
        and not initial.estimated
        and initial.value is not None
        and (initial.value * sign(opt.side == "w") < (1 if opt.goal == "win" else 0))
    ):
        raise invalid("当前理论结果不支持这个目标，请换边或选择自由续弈。")

    async def write(session: AsyncSession) -> Receipt:
        selected = await required(session, TrainingItem, item.id)
        # An unreviewed discovery stays in its own inbox until the user opts in.
        if not selected.finding or req.action != "start":
            selected.collected = True
        if req.action == "collect":
            return Receipt()
        card = await schedule(session, item.id, opt, create=req.action == "enroll")
        if req.action == "enroll":
            assert card
            return Receipt(due=card.due)
        if req.attempt_id and (prior := await session.get(TrainingAttempt, req.attempt_id)):
            if prior.item_id != item.id:
                raise invalid("训练标识冲突。")
            return Receipt(attempt_id=prior.id)
        state = Run(source=source, options=opt, initial=initial, result=outcome(board))
        attempt = TrainingAttempt(
            id=req.attempt_id or uuid4(),
            item_id=item.id,
            state=state.model_dump(mode="json"),
            finished=bool(state.result),
            card_version=card.version if card else 0,
        )
        session.add(attempt)
        await session.flush()
        return Receipt(attempt_id=attempt.id)

    return await database.run_write(write)


async def grade(db: AsyncSession, row: TrainingAttempt, run: Run, cmd: Command) -> Run:
    if not run.result or not cmd.rating or run.rating:
        raise invalid("请先结束训练，每轮只能评分一次。")
    item = await required(db, TrainingItem, row.item_id)
    item.collected = True
    card = await schedule(db, row.item_id, run.options, create=False)
    check_notebook_version(card.version if card else 0, row.card_version)
    if not card:
        card = await schedule(db, row.item_id, run.options, create=True)
        assert card
    scheduler = fsrs.Scheduler(enable_fuzzing=False)
    next_card, log = scheduler.review_card(
        fsrs.Card.from_json(card.schedule), fsrs.Rating(cmd.rating), utc_now()
    )
    card.schedule = next_card.to_json()
    card.due = next_card.due
    card.options = run.options.model_dump()
    row.review_log = log.to_json()
    return run.model_copy(update={"next_due": card.due, "rating": cmd.rating})


async def append_course_line(db: AsyncSession, node: UUID, run: Run) -> UUID:
    """Follow existing occurrences (including annotated moves), append only missing children."""
    content = ContentService(db)
    for step in run.steps:
        existing = await db.scalar(
            select(CourseOccurrence.id)
            .join(MoveEdge, CourseOccurrence.inbound_move_edge_id == MoveEdge.id)
            .where(
                CourseOccurrence.parent_id == node,
                CourseOccurrence.archived_at.is_(None),
                MoveEdge.uci == step.uci,
            )
            .order_by(CourseOccurrence.sort_order)
            .limit(1)
        )
        if existing:
            node = existing
            continue
        last = await db.scalar(
            select(CourseOccurrence.sort_order)
            .where(CourseOccurrence.parent_id == node)
            .order_by(CourseOccurrence.sort_order.desc())
            .limit(1)
        )
        created = await content.create_move_occurrence(
            OccurrenceMoveCreate(
                parent_occurrence_id=node,
                uci=step.uci,
                sort_order=last + 1 if last is not None else 0,
            )
        )
        node = created.id
    return node


async def save(db: AsyncSession, run: Run, cmd: Command) -> Run:
    s = run.source
    if not run.result or not (cmd.source_version and run.steps) or run.saved:
        raise invalid("无法写回此来源，请导出 PGN。")
    available, version = await availability(db, s)
    if not available or not version:
        raise invalid("原谱不可写，请导出 PGN。")
    check_notebook_version(version, cmd.source_version)
    if s.occurrence:
        return run.model_copy(update={"saved": await append_course_line(db, s.occurrence, run)})
    if not s.game or not s.node:
        raise invalid("无可写来源，请导出 PGN。")
    node = s.node
    for step in run.steps:
        change = await record_move(
            db, s.game, NotebookRecordMove(parent_id=node, uci=step.uci, expected_version=version)
        )
        node, version = change.selected_id, change.game_version
    return run.model_copy(update={"saved": node})


async def command(
    database: Database, engine: Trainer, online: bool, key: UUID, cmd: Command
) -> Attempt:
    async with database.session() as db:
        original = await required(db, TrainingAttempt, key)
        before = Run.model_validate(original.state)
        if cmd.action == "grade" and before.rating and before.rating == cmd.rating:
            return await view(db, original)
        check_notebook_version(original.version, cmd.expected_version)
    transition = before
    if cmd.action not in ("grade", "save"):
        transition = await advance(before, cmd, engine, online)

    async def write(session: AsyncSession) -> Attempt:
        row = await required(session, TrainingAttempt, key)
        if cmd.action == "grade" and row.review_log and row.state["rating"] == cmd.rating:
            return await view(session, row)
        check_notebook_version(row.version, cmd.expected_version)
        run = transition
        if cmd.action == "grade":
            run = await grade(session, row, run, cmd)
        if cmd.action == "save":
            run = await save(session, run, cmd)
        row.state = run.model_dump(mode="json")
        row.finished = bool(run.result)
        await session.flush()
        return await view(session, row)

    return await database.run_write(write)
