"""HTTP boundary and persisted snapshots for independent training sessions."""

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import Field

from chess_workbench.schemas.domain import StrictContract, UciMove

type Side = Literal["w", "b"]
type Kind = Literal["game", "book", "bookmark", "fen", "engine", "public"]
type Opponent = Literal["stockfish", "maia", "resist"]
type Goal = Literal["win", "draw", "free"]
type Model = Literal["maia3-5m", "maia3-23m", "maia3-79m"]


class NewSource(StrictContract):
    kind: Literal["game", "book", "bookmark", "fen", "engine"]
    ref: UUID | None = None
    before: bool = False
    fen: str = Field(default="", max_length=160)
    title: str = Field(default="", max_length=160)
    tags: str = Field(default="", max_length=240)


class Snapshot(StrictContract):
    kind: Kind
    title: str
    fen: str
    root: str
    history: list[str] = []
    tags: str = ""
    note: str = ""
    prompt: str = ""
    lines: list[list[str]] = []
    game: UUID | None = None
    node: UUID | None = None
    original: UUID | None = None
    san: str = ""
    bookmark: UUID | None = None
    course: UUID | None = None
    module: UUID | None = None
    occurrence: UUID | None = None
    pages: list[str] = []
    puzzle: str = ""
    rating: int | None = None
    link: str = ""


class Finding(StrictContract):
    before: int
    after: int
    estimated: bool
    clock: str
    result: str
    side: Side
    ply: int


class Item(StrictContract):
    id: UUID
    source: Snapshot
    finding: Finding | None
    collected: bool


class Options(StrictContract):
    mode: Literal["line", "play"] = "play"
    side: Side
    goal: Goal = "free"
    opponent: Opponent = "resist"
    elo: int = Field(default=1500, ge=400, le=3000)
    budget: int = Field(default=1800, ge=300, le=10000)
    feedback: Literal["instant", "later"] = "instant"
    model: Model = "maia3-5m"


class Prepare(StrictContract):
    item_id: UUID
    options: Options
    action: Literal["start", "enroll", "collect"]
    attempt_id: UUID | None = None


class Command(StrictContract):
    expected_version: int = Field(ge=1)
    action: Literal[
        "move",
        "reply",
        "undo",
        "retry",
        "continue",
        "hint",
        "source",
        "finish",
        "claim",
        "grade",
        "save",
        "standard",
    ]
    uci: UciMove | None = None
    rating: int | None = Field(default=None, ge=1, le=4)
    source_version: int | None = None


class Judgement(StrictContract):
    value: int | None = None
    source: str = "未知"
    estimated: bool = False
    claim: bool = False
    score_cp: int | None = None
    mate: int | None = None


class Step(StrictContract):
    uci: str
    san: str
    fen: str
    verdict: Judgement
    by: str
    error: str = ""
    notice: str = ""
    risks: dict[str, float] = {}


class Mistake(StrictContract):
    ply: int
    san: str
    fen: str
    reason: str


class Run(StrictContract):
    source: Snapshot
    options: Options
    initial: Judgement
    steps: list[Step] = []
    discarded: list[list[Step]] = []
    errors: list[Mistake] = []
    assisted: list[str] = []
    pending: bool = False
    hint: str = ""
    revealed: bool = False
    result: str = ""
    rating: int | None = None
    next_due: datetime | None = None
    saved: UUID | None = None
    standard: bool = False


class Attempt(StrictContract):
    id: UUID
    version: int
    item_id: UUID
    state: Run
    updated_at: datetime
    available: bool
    source_version: int | None


class History(StrictContract):
    id: UUID
    updated_at: datetime
    title: str
    fen: str
    result: str
    rating: int | None
    moves: int


class CardInfo(StrictContract):
    id: UUID
    item_id: UUID
    due: datetime
    options: Options


class Detail(StrictContract):
    item: Item
    history: list[History]
    cards: list[CardInfo]
    available: bool
    verdict: Judgement


class Receipt(StrictContract):
    attempt_id: UUID | None = None
    due: datetime | None = None


class Catalog(StrictContract):
    items: list[Item]
    cards: list[CardInfo]
    ongoing: list[History]
    total: int
    due: int


class ImportRows(StrictContract):
    rows: list[str] = Field(max_length=256)
    theme: str = Field(default="", max_length=100)
    minimum: int = Field(default=0, ge=0)
    maximum: int = Field(default=5000, ge=0)
    limit: int = Field(default=100, ge=1, le=10000)


class Imported(StrictContract):
    added: int
    skipped: int
    errors: int


class ScanFilter(StrictContract):
    username: str = Field(default="", max_length=120)
    side: Literal["w", "b", "auto"] = "auto"
    platform: str = Field(default="", max_length=30)
    clock: str = Field(default="", max_length=60)
    start: date | None = None
    end: date | None = None
    estimate: bool = False


class Preferences(StrictContract):
    online: bool = False
    incremental: bool = True
    profile: ScanFilter = ScanFilter()
    version: int = 0


class Progress(StrictContract):
    total: int = 0
    scanned: int = 0
    positions: int = 0
    unknown: int = 0
    unidentified: int = 0
    found: int = 0
    status: str = ""
    error: str = ""


class Resources(StrictContract):
    settings: Preferences
    stockfish: bool
    models: list[str]
    maia_python_available: bool
    maia_weights: list[Model]
    tables: int
    scan: Progress
