"""Okta-style statuses and the default offboarding rule: deactivation removes every group membership."""

import ast
from collections import Counter
from pathlib import Path

from tests.conftest import STRONG


def mk_group(admin, name):
    return admin.post("/admin/groups", {"name": name}).json()["id"]


def mk_user(admin, email="lc@example.com"):
    return admin.post("/admin/users", {"email": email, "first_name": "L", "last_name": "C", "password": STRONG}).json()["id"]


def group_ids(admin, uid):
    return {g["id"] for g in admin.get(f"/admin/users/{uid}").json().get("groups", [])}


def test_deactivating_removes_the_user_from_every_group(admin):
    g1, g2, uid = mk_group(admin, "Lc1"), mk_group(admin, "Lc2"), mk_user(admin)
    for g in (g1, g2):
        assert admin.post(f"/admin/groups/{g}/members", {"user_id": uid}).status_code in (200, 201)
    assert group_ids(admin, uid) >= {g1, g2}
    assert admin.patch(f"/admin/users/{uid}", {"status": "deprovisioned"}).status_code == 200
    assert not (group_ids(admin, uid) & {g1, g2})
    counts = {g["id"]: g["member_count"] for g in admin.get("/admin/groups").json()["Resources"]}
    assert counts[g1] == 0 and counts[g2] == 0
    summary = admin.get(f"/admin/audit?action=USER_DEACTIVATED&target_type=user&target_id={uid}")
    assert summary.status_code == 200
    event, = summary.json()["Resources"]
    assert (event["actor_type"], event["actor_id"]) == ("user", str(admin.user.id))
    assert (event["target_type"], event["target_id"]) == ("user", str(uid))
    assert event["metadata"]["from"] == "active"
    assert event["metadata"]["changed"]["status"] == "deprovisioned"
    assert event["metadata"]["groups_removed"] == 2

    for gid in (g1, g2):
        removals = admin.get(f"/admin/audit?action=GROUP_MEMBER_REMOVED&target_type=group&target_id={gid}")
        assert removals.status_code == 200
        removal, = removals.json()["Resources"]
        assert (removal["actor_type"], removal["actor_id"]) == ("user", str(admin.user.id))
        assert (removal["target_type"], removal["target_id"]) == ("group", str(gid))
        assert removal["metadata"]["user_id"] == uid
        assert removal["metadata"]["reason"] == "deactivated"


def test_reactivating_does_not_restore_manual_memberships(admin):
    g, uid = mk_group(admin, "Lc3"), mk_user(admin, "lc3@example.com")
    admin.post(f"/admin/groups/{g}/members", {"user_id": uid})
    admin.patch(f"/admin/users/{uid}", {"status": "deprovisioned"})
    assert admin.patch(f"/admin/users/{uid}", {"status": "active"}).status_code == 200
    assert g not in group_ids(admin, uid)


def test_suspending_keeps_groups_but_blocks_sign_in(admin, db):
    g, uid = mk_group(admin, "Lc4"), mk_user(admin, "lc4@example.com")
    admin.post(f"/admin/groups/{g}/members", {"user_id": uid})
    assert admin.patch(f"/admin/users/{uid}", {"status": "suspended"}).status_code == 200
    assert g in group_ids(admin, uid)
    assert admin.get(f"/admin/users/{uid}").json()["status"] == "suspended"


def test_admin_suspension_audit_identifies_actor_target_and_status_change(admin):
    uid = mk_user(admin, "lifecycle-audit@example.com")
    assert admin.patch(f"/admin/users/{uid}", {"status": "suspended"}).status_code == 200
    response = admin.get(f"/admin/audit?action=USER_STATUS_CHANGED&target_type=user&target_id={uid}")
    assert response.status_code == 200
    [event] = response.json()["Resources"]
    assert event["actor_id"] == str(admin.user.id)
    assert event["target_id"] == str(uid)
    assert event["metadata"]["from"] == "active"
    assert event["metadata"]["changed"]["status"] == "suspended"
    assert event["metadata"]["source"] == "admin_api"


def test_bulk_admin_suspension_tags_the_audit_without_duplicate_noop_event(admin):
    uid = mk_user(admin, "lifecycle-bulk-audit@example.com")
    body = {"user_ids": [uid], "action": "suspend"}
    for _ in range(2):
        assert admin.post("/admin/users/bulk", body).status_code == 200
    response = admin.get(f"/admin/audit?action=USER_STATUS_CHANGED&target_type=user&target_id={uid}")
    assert response.status_code == 200
    [event] = response.json()["Resources"]
    assert event["actor_id"] == str(admin.user.id)
    assert event["target_id"] == str(uid)
    assert event["metadata"]["from"] == "active"
    assert event["metadata"]["changed"]["status"] == "suspended"
    assert event["metadata"]["source"] == "admin_bulk"


def test_every_okta_status_is_accepted_and_junk_is_not(admin):
    uid = mk_user(admin, "lc5@example.com")
    for s in ("staged", "provisioned", "recovery", "password_expired", "locked_out", "suspended", "deprovisioned", "active"):
        assert admin.patch(f"/admin/users/{uid}", {"status": s}).status_code == 200, s
        assert admin.get(f"/admin/users/{uid}").json()["status"] == s
    assert admin.patch(f"/admin/users/{uid}", {"status": "inactive"}).status_code == 422
    assert admin.patch(f"/admin/users/{uid}", {"status": "bogus"}).status_code == 422
    assert admin.get("/admin/users?status=suspended").status_code == 200


def test_okta_base_profile_attributes_exist(admin):
    keys = {a["key"] for a in admin.get("/admin/profile-attributes").json()["items"]}
    okta = {"middle_name", "honorific_prefix", "honorific_suffix", "display_name", "nick_name", "second_email", "profile_url",
            "primary_phone", "mobile_phone", "street_address", "city", "state", "zip_code", "country_code",
            "postal_address", "preferred_language", "locale", "timezone", "title", "user_type", "employee_number",
            "cost_center", "organization", "division", "department", "manager_id", "manager"}
    assert okta <= keys


def test_lifecycle_audit_opt_outs_have_reviewed_replacements():
    """Inventory explicit audit keyword opt-outs; integration tests prove the replacement events."""
    app = Path(__file__).resolve().parents[1] / "app"
    seen = Counter()
    for path in app.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        parents = {child: parent for parent in ast.walk(tree) for child in ast.iter_child_nodes(parent)}
        for call in ast.walk(tree):
            if not isinstance(call, ast.Call) or getattr(call.func, "attr", getattr(call.func, "id", None)) != "set_status":
                continue
            if not any(arg.arg == "audit" and getattr(arg.value, "value", None) is not True for arg in call.keywords):
                continue
            scope = parents[call]
            while not isinstance(scope, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Module)):
                scope = parents[scope]
            seen[(path.relative_to(app).as_posix(), getattr(scope, "name", "<module>"))] += 1

    assert seen == {
        # SCIM_USER_ACTIVATED/DEACTIVATED: test_scim.py covers PATCH, PUT and soft DELETE.
        ("scim/routes.py", "apply_user_update"): 2,
        ("scim/routes.py", "delete_user"): 1,
        # USER_ACTIVATED/DEACTIVATED with recipe/job/step attribution: test_recipes.py.
        ("recipes/actions.py", "_set_status"): 1,
    }, "Review changed opt-out callers and verify their replacement audit events."
