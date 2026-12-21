"""Cross-tenant isolation (ADR 005, D5): every tenant-owned query and write is tenant-scoped, fail closed."""

import pytest
from sqlalchemy.exc import IntegrityError

from backend.app.db import SessionLocal
from backend.app.groups.model import Group
from backend.app.tenancy import (
    CrossTenantWrite,
    Tenant,
    TenantContextMissing,
    unscoped,
    use_tenant,
)
from backend.app.users.model import User
from tests.conftest import Api, STRONG, make_user


@pytest.fixture
def tenant_b():
    s = SessionLocal()
    with unscoped(s):
        t = Tenant(slug="acme", name="Acme")
        s.add(t)
        s.commit()
        tid = t.id
    s.close()
    yield tid
    # tenants survive the per-test TRUNCATE (the default tenant must); remove ours after its rows are gone
    from backend.app.db import engine

    from backend.app.db import Base

    with engine.begin() as conn:
        for t in reversed(Base.metadata.sorted_tables):  # children before parents
            if "tenant_id" in t.c and t.name != "tenants":
                conn.exec_driver_sql(f"DELETE FROM {t.name} WHERE tenant_id = %s", (tid,))
        conn.exec_driver_sql("DELETE FROM tenants WHERE id = %s", (tid,))


def b_session(tid):
    return use_tenant(SessionLocal(), tid)


def user_in(tid, email, **kw):
    s = b_session(tid)
    u = make_user(s, email, **kw)
    s.close()
    return u


def test_session_without_tenant_context_fails_closed():
    s = SessionLocal()
    with pytest.raises(TenantContextMissing):
        s.query(User).all()
    with pytest.raises(TenantContextMissing):
        s.add(User(email="x@example.com", username="x", first_name="a", last_name="b", password=STRONG))
        s.flush()
    s.rollback()
    s.close()


def test_queries_only_see_their_own_tenant(db, tenant_b):
    make_user(db, "a@example.com")
    user_in(tenant_b, "b@example.com")
    assert [u.email for u in db.query(User).all()] == ["a@example.com"]
    sb = b_session(tenant_b)
    assert [u.email for u in sb.query(User).all()] == ["b@example.com"]
    assert sb.query(User).filter(User.email == "a@example.com").first() is None
    sb.close()


def test_new_rows_are_stamped_and_cross_tenant_writes_rejected(db, tenant_b):
    u = make_user(db, "a@example.com")
    assert u.tenant_id != tenant_b
    sb = b_session(tenant_b)
    g = Group(name="g")
    sb.add(g)
    sb.commit()
    assert g.tenant_id == tenant_b
    try:
        foreign = User(email="z@example.com", username="z", first_name="a", last_name="b", password=STRONG)
        foreign.tenant_id = u.tenant_id
        sb.add(foreign)
        with pytest.raises(CrossTenantWrite):
            sb.flush()
    finally:
        sb.rollback()
        sb.close()


def test_email_is_unique_per_tenant_not_globally(db, tenant_b):
    make_user(db, "same@example.com")
    user_in(tenant_b, "same@example.com")  # allowed in another tenant
    with pytest.raises(IntegrityError):
        make_user(db, "same@example.com")
    db.rollback()


def test_bulk_delete_cannot_reach_other_tenants(db, tenant_b):
    make_user(db, "a@example.com")
    user_in(tenant_b, "b@example.com")
    assert db.query(User).delete(synchronize_session=False) == 1
    db.commit()
    s = SessionLocal()
    with unscoped(s):
        assert [u.email for u in s.query(User).all()] == ["b@example.com"]
    s.close()


