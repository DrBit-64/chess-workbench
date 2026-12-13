"""Resolve source occurrences once. Keep full clocks and ancestry outside the graph key."""

import csv
import hashlib
import re
from uuid import UUID

import chess
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from chess_workbench.domain import PositionError, PositionState
from chess_workbench.schemas.training import Imported, ImportRows, Item, NewSource, Snapshot
from chess_workbench.services import ServiceError
from chess_workbench.store.graph_repository import get_or_create_position
from chess_workbench.store.models import (
    Course,
    CourseContentBlock,
    CourseContentBlockCitation,
    CourseModule,
    CourseOccurrence,
    KnowledgeNote,
    KnowledgeNoteCitation,
    MoveEdge,
    NotebookPractice,
    PdfAsset,
    PersonalBookmark,
    PersonalBookmarkTag,
    PersonalGame,
    PersonalGameNode,
    PgnOccurrenceAnnotation,
    SourceSpan,
    TrainingItem,
)


def invalid(message: str) -> ServiceError:
    return ServiceError("validation_error", 422, message)


async def required[T](db: AsyncSession, model: type[T], key: UUID | None) -> T:
    row = await db.get(model, key) if key else None
    if not row:
        raise ServiceError("not_found", 404, "找不到对应的记录，可能已删除。")
    return row


async def game_source(
    db: AsyncSession, node: PersonalGameNode, original: PersonalGameNode | None = None
) -> Snapshot:
    game = await required(db, PersonalGame, node.game_id)
    cursor = node
    moves = []
    while cursor.parent_id and cursor.uci:
        moves.append(cursor.uci)
        cursor = await required(db, PersonalGameNode, cursor.parent_id)
    target = original or node
    return Snapshot(
        kind="game",
        game=game.id,
        node=node.id,
        original=original.id if original else None,
        san=target.san or "" if original else "",
        title=f"{game.white} — {game.black} · {game.date}",
        root=cursor.fen,
        history=moves[::-1],
        fen=node.fen,
        note="\n".join(filter(None, [target.starting_comment, target.comment, target.note])),
    )


async def book_source(db: AsyncSession, ref: UUID | None) -> Snapshot:
    node = await required(db, CourseOccurrence, ref)
    course = await required(db, Course, node.course_id)
    module = await db.get(CourseModule, node.module_id) if node.module_id else None
    cursor = node
    moves = []
    while cursor.parent_id:
        edge = await required(db, MoveEdge, cursor.inbound_move_edge_id)
        moves.append(edge.uci)
        cursor = await required(db, CourseOccurrence, cursor.parent_id)
    annotation = await db.get(PgnOccurrenceAnnotation, node.id)
    notes = [annotation.starting_comment, annotation.comment] if annotation else []
    linked = (
        await db.scalars(
            select(KnowledgeNote).where(
                KnowledgeNote.occurrence_id == node.id, KnowledgeNote.archived_at.is_(None)
            )
        )
    ).all()
    # Opening-explorer references carry the text and citations on the source note.
    rendered = list(
        await db.scalars(
            select(KnowledgeNote)
            .where(
                KnowledgeNote.id.in_([n.source_note_id or n.id for n in linked]),
                KnowledgeNote.archived_at.is_(None),
            )
            .order_by(KnowledgeNote.created_at)
        )
    )
    notes.extend(n.markdown for n in rendered if n.markdown)
    cited = select(KnowledgeNoteCitation.source_span_id).where(
        KnowledgeNoteCitation.knowledge_note_id.in_([n.id for n in rendered])
    )
    chapter = (
        select(CourseContentBlockCitation.source_span_id)
        .join(CourseContentBlock)
        .where(
            CourseContentBlock.module_id == node.module_id,
            CourseContentBlock.archived_at.is_(None),
        )
    )
    pages: list[str] = []
    span_ids = []
    for raw in node.context.get("source_span_ids", []) or []:
        try:
            span_ids.append(UUID(str(raw)))
        except ValueError:
            continue
    direct = select(SourceSpan.id).where(SourceSpan.id.in_(span_ids))
    for query in (direct, cited, chapter):
        rows = await db.execute(
            select(PdfAsset.id, SourceSpan.page_number)
            .join_from(SourceSpan, PdfAsset, SourceSpan.source_file_id == PdfAsset.source_file_id)
            .where(
                SourceSpan.id.in_(query),
                SourceSpan.archived_at.is_(None),
                SourceSpan.page_number.is_not(None),
                SourceSpan.page_number <= PdfAsset.page_count,
            )
            .order_by(SourceSpan.page_number)
        )
        pages.extend(f"/api/pdf-assets/{asset}/pages/{page}" for asset, page in rows)
    return Snapshot(
        kind="book",
        course=course.id,
        module=node.module_id,
        occurrence=node.id,
        title=course.title + (f" · {module.title}" if module else ""),
        root=cursor.full_fen,
        fen=node.full_fen,
        history=moves[::-1],
        tags=" ".join(course.tags),
        note="\n".join(dict.fromkeys(filter(None, notes))),
        pages=list(dict.fromkeys(pages)),
    )


