"""Read-only membership CSV previews for an existing ordinary group."""

import pytest

from backend.app.admin_roles.models import AdminRoleAssignment, GroupAdminRole
from backend.app.audit.model import AuditEvent
from backend.app.groups.model import Group, user_group_association
from backend.app.provisioning.models import ProvisioningTask
from backend.app.recipes.models import RecipeFolder, RecipeOutbox
from backend.app.users.model import User
from tests.conftest import Api, make_user
from tests.recipe_helpers import definition, make_recipe, step
from tests.test_tenancy import b_session, tenant_b  # noqa: F401


def group_path(actor):
    result = actor.post("/admin/groups", {"name": "CSV preview fixture"})
    assert result.status_code == 201
    return f"/admin/groups/{result.json()['id']}"


def preview(actor, path, csv):
    return actor.post(path + "/members/import-preview", {"csv": csv})


def test_group_admin_previews_rows_without_membership_audit_or_outbox_changes(super_admin, db):
    group_admin = make_user(db, "group-manager@example.com", admin=True, roles=["group_admin"])
    api = Api()
    assert api.login(group_admin.email).status_code == 200
    candidate = make_user(db, "wide@example.test", username="wide-alias")
    existing = make_user(db, "inside@example.test")
    path = group_path(super_admin)
    assert api.post(path + "/members", {"user_id": existing.id}).status_code == 201
    before = api.get(path).json()
    assert before["member_csv_preview_eligible"] is True

    def counts():
        return tuple(db.query(model).count() for model in (User, AuditEvent, RecipeOutbox, ProvisioningTask)) + (
            db.query(user_group_association).count(),
        )

    make_recipe(super_admin, definition("group.member_added", [step("s1", "log", {"message": "fixture"})]),
                "CSV preview listener")
    initial_counts = counts()
    response = preview(api, path, f"\ufeffid,email,username\r\n{candidate.id},WIDE@EXAMPLE.TEST,WIDE-ALIAS\r\n{existing.id},,\r\n")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"total": 2, "results": [
        {"line": 2, "status": "eligible"}, {"line": 3, "status": "already_member"},
    ]}
    assert counts() == initial_counts
    assert api.get(path).json() == before


def test_conflicting_duplicate_missing_nonactive_and_delegated_rows_are_opaque(admin, db):
    duplicate = make_user(db, "duplicate@example.test")
    other = make_user(db, "other@example.test")
    staged = make_user(db, "staged@example.test")
    staged.status = "staged"
    delegated = make_user(db, "delegated@example.test")
    db.add(AdminRoleAssignment(user_id=delegated.id, role="group_admin"))
    db.commit()
    path = group_path(admin)
    csv = (
        f"id,email,username\n{duplicate.id},,\n,duplicate@example.test,\n"
        f"{other.id},duplicate@example.test,\ninvalid,other@example.test,\n"
        ",missing@example.test,\n,staged@example.test,\n,delegated@example.test,\n,,other\n"
    )
    response = preview(admin, path, csv)
    assert response.status_code == 200
    assert response.json() == {"total": 8, "results": [
        {"line": line, "status": "unavailable" if line < 9 else "eligible"} for line in range(2, 10)
    ]}
    assert admin.get(path).json()["members"] == []


def test_preview_only_resolves_current_tenant_and_never_falls_back(super_admin, db, tenant_b):
    local = make_user(db, "local@example.test", username="shared-alias")
    other = b_session(tenant_b)
    try:
        foreign = make_user(other, "foreign@example.test", username="shared-alias")
        foreign_group = Group(name="CSV preview fixture")
        other.add(foreign_group)
        other.commit()
        foreign_id, foreign_gid = foreign.id, foreign_group.id
    finally:
        other.close()

    path = group_path(super_admin)
    response = preview(super_admin, path, f"id,email,username\n,,SHARED-ALIAS\n{foreign_id},{local.email},\n,foreign@example.test,\n")
    assert response.status_code == 200
    assert response.json()["results"] == [
        {"line": 2, "status": "eligible"}, {"line": 3, "status": "unavailable"},
        {"line": 4, "status": "unavailable"},
    ]
    assert preview(super_admin, f"/admin/groups/{foreign_gid}", "username\nshared-alias\n").status_code == 404


def test_preview_respects_existing_write_access_and_rechecks_group_eligibility(super_admin, db):
    reader = make_user(db, "groups-reader@example.com", admin=True, roles=["read_only_admin"])
    api = Api()
    assert api.login(reader.email).status_code == 200
    path = group_path(super_admin)
    assert super_admin.get(path).json()["member_csv_preview_eligible"] is True
    assert api.get(path).json()["member_csv_preview_eligible"] is False
    assert preview(api, path, "username\nknown\n").status_code == 403

    gid = int(path.split("/")[-1])
    db.add(GroupAdminRole(group_id=gid, role="group_admin"))
    db.commit()
    assert preview(super_admin, path, "username\nknown\n").status_code == 403
    assert super_admin.get(path).json()["member_csv_preview_eligible"] is False

    for group in (Group(name="System group", is_system_group=True), Group(name="App access", group_type="app_access"),
                  Group(name="Recipe access")):
        db.add(group)
        db.flush()
        if group.name == "Recipe access":
            db.add(RecipeFolder(name="Fixture ACL", use_group_ids=[group.id]))
        db.commit()
        assert preview(super_admin, f"/admin/groups/{group.id}", "username\nknown\n").status_code == 403


@pytest.mark.parametrize("csv", [
    "email,groups\nnot-returned@example.test,Private group\n",
    "Username,username\na,b\n",
    "email\n",
    'email\n"not-returned@example.test\n',
    "username\n" + "missing\n" * 501,
])
def test_invalid_files_get_fixed_safe_errors(admin, csv):
    response = preview(admin, group_path(admin), csv)
    assert response.status_code == 422
    assert response.json()["detail"] in {
        "Use only id, email, or username columns and include at least one row.",
        "Could not read the CSV. Check its format and 500-row limit.",
    }


def test_exact_row_limit_is_supported(admin):
    response = preview(admin, group_path(admin), "username\n" + "missing\n" * 500)
    assert response.status_code == 200
    assert response.json()["total"] == 500
    assert response.json()["results"][-1] == {"line": 501, "status": "unavailable"}
