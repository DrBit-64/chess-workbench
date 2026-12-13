"""SQL-backed endgame practice. Slow inference runs outside write transactions."""

from typing import cast
from uuid import UUID

from sanic import Blueprint, Request
from sanic.response import HTTPResponse, json
from sanic_ext import openapi
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError

from chess_workbench.api.contracts import openapi_schema, parse_body
from chess_workbench.api.errors import ApiError
from chess_workbench.schemas import training as t
from chess_workbench.schemas.domain import StrictContract
from chess_workbench.services.training import catalog, sessions, sources
from chess_workbench.services.training.opponent import Trainer
from chess_workbench.store.database import Database
from chess_workbench.store.models import TrainingAttempt

training = Blueprint("training", url_prefix="/api/training")


def schema(model: type[StrictContract]) -> dict[str, object]:
    return {"application/json": openapi_schema(model)}


def services(request: Request) -> tuple[Database, Trainer]:
    return cast(Database, request.app.ctx.database), cast(Trainer, request.app.ctx.trainer)


def result(payload: StrictContract) -> HTTPResponse:
    return json(payload.model_dump(mode="json"))


@training.exception(StaleDataError, IntegrityError)
async def conflict(request: Request, error: Exception) -> HTTPResponse:
    from chess_workbench.api.errors import handle_api_error

    return await handle_api_error(
        request, ApiError(409, "stale_version", "数据已更新，请重新载入。")
    )


@training.get("/resources")
@openapi.operation("getTrainingResources")
@openapi.response(200, schema(t.Resources))
async def resources(request: Request) -> HTTPResponse:
    db, engine = services(request)
    async with db.session() as session:
        return result(await catalog.resources(session, engine))


@training.put("/settings")
@openapi.operation("saveTrainingPreferences")
@openapi.body(schema(t.Preferences), required=True)
@openapi.response(200, schema(t.Preferences))
async def preferences(request: Request) -> HTTPResponse:
    db, _ = services(request)
    body = parse_body(request, t.Preferences)
    return result(await db.run_write(lambda s: catalog.update(s, body)))


@training.get("/items")
@openapi.operation("listTrainingItems")
@openapi.response(200, schema(t.Catalog))
async def items(request: Request) -> HTTPResponse:
    db, _ = services(request)
    args = request.args
    try:
        page = max(1, min(10000000, int(args.get("page", "1"))))
        low, high = int(args.get("min", "0")), int(args.get("max", "5000"))
    except ValueError as exc:
        raise sources.invalid("页码和等级必须是数字。") from exc
    async with db.session() as session:
        return result(
            await catalog.catalog(
                session,
                args.get("tab", "today"),
                args.get("q", ""),
                args.get("kind", ""),
                page,
                low,
                high,
            )
        )


@training.post("/items")
@openapi.operation("createTrainingItem")
@openapi.body(schema(t.NewSource), required=True)
@openapi.response(200, schema(t.Item))
async def create(request: Request) -> HTTPResponse:
    db, _ = services(request)
    body = parse_body(request, t.NewSource)
    async with db.session() as session:
        source = await sources.resolve(session, body)
    saved = await db.run_write(lambda s: sources.store(s, source, body.kind == "fen"))
    return result(sources.item(saved))


@training.get("/items/<key:uuid>")
@openapi.operation("getTrainingItem")
@openapi.response(200, schema(t.Detail))
async def detail(request: Request, key: UUID) -> HTTPResponse:
    db, engine = services(request)
    async with db.session() as session:
        return result(await catalog.detail(session, key, engine))


@training.post("/import")
@openapi.operation("importTrainingRows")
@openapi.body(schema(t.ImportRows), required=True)
@openapi.response(200, schema(t.Imported))
async def puzzles(request: Request) -> HTTPResponse:
    db, _ = services(request)
    body = parse_body(request, t.ImportRows)
    return result(await db.run_write(lambda s: sources.import_rows(s, body)))


@training.post("/prepare")
@openapi.operation("prepareTraining")
@openapi.body(schema(t.Prepare), required=True)
@openapi.response(200, schema(t.Receipt))
async def prepare(request: Request) -> HTTPResponse:
    db, engine = services(request)
    async with db.session() as session:
        online = (await catalog.prefs(session)).online
    return result(await sessions.prepare(db, engine, online, parse_body(request, t.Prepare)))


@training.get("/attempts/<key:uuid>")
@openapi.operation("getTrainingAttempt")
@openapi.response(200, schema(t.Attempt))
async def read_attempt(request: Request, key: UUID) -> HTTPResponse:
    db, _ = services(request)
    async with db.session() as session:
        return result(
            await sessions.view(session, await sources.required(session, TrainingAttempt, key))
        )


@training.post("/attempts/<key:uuid>")
@openapi.operation("advanceTraining")
@openapi.body(schema(t.Command), required=True)
@openapi.response(200, schema(t.Attempt))
async def play(request: Request, key: UUID) -> HTTPResponse:
    db, engine = services(request)
    async with db.session() as session:
        online = (await catalog.prefs(session)).online
    return result(await sessions.command(db, engine, online, key, parse_body(request, t.Command)))


@training.post("/scans")
@openapi.operation("startTrainingScan")
@openapi.body(schema(t.ScanFilter), required=True)
@openapi.response(200, schema(t.Progress))
async def scan(request: Request) -> HTTPResponse:
    from chess_workbench.services.training.scanner import enqueue

    db, _ = services(request)
    body = parse_body(request, t.ScanFilter)
    return result(await db.run_write(lambda s: enqueue(s, body)))