async def resolve(db: AsyncSession, req: NewSource) -> Snapshot:
    if req.kind == "book":
        return await book_source(db, req.ref)
    if req.kind == "game":
        node = await required(db, PersonalGameNode, req.ref)
        if req.before:
            return await game_source(db, await required(db, PersonalGameNode, node.parent_id), node)
        return await game_source(db, node)
    if req.kind == "bookmark":
        mark = await required(db, PersonalBookmark, req.ref)
        exercise = await db.get(NotebookPractice, mark.id)
        tags = await db.scalars(
            select(PersonalBookmarkTag.name).where(PersonalBookmarkTag.bookmark_id == mark.id)
        )
        source = await game_source(db, await required(db, PersonalGameNode, mark.node_id))
        return source.model_copy(
            update=dict(
                kind="bookmark",
                bookmark=mark.id,
                title=mark.title or source.title,
                note="\n".join(filter(None, [mark.note, source.note])),
                tags=" ".join(tags),
                prompt=exercise.prompt if exercise else "",
                lines=exercise.lines if exercise else [],
            )
        )
    try:
        fen = PositionState(req.fen).full_fen
    except PositionError as exc:
        raise invalid("局面不合法，请检查 FEN 的六个字段、双方王和行棋方。") from exc
    return Snapshot(
        kind=req.kind,
        title=req.title.strip() or ("引擎局面" if req.kind == "engine" else "自选局面"),
        fen=fen,
        root=fen,
        tags=req.tags,
    )


async def availability(db: AsyncSession, s: Snapshot) -> tuple[bool, int | None]:
    if s.game:
        game = await db.get(PersonalGame, s.game)
        if not game or game.archived_at:
            return False, None
        if s.bookmark:
            mark = await db.get(PersonalBookmark, s.bookmark)
            if not mark or not mark.active:
                return False, None
        node = await db.get(PersonalGameNode, s.node)
        target = await db.get(PersonalGameNode, s.original) if s.original else node
        if not node or node.hidden or not target or target.hidden:
            return False, None
        return True, game.version
    if s.occurrence:
        occurrence = await db.get(CourseOccurrence, s.occurrence)
        course = await db.get(Course, s.course)
        module = await db.get(CourseModule, s.module) if s.module else None
        if (
            not occurrence
            or occurrence.archived_at
            or not course
            or course.archived_at
            or (s.module and (not module or module.archived_at))
            or occurrence.full_fen != s.fen
        ):
            return False, None
        return True, occurrence.version
    return True, None


def identity(s: Snapshot) -> str:
    ref = s.occurrence or s.bookmark or s.original or s.node or s.puzzle or (s.fen, s.title, s.tags)
    return hashlib.sha256(f"{s.kind}/{ref}/{bool(s.original)}".encode()).hexdigest()


async def store(db: AsyncSession, source: Snapshot, collect: bool = False) -> TrainingItem:
    key = identity(source)
    row = await db.scalar(select(TrainingItem).where(TrainingItem.identity == key))
    if not row:
        position = await get_or_create_position(db, PositionState(source.fen))
        row = TrainingItem(
            position_id=position.position.id,
            identity=key,
            kind=source.kind,
            rating=source.rating,
            collected=collect,
        )
        db.add(row)
    row.label = source.title + " " + source.tags
    row.source = source.model_dump(mode="json")
    if collect:
        row.collected = True
    await db.flush()
    return row


def item(row: TrainingItem) -> Item:
    return Item.model_validate(row, from_attributes=True)


def puzzle(fields: list[str]) -> Snapshot:
    puzzle_id, fen, line, rating, _, _, _, themes, link = fields[:9]
    if (
        not re.fullmatch(r"[A-Za-z0-9]{3,20}", puzzle_id)
        or not rating.isdecimal()
        or int(rating) > 5000
    ):
        raise ValueError
    board = chess.Board(PositionState(fen).full_fen)
    moves = line.split()
    if not 2 <= len(moves) <= 256:
        raise ValueError
    for index, uci in enumerate(moves):
        move = chess.Move.from_uci(uci)
        if move not in board.legal_moves:
            raise ValueError
        board.push(move)
        if not index:
            start = board.fen(en_passant="fen")
    return Snapshot(
        kind="public",
        puzzle=puzzle_id,
        title=f"Lichess · {puzzle_id}",
        rating=int(rating),
        tags=themes,
        link=link if link.startswith("https://lichess.org/") else "",
        root=fen,
        history=moves[:1],
        fen=start,
        lines=[moves[1:]],
    )


async def import_rows(db: AsyncSession, body: ImportRows) -> Imported:
    added = errors = 0
    for row in body.rows:
        if added >= body.limit:
            break
        try:
            fields = next(csv.reader([row], strict=True))
            if not fields or fields[0].lstrip("\ufeff") == "PuzzleId":
                continue
            if not body.minimum <= int(fields[3]) <= body.maximum or (
                body.theme and body.theme not in fields[7].split()
            ):
                continue
            s = puzzle(fields)
        except (ValueError, IndexError, PositionError, csv.Error, StopIteration):
            errors += 1
            continue
        if not await db.scalar(select(TrainingItem.id).where(TrainingItem.identity == identity(s))):
            await store(db, s)
            added += 1
    return Imported(added=added, skipped=len(body.rows) - added - errors, errors=errors)