def test_admin_api_cannot_see_or_touch_other_tenant_users(db, tenant_b, super_admin):
    other = user_in(tenant_b, "victim@example.com")
    assert all(u["email"] != "victim@example.com" for u in super_admin.get("/admin/users").json()["Resources"])
    assert super_admin.get(f"/admin/users/{other.id}").status_code == 404
    assert super_admin.patch(f"/admin/users/{other.id}", {"status": "deprovisioned"}).status_code == 404
    assert super_admin.delete(f"/admin/users/{other.id}").status_code == 404
    assert super_admin.post(f"/admin/users/{other.id}/password", {"new_password": STRONG}).status_code == 404


def test_other_tenant_user_cannot_log_in_here(tenant_b):
    user_in(tenant_b, "victim@example.com")
    assert Api().login("victim@example.com").status_code == 401


def test_audit_log_is_tenant_scoped(db, tenant_b, super_admin):
    s = b_session(tenant_b)
    from backend.app.audit.model import AuditAction, AuditEvent

    s.add(AuditEvent(AuditAction.LOGIN_SUCCESS, details="other-tenant-secret"))
    s.commit()
    s.close()
    body = super_admin.get("/admin/audit").text
    assert "other-tenant-secret" not in body


def test_aggregate_and_subquery_forms_are_scoped_too(db, tenant_b):
    """Regression: count()/select_from() once ignored the tenant filter and read every tenant."""
    from sqlalchemy import func, select

    make_user(db, "a@example.com")
    user_in(tenant_b, "b@example.com")
    assert db.query(User).count() == 1
    assert db.query(func.count(User.id)).scalar() == 1
    assert db.execute(select(func.count()).select_from(User)).scalar() == 1
    assert db.execute(select(func.count()).select_from(select(User).subquery())).scalar() == 1
    assert db.query(User).filter(User.id.in_(select(User.id))).count() == 1


def test_no_context_blocks_aggregates_too():
    from sqlalchemy import func, select

    s = SessionLocal()
    with pytest.raises(TenantContextMissing):
        s.query(User).count()
    with pytest.raises(TenantContextMissing):
        s.execute(select(func.count()).select_from(User))
    s.close()


def test_membership_rows_carry_their_tenant_and_cannot_cross_tenants(db, tenant_b):
    from sqlalchemy import insert, select
    from sqlalchemy.exc import DBAPIError

    from backend.app.groups.model import user_group_association as m

    u = make_user(db, "member-a@example.com")
    g = Group(name="ga")
    db.add(g)
    db.commit()
    db.execute(insert(m).values(user_id=u.id, group_id=g.id))      # tenant_id is filled by the database
    db.commit()
    assert db.execute(select(m.c.tenant_id)).scalar() == u.tenant_id

    sb = b_session(tenant_b)
    gb = Group(name="gb")
    sb.add(gb)
    sb.commit()
    gb_id = gb.id
    sb.close()
    from backend.app.db import engine

    with engine.connect() as conn:
        with pytest.raises(DBAPIError, match="same tenant"):
            conn.execute(insert(m).values(user_id=u.id, group_id=gb_id))


def test_core_statements_on_membership_are_scoped_to_the_session_tenant(db, tenant_b):
    """IFORA-18: the plain membership table is not an ORM entity, so Core statements get the tenant added for them."""
    from sqlalchemy import delete, func, insert, select

    from backend.app.groups.model import user_group_association as m

    u = make_user(db, "core-a@example.com")
    g = Group(name="core-ga")
    db.add(g)
    db.commit()
    db.execute(insert(m).values(user_id=u.id, group_id=g.id))
    db.commit()
    sb = b_session(tenant_b)
    ub = make_user(sb, "core-b@example.com")
    gb = Group(name="core-gb")
    sb.add(gb)
    sb.commit()
    sb.execute(insert(m).values(user_id=ub.id, group_id=gb.id))
    sb.commit()
    assert db.execute(select(func.count()).select_from(m)).scalar() == 1
    assert db.execute(select(m.c.user_id)).scalars().all() == [u.id]
    assert db.execute(delete(m).where(m.c.user_id == ub.id)).rowcount == 0  # B's row is out of reach
    assert db.execute(select(m.c.user_id).where(m.c.group_id.in_(select(m.c.group_id)))).scalars().all() == [u.id]
    assert sb.execute(select(func.count()).select_from(m)).scalar() == 1
    sb.close()


