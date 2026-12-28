"""IFORA-27 prerequisite: guarded callers may read a catalog without mutating it."""

import pytest

from backend.app.db import SessionLocal
from backend.app.profiles import catalog as cat
from backend.app.tenancy import Tenant, tenant_session, unscoped


def _count(db):
    return db.query(cat.ProfileAttribute.id).count()


def test_missing_defaults_does_not_seed_or_commit(db):
    assert _count(db) == 0
    transaction = db.get_transaction()
    with pytest.raises(cat.CatalogSnapshotUnavailable, match="incomplete or invalid"):
        cat.read_existing_catalog(db)
    assert db.get_transaction() is transaction and transaction.is_active
    assert _count(db) == 0
    with tenant_session(db.info["tenant_id"], strict=True) as observer:
        assert _count(observer) == 0


def test_snapshot_rejects_unscoped_and_dirty_session(db):
    cat.ensure_defaults(db)
    with SessionLocal() as no_scope:
        with pytest.raises(cat.CatalogSnapshotUnavailable, match="tenant-scoped"):
            cat.read_existing_catalog(no_scope)
    with unscoped(db):
        with pytest.raises(cat.CatalogSnapshotUnavailable, match="tenant-scoped"):
            cat.read_existing_catalog(db)

    title = db.query(cat.ProfileAttribute).filter_by(key="title").one()
    old = title.display_name
    db.autoflush = True  # even a caller with autoflush enabled must not write
    title.display_name = "Uncommitted title"
    transaction = db.get_transaction()
    with pytest.raises(cat.CatalogSnapshotUnavailable, match="before staging changes"):
        cat.read_existing_catalog(db)
    assert title in db.dirty and db.get_transaction() is transaction
    with tenant_session(db.info["tenant_id"], strict=True) as observer:
        assert observer.query(cat.ProfileAttribute).filter_by(key="title").one().display_name == old
    db.rollback()
    pending = cat.ProfileAttribute(key="unchecked", display_name="Unchecked", data_type="string")
    db.add(pending)
    with pytest.raises(cat.CatalogSnapshotUnavailable, match="before staging changes"):
        cat.read_existing_catalog(db)
    assert pending in db.new
    with tenant_session(db.info["tenant_id"], strict=True) as observer:
        assert observer.query(cat.ProfileAttribute).filter_by(key="unchecked").one_or_none() is None
    db.rollback()
    title = db.query(cat.ProfileAttribute).filter_by(key="title").one()
    db.delete(title)
    with pytest.raises(cat.CatalogSnapshotUnavailable, match="before staging changes"):
        cat.read_existing_catalog(db)
    assert title in db.deleted
    with tenant_session(db.info["tenant_id"], strict=True) as observer:
        assert observer.query(cat.ProfileAttribute).filter_by(key="title").one().display_name == old
    db.rollback()


def test_snapshot_rejects_nested_transaction(db):
    cat.ensure_defaults(db)
    with db.begin_nested() as savepoint:
        with pytest.raises(cat.CatalogSnapshotUnavailable, match="before staging changes"):
            cat.read_existing_catalog(db)
        assert db.get_nested_transaction() is savepoint and savepoint.is_active
    assert "title" in cat.read_existing_catalog(db)


def _add_enum(db, values):
    db.add(cat.ProfileAttribute(key="band", display_name="Band", data_type="enum",
                                enum_options=values, user_editable=False))
    db.commit()


def test_snapshot_is_tenant_local_and_detached(db):
    cat.ensure_defaults(db)
    _add_enum(db, ["A", "B"])
    before = cat.read_existing_catalog(db)
    assert before["band"].enum_options == ("A", "B")
    assert cat.coerce_value(before["band"], "A") == "A"

    second = Tenant(slug="snapshot-second", name="Snapshot Second", status="active")
    db.add(second)
    db.commit()
    with tenant_session(second.id, strict=True) as other:
        # A complete catalog for the first tenant must not satisfy the second tenant.
        with pytest.raises(cat.CatalogSnapshotUnavailable, match="incomplete or invalid"):
            cat.read_existing_catalog(other)
        assert _count(other) == 0
        cat.ensure_defaults(other)
        _add_enum(other, ["X", "Y"])
        other_snapshot = cat.read_existing_catalog(other)
        assert other_snapshot["band"].enum_options == ("X", "Y")
        assert other_snapshot["band"].id != before["band"].id
        assert cat.coerce_value(other_snapshot["band"], "X") == "X"
        with pytest.raises(cat.AttributeError_):
            cat.coerce_value(other_snapshot["band"], "A")

    # Update the same definition through a separate committed transaction, without changing
    # the original detached snapshot or the other tenant's definition.
    with tenant_session(db.info["tenant_id"], strict=True) as writer:
        attr = writer.query(cat.ProfileAttribute).filter_by(key="band").one()
        attr.enum_options = ["B", "C"]
        writer.commit()
    fresh = cat.read_existing_catalog(db)
    assert before["band"].enum_options == ("A", "B")
    assert fresh["band"].enum_options == ("B", "C")
    assert other_snapshot["band"].enum_options == ("X", "Y")
    assert cat.coerce_value(fresh["band"], "C") == "C"
    with pytest.raises(cat.AttributeError_):
        cat.coerce_value(fresh["band"], "A")


@pytest.mark.parametrize("malformed", [[], ["A", "A"], ["A", 1], {"A": "B"}, [" A ", "A"], [" A "]])
def test_invalid_enum_catalog_fails_closed_without_writes(db, malformed):
    cat.ensure_defaults(db)
    _add_enum(db, malformed)
    expected_count = _count(db)
    transaction = db.get_transaction()
    with pytest.raises(cat.CatalogSnapshotUnavailable, match="incomplete or invalid"):
        cat.read_existing_catalog(db)
    assert db.get_transaction() is transaction and transaction.is_active
    assert _count(db) == expected_count
    with tenant_session(db.info["tenant_id"], strict=True) as observer:
        assert observer.query(cat.ProfileAttribute).filter_by(key="band").one().enum_options == malformed
