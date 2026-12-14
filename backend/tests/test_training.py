"""Session, scanner and tablebase regression tests. All HTTP requests stay local."""

from pathlib import Path
from time import monotonic
from typing import Any, cast
from uuid import uuid4

import chess
import httpx
import pytest
from chess_workbench.api.app import create_app
from chess_workbench.config import Settings
from chess_workbench.schemas.training import Command, Judgement, Options, Run, Snapshot
from chess_workbench.services.training.feedback import BLUNDER, MISTAKE, estimated_loss
from chess_workbench.services.training.opponent import Trainer, risk
from chess_workbench.services.training.oracle import Oracle, adjudicate, child, online_probe
from chess_workbench.services.training.play import advance, loss, outcome
from chess_workbench.services.training.scanner import scan_handler
from chess_workbench.services.worker import SqlWorker
from chess_workbench.store.base import Base

FEN = "8/3k4/5K2/4P3/8/8/8/8 w - - 0 1"
FIRST = "8/3k4/4PK2/8/8/8/8/8 b - - 0 1"
API = "/api/training"
TABLES = Settings().syzygy_path
with_tables = pytest.mark.skipif(
    not all((TABLES / f"KPvK.{ext}").is_file() for ext in ("rtbw", "rtbz")),
    reason="requires optional three-piece Syzygy installation",
)


async def application(path: Path, tables: Path | None = None) -> Any:
    app = create_app(
        Settings(
            service_name="practice-" + uuid4().hex,
            database_url=f"sqlite+aiosqlite:///{path / 'test.db'}",
            engine_worker_enabled=False,
            stockfish_path=path / "missing",
            syzygy_path=tables or path / "empty",
            maia_path=path,
            maia_python=path / "python",
        )
    )
    async with app.ctx.database.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    return app


async def test_maia_weight_and_runtime_availability_are_independent(tmp_path: Path) -> None:
    app = await application(tmp_path)
    client = cast(Any, app.asgi_client)
    (tmp_path / "maia3-5m.pt").touch()
    _, missing = await client.get(API + "/resources")
    assert not missing.json["maia_python_available"]
    assert missing.json["maia_weights"] == ["maia3-5m"]
    assert missing.json["models"] == []
    (tmp_path / "python").touch()
    _, installed = await client.get(API + "/resources")
    assert installed.json["maia_python_available"]
    assert installed.json["models"] == installed.json["maia_weights"] == ["maia3-5m"]
    await app.ctx.database.close()


async def test_training_step_keeps_white_score_when_black_is_to_move() -> None:
    fixture = Path(__file__).parent / "fixtures" / "fake_uci_engine.py"
    trainer = Trainer(Settings(stockfish_path=fixture))
    run = Run(
        source=Snapshot(kind="fen", title="", root=chess.STARTING_FEN, fen=chess.STARTING_FEN),
        initial=Judgement(),
        options=Options(side="w"),
    )
    played = await advance(
        run, Command(action="move", expected_version=1, uci="e2e4"), trainer, False
    )
    state = played.model_dump(mode="json")
    verdict = Run.model_validate(state).steps[0].verdict
    # The UCI fixture reports +5 for Black to move.
    assert verdict.estimated and verdict.score_cp == -5 and verdict.mate is None
    assert not played.errors
    del state["steps"][0]["verdict"]["score_cp"], state["steps"][0]["verdict"]["mate"]
    assert Run.model_validate(state).steps[0].verdict.score_cp is None


def test_lichess_mistake_bands_and_forced_mates() -> None:
    def cp(value: int) -> Judgement:
        return Judgement(estimated=True, score_cp=value)

    def mate(value: int) -> Judgement:
        return Judgement(estimated=True, mate=value)

    # Around equality, these straddle 10 and 15 percentage points.
    for drop, verdict in [(110, ""), (111, MISTAKE), (168, MISTAKE), (169, BLUNDER)]:
        assert estimated_loss(cp(0), cp(-drop), True) == verdict
        assert estimated_loss(cp(0), cp(drop), False) == verdict
        assert estimated_loss(cp(0), cp(drop), True) == ""
    assert estimated_loss(cp(900), cp(600), True) == ""
    assert estimated_loss(mate(3), mate(7), True) == ""
    assert estimated_loss(mate(-3), cp(-700), False) == BLUNDER
    assert estimated_loss(mate(2), cp(701), True) == MISTAKE
    assert estimated_loss(mate(2), cp(1000), True) == ""
    assert estimated_loss(cp(999), mate(2), False) == MISTAKE
    assert estimated_loss(cp(-1000), mate(-2), True) == ""
    assert estimated_loss(mate(3), mate(-3), True) == BLUNDER


