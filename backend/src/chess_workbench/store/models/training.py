"""Practice snapshots deliberately outlive their optional notebook sources."""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import JSON, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from chess_workbench.store.base import Base
from chess_workbench.store.models.mixins import (
    UTCDateTime,
    UTCTimestampMixin,
    UUIDPrimaryKeyMixin,
    VersionMixin,
)


class TrainingItem(UUIDPrimaryKeyMixin, UTCTimestampMixin, Base):
    __tablename__ = "training_items"
    __table_args__ = (
        Index("ix_training_catalog", "kind", "created_at"),
        {"mysql_engine": "InnoDB"},
    )
    position_id: Mapped[UUID] = mapped_column(ForeignKey("positions.id", ondelete="RESTRICT"))
    identity: Mapped[str] = mapped_column(String(64), unique=True)
    kind: Mapped[str] = mapped_column(String(16))
    label: Mapped[str] = mapped_column(Text)
    rating: Mapped[int | None]
    source: Mapped[dict[str, Any]] = mapped_column(JSON)
    collected: Mapped[bool] = mapped_column(default=False)
    finding: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))


class TrainingCard(UUIDPrimaryKeyMixin, VersionMixin, UTCTimestampMixin, Base):
    __tablename__ = "training_cards"
    __table_args__ = {"mysql_engine": "InnoDB"}
    item_id: Mapped[UUID] = mapped_column(ForeignKey("training_items.id", ondelete="RESTRICT"))
    identity: Mapped[str] = mapped_column(String(96), unique=True)
    options: Mapped[dict[str, Any]] = mapped_column(JSON)
    due: Mapped[datetime] = mapped_column(UTCDateTime(), index=True)
    schedule: Mapped[str] = mapped_column(Text)


class TrainingAttempt(UUIDPrimaryKeyMixin, VersionMixin, UTCTimestampMixin, Base):
    __tablename__ = "training_attempts"
    __table_args__ = (
        Index("ix_training_history", "item_id", "updated_at"),
        {"mysql_engine": "InnoDB"},
    )
    item_id: Mapped[UUID] = mapped_column(ForeignKey("training_items.id", ondelete="RESTRICT"))
    state: Mapped[dict[str, Any]] = mapped_column(JSON)
    finished: Mapped[bool]
    card_version: Mapped[int]
    review_log: Mapped[str | None] = mapped_column(Text)


class TrainingPreferences(UUIDPrimaryKeyMixin, VersionMixin, Base):
    __tablename__ = "training_preferences"
    options: Mapped[dict[str, Any]] = mapped_column(JSON)


class TrainingScan(UUIDPrimaryKeyMixin, UTCTimestampMixin, Base):
    __tablename__ = "training_scans"
    progress: Mapped[dict[str, Any]] = mapped_column(JSON)