def test_membership_statements_without_a_tenant_context_fail_closed():
    from sqlalchemy import func, select

    from backend.app.groups.model import user_group_association as m

    s = SessionLocal()
    with pytest.raises(TenantContextMissing):
        s.execute(select(func.count()).select_from(m))
    s.close()


def test_directory_import_report_is_tenant_scoped(db, tenant_b, super_admin):
    from datetime import datetime, timezone
    from backend.app.audit.model import AuditAction, AuditEvent

    local = AuditEvent(AuditAction.USERS_IMPORTED, metadata={"rows": 1, "created": 1, "failed": 0, "invited": False})
    local.timestamp = datetime.now(timezone.utc)
    mixed = AuditEvent(AuditAction.USERS_MIXED_IMPORTED, metadata={"selected": 1, "created": 0, "updated": 1})
    mixed.timestamp = local.timestamp
    db.add_all([local, mixed])
    db.commit()
    other = b_session(tenant_b)
    try:
        remote = AuditEvent(AuditAction.USERS_IMPORTED, metadata={"rows": 500, "created": 500, "failed": 0, "invited": True})
        remote.timestamp = local.timestamp
        other_mixed = AuditEvent(AuditAction.USERS_MIXED_IMPORTED, metadata={"selected": 500, "created": 1, "updated": 499})
        other_mixed.timestamp = local.timestamp
        other.add_all([remote, other_mixed])
        other.commit()
    finally:
        other.close()
    response = super_admin.get("/admin/audit/reports/directory-imports")
    assert response.status_code == 200
    assert response.json()["total"] == 1
    assert [item["id"] for item in response.json()["items"]] == [local.id]
    response = super_admin.get("/admin/audit/reports/directory-imports", params={"mode": "mixed"})
    assert response.status_code == 200
    assert response.json()["total"] == 1
    assert [item["id"] for item in response.json()["items"]] == [mixed.id]


def test_existing_user_preview_resolves_existing_membership_in_same_tenant(db, tenant_b, super_admin):
    user = make_user(db, "local@example.com")
    group_id = super_admin.post("/admin/groups", {"name": "Preview team"}).json()["id"]
    other = b_session(tenant_b)
    try:
        other_user = make_user(other, "other@example.com")
        other.add(Group(name="Preview team"))
        other.commit()
        other_id = other_user.id
    finally:
        other.close()
    path = "/admin/users/update-preview"
    body = {"csv": f"id,groups\n{user.id},Preview team\n{other_id},Preview team\n"}
    result = super_admin.post(path, body).json()["results"]
    assert [row["status"] for row in result] == ["proposed", "unavailable"]
    assert result[0]["group_additions"] == ["Preview team"]
    assert super_admin.post(f"/admin/groups/{group_id}/members", {"user_id": user.id}).status_code in (200, 201)
    result = super_admin.post(path, body).json()["results"]
    assert [row["status"] for row in result] == ["unchanged", "unavailable"]


def test_existing_user_preview_only_resolves_local_aliases(db, tenant_b, super_admin):
    make_user(db, "local.preview@example.test", first_name="Old", username="same-alias")
    other = b_session(tenant_b)
    try:
        make_user(other, "other.preview@example.test", username="same-alias")
    finally:
        other.close()
    path = "/admin/users/update-preview"
    foreign = super_admin.post(path, {"csv": "email,first_name\nother.preview@example.test,New"}).json()["results"][0]
    assert foreign["status"] == "unavailable"
    local = super_admin.post(path, {"csv": "username,first_name\nSAME-ALIAS,New"}).json()["results"][0]
    assert local["status"] == "proposed"
    assert local["profile_changes"] == ["first_name"]
