"""Opt-in transaction primitive for future coordinated directory writes.

Not wired into existing writers. It coordinates only cooperating transactions:
the caller must obtain it before eligibility reads, writes or other locks, use
the same tenant and connection until commit/rollback, and abort if unavailable.
It cannot establish that other code paths participate or that prior independent
sessions have not performed work.
"""

from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from backend.app.tenancy import TenantContextMissing

# Same two-integer transaction lock used by the existing mixed CSV importer.
_DIRECTORY_MUTATION_NAMESPACE = 261127


def try_lock_directory_mutation(db: Session) -> bool:
    """Begin a fresh READ COMMITTED unit of work and try its tenant lock.

    On False the caller must abandon this transaction (rollback/close), without
    performing the guarded work. On success the caller owns the transaction
    and releases the lock by committing or rolling it back. This helper never
    flushes or commits. It accepts only a fresh Engine-bound tenant session,
    not a session participating in an existing/external transaction.
    Callers must use the application's single-engine tenant_session/SessionLocal
    without per-mapper/table binds or custom routing. The helper does not detect
    arbitrary routing or prove that later writes use the locked connection.
    """
    tenant_id = db.info.get("tenant_id")
    if db.info.get("unscoped") or type(tenant_id) is not int or not 0 < tenant_id <= 2**31 - 1:
        raise TenantContextMissing("directory coordination needs an explicit tenant context")
    if (
        not db.is_active
        or db.in_transaction()
        or db.in_nested_transaction()
        or db.new
        or db.dirty
        or db.deleted
        or db.identity_map
    ):
        raise RuntimeError("directory coordination needs a fresh session")
    bind = db.get_bind()
    if not isinstance(bind, Engine) or bind.dialect.name != "postgresql":
        raise RuntimeError("directory coordination needs a PostgreSQL engine-bound session")

    with db.no_autoflush:
        conn = db.connection(execution_options={"isolation_level": "READ COMMITTED"})
        if conn.exec_driver_sql("SHOW transaction_isolation").scalar_one() != "read committed":
            raise RuntimeError("directory coordination needs READ COMMITTED")
        acquired = conn.execute(
            text("SELECT pg_try_advisory_xact_lock(:ns, :tenant)"),
            {"ns": _DIRECTORY_MUTATION_NAMESPACE, "tenant": tenant_id},
        ).scalar_one()
        if type(acquired) is not bool:
            raise RuntimeError("directory coordination lock result invalid")
        return acquired
