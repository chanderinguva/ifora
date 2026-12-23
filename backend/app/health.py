"""Tenant-independent dependency probes with generic responses; no application writes."""

from pathlib import Path
from functools import lru_cache

import psycopg2
import redis
from redis.backoff import NoBackoff
from redis.retry import Retry
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy.engine import make_url

from backend.app.config import settings


@lru_cache(maxsize=1)
def migration_heads():
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    return frozenset(ScriptDirectory.from_config(config).get_heads())


def _database_status(expected_heads):
    """Do not borrow the application pool; bound connect and statement work independently."""
    conn = None
    db_up = False
    try:
        dsn = make_url(settings.DATABASE_URL).set(drivername="postgresql").render_as_string(hide_password=False)
        conn = psycopg2.connect(dsn, connect_timeout=2, options="-c statement_timeout=1000")
        with conn.cursor() as cursor:
            cursor.execute("SELECT 1")
            db_up = cursor.fetchone()[0] == 1
            cursor.execute("SELECT version_num FROM alembic_version")
            return db_up, expected_heads is not None and frozenset(row[0] for row in cursor.fetchall()) == expected_heads
    except psycopg2.Error:
        # An unavailable version table means readiness fails; do not log credentials or versions.
        return db_up, False
    finally:
        if conn is not None:
            conn.close()


def _redis_status():
    client = None
    try:
        client = redis.Redis.from_url(settings.REDIS_URL, socket_connect_timeout=1, socket_timeout=1, retry=Retry(NoBackoff(), 0))
        return bool(client.ping())
    except redis.RedisError:
        return False
    finally:
        if client is not None:
            client.close()


def dependency_status():
    try:
        expected_heads = migration_heads()
    except Exception:  # noqa: BLE001 - a missing/unreadable migration set cannot be reported ready
        expected_heads = None
    db_up, schema_current = _database_status(expected_heads)
    return {"database": db_up, "migrations": schema_current, "redis": _redis_status()}
