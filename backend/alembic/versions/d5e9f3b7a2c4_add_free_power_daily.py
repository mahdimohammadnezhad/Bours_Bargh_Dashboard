"""add free_power_daily table

Revision ID: d5e9f3b7a2c4
Revises: c4d8e2a6f1b3
Create Date: 2026-11-12 12:00:00.000000

Free Power forward base-load trading, one row per contract per trading day,
merged from IEE (final, delayed) and TSETMC (live, provisional) - see
app/models/market.py::FreePowerDaily. Existing rows are carried over from
market_quotes on first startup (app/services/free_power.py::seed_from_market_quotes).
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'd5e9f3b7a2c4'
down_revision: Union[str, None] = 'c4d8e2a6f1b3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # The app's startup create_all may have made it already (a dev server
    # reloaded onto the new code before this migration ran).
    if sa.inspect(op.get_bind()).has_table("free_power_daily"):
        return
    op.create_table(
        "free_power_daily",
        sa.Column("id", sa.BigInteger().with_variant(sa.Integer(), "sqlite"), primary_key=True, autoincrement=True),
        sa.Column("trade_date", sa.Date(), nullable=False),
        sa.Column("symbol", sa.String(length=32), nullable=False),
        sa.Column("contract_type", sa.String(length=16), nullable=False),
        sa.Column("contract_name", sa.String(length=128), nullable=False),
        sa.Column("delivery_start", sa.Date(), nullable=True),
        sa.Column("delivery_end", sa.Date(), nullable=True),
        sa.Column("price", sa.Float(), nullable=False),
        sa.Column("min_price", sa.Float(), nullable=True),
        sa.Column("max_price", sa.Float(), nullable=True),
        sa.Column("last_price", sa.Float(), nullable=True),
        sa.Column("volume", sa.Float(), nullable=False),
        sa.Column("energy_kwh", sa.Float(), nullable=False),
        sa.Column("value", sa.Float(), nullable=False),
        sa.Column("trades", sa.Integer(), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("symbol", "trade_date", name="uq_free_power_symbol_day"),
    )
    op.create_index("ix_free_power_daily_trade_date", "free_power_daily", ["trade_date"])
    op.create_index("ix_free_power_daily_symbol", "free_power_daily", ["symbol"])
    op.create_index("ix_free_power_daily_contract_type", "free_power_daily", ["contract_type"])


def downgrade() -> None:
    op.drop_index("ix_free_power_daily_contract_type", table_name="free_power_daily")
    op.drop_index("ix_free_power_daily_symbol", table_name="free_power_daily")
    op.drop_index("ix_free_power_daily_trade_date", table_name="free_power_daily")
    op.drop_table("free_power_daily")
