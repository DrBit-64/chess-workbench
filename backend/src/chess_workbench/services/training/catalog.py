from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from chess_workbench.schemas.training import (
    CardInfo,
    Catalog,
    Detail,
    Model,
    Preferences,
    Progress,
    Resources,
)
from chess_workbench.services.personal_games import check_notebook_version
from chess_workbench.services.training.opponent import Trainer
from chess_workbench.services.training.play import board_at
from chess_workbench.services.training.sessions import history
from chess_workbench.services.training.sources import availability, item, required
from chess_workbench.store.models import (
    TrainingAttempt,
    TrainingCard,
    TrainingItem,
    TrainingPreferences,
    TrainingScan,
    utc_now,
)

KEY = UUID("23b941b2-935b-4f5c-8077-c0334a989ef8")


async def prefs(db: AsyncSession) -> Preferences:
    row = await db.get(TrainingPreferences, KEY)
    if not row:
        return Preferences()
    return Preferences.model_validate(dict(row.options, version=row.version))


async def update(db: AsyncSession, body: Preferences) -> Preferences:
    current = await db.get(TrainingPreferences, KEY)
    check_notebook_version(current.version if current else 0, body.version)
    if not current:
        current = TrainingPreferences(id=KEY)
        db.add(current)
    current.options = body.model_dump(mode="json", exclude={"version"})
    await db.flush()
    return await prefs(db)


async def resources(db: AsyncSession, trainer: Trainer) -> Resources:
    latest = await db.scalar(select(TrainingScan).order_by(TrainingScan.created_at.desc()).limit(1))
    models: tuple[Model, ...] = ("maia3-5m", "maia3-23m", "maia3-79m")
    weights = [m for m in models if trainer.model.has_weights(m)]
    python_available = trainer.settings.maia_python.is_file()
    return Resources(
        settings=await prefs(db),
        stockfish=trainer.settings.stockfish_path.is_file(),
        models=list(weights) if python_available else [],
        maia_python_available=python_available,
        maia_weights=weights,
        tables=len(list(trainer.settings.syzygy_path.glob("*.rtbw"))),
        scan=Progress.model_validate(latest.progress) if latest else Progress(),
    )


def card_info(row: TrainingCard) -> CardInfo:
    return CardInfo.model_validate(row, from_attributes=True)


async def detail(db: AsyncSession, key: UUID, trainer: Trainer) -> Detail:
    selected = item(await required(db, TrainingItem, key))
    available, _ = await availability(db, selected.source)
    games = await db.scalars(
        select(TrainingAttempt)
        .where(TrainingAttempt.item_id == key)
        .order_by(TrainingAttempt.updated_at.desc())
    )
    cards = await db.scalars(select(TrainingCard).where(TrainingCard.item_id == key))
    online = (await prefs(db)).online
    records = [history(row) for row in games]
    schedule = [card_info(row) for row in cards]
    await db.rollback()
    verdict = await trainer.judge(board_at(selected.source), online, estimate=False)
    return Detail(
        item=selected, history=records, cards=schedule, available=available, verdict=verdict
    )


async def catalog(
    db: AsyncSession, tab: str, search: str, kind: str, page: int, minimum: int, maximum: int
) -> Catalog:
    now = utc_now()
    due = (
        await db.scalar(
            select(func.count()).select_from(TrainingCard).where(TrainingCard.due <= now)
        )
        or 0
    )
    query = select(TrainingItem)
    schedule = []
    ongoing = []
    offset = (page - 1) * 24
    if tab == "today":
        games = await db.scalars(
            select(TrainingAttempt)
            .where(TrainingAttempt.finished.is_(False))
            .order_by(TrainingAttempt.updated_at.desc())
        )
        ongoing = [history(row) for row in games]
        cards = await db.scalars(
            select(TrainingCard)
            .where(TrainingCard.due <= now)
            .order_by(TrainingCard.due, TrainingCard.id)
            .offset(offset)
            .limit(24)
        )
        schedule = [card_info(c) for c in cards]
        query = query.where(TrainingItem.id.in_([c.item_id for c in schedule]))
        total = due
    else:
        if tab == "public":
            query = query.where(
                TrainingItem.kind == "public", TrainingItem.rating.between(minimum, maximum)
            )
        elif tab == "found":
            query = query.where(TrainingItem.finding.is_not(None))
            if kind in ("exact", "estimate"):
                query = query.where(
                    TrainingItem.finding["estimated"].as_boolean() == (kind == "estimate")
                )
        else:
            query = query.where(TrainingItem.collected)
            if kind:
                query = query.where(TrainingItem.kind == kind)
        if search:
            query = query.where(TrainingItem.label.icontains(search, autoescape=True))
        total = await db.scalar(select(func.count()).select_from(query.subquery())) or 0
        query = (
            query.order_by(TrainingItem.created_at.desc(), TrainingItem.id).offset(offset).limit(24)
        )
    result = await db.scalars(query)
    return Catalog(
        items=[item(row) for row in result], total=total, due=due, cards=schedule, ongoing=ongoing
    )