async def test_recheck_suppresses_noisy_scores_and_handles_a_draw(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fixture = Path(__file__).parent / "fixtures" / "fake_uci_engine.py"
    trainer = Trainer(Settings(stockfish_path=fixture))
    root = chess.STARTING_FEN
    run = Run(
        source=Snapshot(kind="fen", title="", root=root, fen=root),
        options=Options(side="w"),
        initial=Judgement(estimated=True, score_cp=0),
    )
    move = Command(action="move", expected_version=1, uci="e2e4")
    calls = []

    async def evaluate(board: chess.Board, budget: int) -> tuple[str, Judgement]:
        calls.append((board.turn, budget))
        score = 0 if board.turn else (-500 if budget == 150 else -80)
        return "", Judgement(estimated=True, score_cp=score, source="Stockfish")

    monkeypatch.setattr(trainer, "stockfish", evaluate)
    played = await advance(run, move, trainer, False)
    assert not played.pending and not played.errors
    assert played.steps[0].verdict.score_cp == -80
    assert sorted(calls) == [(False, 150), (False, 800), (True, 800)]

    # A stalemate has no legal UCI move. Retain its exact result in the replay.
    fen = "k7/8/2K5/4Q3/8/8/8/8 w - - 0 1"
    run = Run(
        source=Snapshot(kind="fen", title="", root=fen, fen=fen),
        options=Options(side="w"),
        initial=Judgement(estimated=True, mate=2),
    )

    async def winning(board: chess.Board, budget: int) -> tuple[str, Judgement]:
        assert not board.is_game_over()
        return "", Judgement(estimated=True, mate=2, source="Stockfish")

    monkeypatch.setattr(trainer, "stockfish", winning)
    played = await advance(
        run, Command(action="move", expected_version=1, uci="e5c7"), trainer, False
    )
    assert played.pending and played.steps[0].error == BLUNDER
    assert played.steps[0].verdict == Judgement(source="规则", value=0)


async def test_csv_stale_session_and_independent_cards(tmp_path: Path) -> None:
    app = await application(tmp_path)
    client = cast(Any, app.asgi_client)
    line = f"pzl01,{FIRST},d7d8 f6f7 d8c8 e6e7,1512,42,98,12,endgame pawnEndgame,https://lichess.org/abc"
    _, imported = await client.post(
        API + "/import",
        json={"rows": [line, line, "bad", line.replace("1512", "900")], "minimum": 1400},
    )
    assert imported.json == {"added": 1, "skipped": 2, "errors": 1}
    _, rows = await client.get(API + "/items?tab=public&min=1500&q=pawnEndgame")
    item = rows.json["items"][0]
    assert item["source"]["history"] == ["d7d8"]
    assert item["source"]["fen"] == child(chess.Board(FIRST), "d7d8").fen()
    assert item["source"]["lines"] == [["f6f7", "d8c8", "e6e7"]]
    assert not item["collected"]
    payload = {"item_id": item["id"], "action": "start", "options": {"mode": "line", "side": "w"}}

    async def start() -> str:
        _, started = await client.post(API + "/prepare", json=payload)
        assert started.status == 200, started.json
        return API + "/attempts/" + str(started.json["attempt_id"])

    url = await start()
    old = await start()
    _, res = await client.post(url, json={"action": "move", "expected_version": 1, "uci": "e6e7"})
    assert res.json["state"]["pending"]
    assert res.json["state"]["errors"][0]["reason"] == "不在答案中"
    _, stale = await client.post(url, json={"action": "move", "expected_version": 1, "uci": "f6f7"})
    assert stale.status == 409 and "stale_version" in stale.text
    for action, uci in [
        ("hint", None),
        ("retry", None),
        ("move", "f6f7"),
        ("reply", None),
        ("move", "e6e7"),
    ]:
        _, res = await client.post(
            url, json={"action": action, "expected_version": res.json["version"], "uci": uci}
        )
        assert res.status == 200, res.json
    assert res.json["state"]["result"] == "按谱完成"
    assert res.json["state"]["assisted"] == ["提示", "悔棋"]
    assert len(res.json["state"]["errors"]) == 1
    _, skipped = await client.get(API + "/items")
    assert skipped.json["due"] == 0
    grade = {"action": "grade", "rating": 3, "expected_version": res.json["version"]}
    _, rated = await client.post(url, json=grade)
    _, replay = await client.post(url, json=grade)
    assert replay.status == 200 and rated.json == replay.json
    due = rated.json["state"]["next_due"]
    assert due
    _, ended = await client.post(old, json={"action": "finish", "expected_version": 1})
    _, conflict = await client.post(old, json=dict(grade, expected_version=ended.json["version"]))
    assert conflict.status == 409
    _, detail = await client.get(API + "/items/" + item["id"])
    assert detail.json["cards"][0]["due"] == due
    for rating in (1, 2, 4):
        url = await start()
        _, ended = await client.post(url, json={"action": "finish", "expected_version": 1})
        _, rated = await client.post(
            url, json=dict(grade, rating=rating, expected_version=ended.json["version"])
        )
        assert rated.json["state"]["rating"] == rating
        assert rated.json["state"]["next_due"]
    _, enrolled = await client.post(
        API + "/prepare", json=dict(payload, action="enroll", options={"side": "w"})
    )
    assert enrolled.status == 200
    _, detail = await client.get(API + "/items/" + item["id"])
    assert {c["options"]["mode"] for c in detail.json["cards"]} == {"line", "play"}
    await app.ctx.database.close()


def test_claim_history_automatic_draw_and_estimates() -> None:
    board = chess.Board()
    for i in range(4):
        for uci in ["g1f3", "g8f6", "f3g1", "f6g8"]:
            board.push_uci(uci)
        if i == 1:
            assert adjudicate(board, None, None, "").claim
            assert not adjudicate(chess.Board(board.fen()), None, None, "").claim
            assert not outcome(board)
    assert outcome(board).startswith("五次重复")
    board = chess.Board(FEN)
    board.halfmove_clock = 100
    assert adjudicate(board, None, None, "").claim and not outcome(board)
    board.halfmove_clock = 150
    assert outcome(board).startswith("七十五回合")
    assert not loss(Judgement(value=1, estimated=True), Judgement(value=0), True)
    assert not loss(Judgement(), Judgement(value=0), True)
    assert loss(Judgement(value=0), Judgement(value=1), False) == "和转负"
    assert risk(True, 1, {"a": Judgement(value=0)}, {"a": 0.3, "b": 0.7}) is None
    assert (
        risk(False, -1, {"a": Judgement(value=-1), "b": Judgement(value=0)}, {"a": 0.3, "b": 0.7})
        == 0.7
    )


async def test_offline_cache_perspective_and_throttle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    board = chess.Board("8/3k4/5K2/4P3/8/8/1R3rp1/8 w - - 0 1")
    oracle = Oracle(tmp_path)
    reply = {
        "category": "win",
        "dtz": 1,
        "moves": [{"uci": m.uci(), "category": "loss", "dtz": -1} for m in board.legal_moves],
    }
    probe = online_probe(board, reply)
    assert probe.verdict.value == 1 and len(probe.safe(board.turn)) == board.legal_moves.count()
    calls = []

    async def respond(self: Any, url: str, params: dict[str, str]) -> httpx.Response:
        calls.append(params)
        return httpx.Response(
            200 if len(calls) == 1 else 429, json=reply, request=httpx.Request("GET", url)
        )

    monkeypatch.setattr(httpx.AsyncClient, "get", respond)
    assert (await oracle.probe(board, False)).verdict.value is None
    assert not calls
    for _ in range(2):
        assert (await oracle.probe(board, True, moves=True)).verdict.value == 1
    assert calls == [{"fen": board.fen()}]
    start = monotonic()
    for n in (1, 2):
        board.halfmove_clock = n
        assert (await oracle.probe(board, True)).verdict.value is None
    assert len(calls) == 2 and oracle.retry_at >= start + 60


@with_tables
async def test_resistance_all_moves_forced_draw_and_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    trainer = Trainer(Settings())
    options = Options(side="w", goal="win")
    board = chess.Board(FEN)
    board.push_uci("e5e6")

    async def policy(positions: list[chess.Board], opt: Options) -> list[dict[str, float]]:
        distributions = []
        for pos in positions:
            moves = [m.uci() for m in pos.legal_moves]
            weights = {uci: 1 / len(moves) for uci in moves}
            target = {"d7d8": ("f6f7", 0.7), "d7e8": ("e6e7", 0.1), "d7d6": ("f6f7", 0.8)}.get(
                pos.peek().uci()
            )
            if target:
                win, p = target
                weights = {m: p if m == win else (1 - p) / (len(moves) - 1) for m in moves}
            distributions.append(weights)
        return distributions

    monkeypatch.setattr(trainer.model, "policies", policy)
    reply = await trainer.reply(board, options, False)
    assert reply.uci == "d7e8"
    assert reply.risks["d7e8"] == pytest.approx(0.9)
    assert reply.risks["d7d8"] == pytest.approx(0.3)
    assert all(p <= 0.7 for m, p in reply.risks.items() if m != "d7e8")
    for black, only in [("d7d8", "f6f7"), ("d7e8", "e6e7"), ("d7c6", "")]:
        after = child(board, black)
        probe = await trainer.oracle.probe(after, False, moves=True)
        if only:
            assert probe.safe(True) == [only]
        else:
            assert len(probe.safe(True)) == 8
            run = Run(
                source=Snapshot(kind="fen", title="", root=after.fen(), fen=after.fen()),
                initial=probe.verdict,
                options=options,
            )
            played = await advance(
                run,
                Command(action="move", expected_version=1, uci=probe.safe(True)[7]),
                trainer,
                False,
            )
            assert not played.errors and played.steps[0].verdict.value == 1

    async def timeout(*args: Any) -> None:
        raise TimeoutError

    monkeypatch.setattr(trainer.model, "policies", timeout)
    assert (await trainer.reply(board, options, False)).by == "表库"
    board.push_uci("d7d8")
    board.push_uci("e6e7")
    assert (await trainer.reply(board, options, False)).uci == "d8e8"
    board.push_uci("d8e8")
    board.push_uci("f6e6")
    assert outcome(board).startswith("逼和")


@with_tables
async def test_personal_scan_incremental_both_sides_and_explicit_save(tmp_path: Path) -> None:
    app = await application(tmp_path, TABLES)
    client = cast(Any, app.asgi_client)
    _, config = await client.put(API + "/settings", json={"profile": {"username": "student"}})
    assert config.status == 200
    pgn = (
        f'[White "Student"]\n[Black "Defender"]\n[SetUp "1"]\n[FEN "{FEN}"]\n[Result "1-0"]\n\n'
        "1. e6+ Kd8 2. e7+ {[%clk 0:00:12]} (2. Kf7 Kc8 3. e7) Kd7 3. Kf7 Kd6 4. e8=Q 1-0"
    )
    _, imported = await client.post(
        "/api/notebook/imports", json={"pgn": pgn, "selections": [{"index": 0}]}
    )
    assert imported.status == 200, imported.json
    game = "/api/notebook/games/" + imported.json["games"][0]["id"]
    worker = SqlWorker(
        app.ctx.database,
        app.ctx.settings,
        worker_id="test",
        handlers={"endgame_scan": scan_handler(app.ctx.trainer)},
    )
    assert await worker.run_once()
    _, rows = await client.get(API + "/items?tab=found")
    assert rows.json["total"] == 1
    item = rows.json["items"][0]
    assert not item["collected"]
    assert item["source"]["san"] == "e7+" and item["source"]["history"] == ["e5e6", "d7d8"]
    assert item["finding"]["clock"] == "0:00:12" and item["finding"]["result"] == "1-0"
    _, before = await client.get(game)
    _, started = await client.post(
        API + "/prepare",
        json={"item_id": item["id"], "action": "start", "options": {"side": "w", "goal": "win"}},
    )
    url = API + "/attempts/" + str(started.json["attempt_id"])
    _, state = await client.get(url)
    for action, uci in [("move", "e6e7"), ("retry", None), ("move", "f6f5"), ("finish", None)]:
        _, state = await client.post(
            url, json={"expected_version": state.json["version"], "action": action, "uci": uci}
        )
        assert state.status == 200, state.json
    _, unchanged = await client.get(game)
    assert before.json["nodes"] == unchanged.json["nodes"]
    cmd = {
        "expected_version": state.json["version"],
        "action": "save",
        "source_version": state.json["source_version"],
    }
    _, saved = await client.post(url, json=cmd)
    assert saved.status == 200 and saved.json["state"]["saved"]
    _, again = await client.post(url, json=cmd)
    assert again.status == 409
    _, after = await client.get(game)
    assert len(after.json["nodes"]) == len(before.json["nodes"]) + 1
    for user in ("Defender", "Student", "Defender"):
        _, scan = await client.post(API + "/scans", json={"username": user})
        assert scan.status == 200
        assert await worker.run_once()
    _, rows = await client.get(API + "/items?tab=found&kind=exact")
    assert rows.json["total"] == 2
    black = next(r for r in rows.json["items"] if r["finding"]["side"] == "b")
    assert (
        black["source"]["san"] == "Kd7"
        and black["finding"]["before"] == 0
        and black["finding"]["after"] == -1
    )
    await app.ctx.database.close()
