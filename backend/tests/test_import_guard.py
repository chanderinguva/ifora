import pytest
from sqlalchemy import text
from sqlalchemy.orm import Session

from backend.app.db import SessionLocal, engine
from backend.app.tenancy import Tenant, TenantContextMissing, default_tenant_id, tenant_session, unscoped
from backend.app.users.import_guard import try_lock_directory_mutation


@pytest.mark.parametrize("finish", ["commit", "rollback"])
def test_same_tenant_contention_and_transaction_release(finish):
    tid = default_tenant_id()
    with tenant_session(tid, strict=True) as first, tenant_session(tid, strict=True) as other:
        assert try_lock_directory_mutation(first) is True
        assert first.in_transaction()
        assert try_lock_directory_mutation(other) is False
        assert other.in_transaction()
        other.rollback()
        getattr(first, finish)()
        assert not first.in_transaction()
        assert try_lock_directory_mutation(other) is True


def test_different_tenants_can_lock_independently():
    tid = default_tenant_id()
    with SessionLocal() as setup:
        tenant = Tenant(slug="directory-guard-other", name="Other")
        setup.add(tenant)
        setup.commit()
        other_id = tenant.id

    with tenant_session(tid, strict=True) as first, tenant_session(other_id, strict=True) as other:
        assert try_lock_directory_mutation(first) is True
        assert try_lock_directory_mutation(other) is True


def test_lock_matches_existing_mixed_csv_namespace():
    tid = default_tenant_id()
    with tenant_session(tid, strict=True) as legacy, tenant_session(tid, strict=True) as new:
        assert legacy.execute(
            text("SELECT pg_try_advisory_xact_lock(:ns, :tenant)"),
            {"ns": 261127, "tenant": tid},
        ).scalar_one() is True
        assert try_lock_directory_mutation(new) is False
        new.rollback()
        legacy.rollback()
        assert try_lock_directory_mutation(new) is True
        assert legacy.execute(
            text("SELECT pg_try_advisory_xact_lock(:ns, :tenant)"),
            {"ns": 261127, "tenant": tid},
        ).scalar_one() is False


def test_starts_read_committed_without_committing():
    tid = default_tenant_id()
    with tenant_session(tid, strict=True) as db:
        assert not db.in_transaction()
        assert try_lock_directory_mutation(db) is True
        assert db.execute(text("SHOW transaction_isolation")).scalar_one() == "read committed"
        assert db.in_transaction()


def test_overrides_engine_serializable_default_and_releases_lock():
    tid = default_tenant_id()
    serializable_engine = engine.execution_options(isolation_level="SERIALIZABLE")
    with Session(bind=serializable_engine, info={"tenant_id": tid}) as db, tenant_session(
        tid, strict=True,
    ) as other:
        assert try_lock_directory_mutation(db) is True
        assert db.execute(text("SHOW transaction_isolation")).scalar_one() == "read committed"
        assert try_lock_directory_mutation(other) is False
        other.rollback()
        db.commit()
        assert try_lock_directory_mutation(other) is True


@pytest.mark.parametrize("tid", [None, True, "1", 0, -1, 2**31])
def test_rejects_invalid_scope_without_transaction(tid):
    with SessionLocal() as db:
        db.info["tenant_id"] = tid
        with pytest.raises(TenantContextMissing):
            try_lock_directory_mutation(db)
        assert not db.in_transaction()


def test_rejects_unscoped_without_transaction():
    with tenant_session(default_tenant_id(), strict=True) as db:
        with unscoped(db), pytest.raises(TenantContextMissing):
            try_lock_directory_mutation(db)
        assert not db.in_transaction()


def test_rejects_already_started_or_nested_transactions():
    with tenant_session(default_tenant_id(), strict=True) as db:
        with db.begin():
            with pytest.raises(RuntimeError, match="fresh session"):
                try_lock_directory_mutation(db)
            assert db.in_transaction()
            with db.begin_nested():
                with pytest.raises(RuntimeError, match="fresh session"):
                    try_lock_directory_mutation(db)
                assert db.in_nested_transaction()


def test_rejects_pending_and_leaves_pending_state_untouched():
    with tenant_session(default_tenant_id(), strict=True) as db:
        tenant = Tenant(slug="unstaged-guard", name="Not committed")
        db.add(tenant)
        with pytest.raises(RuntimeError, match="fresh session"):
            try_lock_directory_mutation(db)
        assert tenant in db.new
        assert tenant.id is None
        db.rollback()
    with SessionLocal() as observer:
        assert observer.query(Tenant).filter_by(slug="unstaged-guard").count() == 0


def test_rejects_connection_bound_session_without_finishing_external_transaction():
    with engine.connect() as conn, conn.begin() as transaction:
        with Session(bind=conn, info={"tenant_id": default_tenant_id()}) as db:
            with pytest.raises(RuntimeError, match="engine-bound"):
                try_lock_directory_mutation(db)
            assert not db.in_transaction()
            assert transaction.is_active
