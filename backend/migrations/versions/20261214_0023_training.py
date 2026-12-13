"""Practice snapshots, versioned attempts and personal review schedules."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision = "20261214_0023"
down_revision = "20261112_0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    stamp = sa.DateTime().with_variant(mysql.DATETIME(fsp=6), "mysql")

    def common():
        return [
            sa.Column("id", sa.Uuid(), primary_key=True),
            sa.Column("created_at", stamp, nullable=False),
            sa.Column("updated_at", stamp, nullable=False),
        ]

    def version():
        return sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False)

    def item():
        return sa.Column(
            "item_id",
            sa.Uuid(),
            sa.ForeignKey("training_items.id", ondelete="RESTRICT"),
            nullable=False,
        )

    op.create_table(
        "training_items",
        *common(),
        sa.Column(
            "position_id",
            sa.Uuid(),
            sa.ForeignKey("positions.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("identity", sa.String(64), unique=True, nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("rating", sa.Integer()),
        sa.Column("source", sa.JSON(), nullable=False),
        sa.Column("collected", sa.Boolean(), nullable=False),
        sa.Column("finding", sa.JSON()),
        mysql_engine="InnoDB",
    )
    op.create_index("ix_training_catalog", "training_items", ["kind", "created_at"])
    op.create_table(
        "training_cards",
        *common(),
        version(),
        item(),
        sa.Column("identity", sa.String(96), unique=True, nullable=False),
        sa.Column("options", sa.JSON(), nullable=False),
        sa.Column("due", stamp, nullable=False),
        sa.Column("schedule", sa.Text(), nullable=False),
        mysql_engine="InnoDB",
    )
    op.create_index("ix_training_cards_due", "training_cards", ["due"])
    op.create_table(
        "training_attempts",
        *common(),
        version(),
        item(),
        sa.Column("state", sa.JSON(), nullable=False),
        sa.Column("finished", sa.Boolean(), nullable=False),
        sa.Column("card_version", sa.Integer(), nullable=False),
        sa.Column("review_log", sa.Text()),
        mysql_engine="InnoDB",
    )
    op.create_index("ix_training_history", "training_attempts", ["item_id", "updated_at"])
    op.create_table(
        "training_preferences",
        sa.Column("id", sa.Uuid(), primary_key=True),
        version(),
        sa.Column("options", sa.JSON(), nullable=False),
    )
    op.create_table("training_scans", *common(), sa.Column("progress", sa.JSON(), nullable=False))


def downgrade() -> None:
    for table in (
        "training_scans",
        "training_preferences",
        "training_attempts",
        "training_cards",
        "training_items",
    ):
        op.drop_table(table)
