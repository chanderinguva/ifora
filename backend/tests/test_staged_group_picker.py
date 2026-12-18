from backend.app.audit.model import AuditEvent
from backend.app.recipes.models import RecipeOutbox
from backend.app.users.model import User
from tests.conftest import make_user
from tests.recipe_helpers import definition, make_recipe, step


def test_manual_group_membership_leaves_staged_user_staged_and_emits_existing_audit(admin, db):
    user = make_user(db, "staged-fixture@example.com")
    user.status = "staged"
    db.commit()
    uid = user.id
    make_recipe(admin, definition("group.member_added", [step("s1", "log", {"message": "fixture"})]), "Fixture listener")
    response = admin.post("/admin/groups", {"name": "Ordinary fixture"})
    assert response.status_code == 201
    gid = response.json()["id"]
    assert admin.get(f"/admin/groups/{gid}").json()["staged_member_picker_eligible"] is True
    old_invites = db.query(AuditEvent).filter_by(action="USER_INVITED").count()
    old_outbox = db.query(RecipeOutbox).count()
    response = admin.post(f"/admin/groups/{gid}/members", {"user_id": uid, "staged_picker": True})
    assert response.status_code == 201
    assert response.json()["staged_member_picker_eligible"] is True
    assert [item["id"] for item in response.json()["members"]] == [uid]
    db.expire_all()
    assert db.get(User, uid).status == "staged"
    assert db.query(AuditEvent).filter_by(action="USER_INVITED").count() == old_invites
    audit = db.query(AuditEvent).filter_by(action="GROUP_MEMBER_ADDED", target_id=str(gid)).one()
    assert (audit.actor_id, audit.target_type, audit.event_metadata["user_id"]) == (str(admin.user.id), "group", uid)
    assert db.query(RecipeOutbox).count() == old_outbox + 1


def test_staged_intent_rechecks_group_protection_for_super_admin(super_admin, db):
    from backend.app.admin_roles.models import GroupAdminRole
    from backend.app.groups.model import Group

    group = Group(name="Team - Fixture")
    group.type = "team"
    user = make_user(db, "staged-fixture@example.com")
    user.status = "staged"
    db.add(group)
    db.commit()
    gid, uid = group.id, user.id
    group_path = f"/admin/groups/{gid}"
    assert super_admin.get(group_path).json()["staged_member_picker_eligible"] is True
    db.add(GroupAdminRole(group_id=gid, role="report_admin"))
    db.commit()

    rejected = super_admin.post(group_path + "/members", {"user_id": uid, "staged_picker": True})
    assert rejected.status_code == 409
    assert super_admin.get(group_path).json()["members"] == []
    assert super_admin.get(group_path).json()["staged_member_picker_eligible"] is False

    # Existing authorized API semantics are unchanged when the new opt-in is not supplied.
    legacy = super_admin.post(group_path + "/members", {"user_id": uid})
    assert legacy.status_code == 201
    assert legacy.json()["staged_member_picker_eligible"] is False


def test_staged_intent_rechecks_user_status_but_legacy_add_still_works(admin, db):
    user = make_user(db, "staged-fixture@example.com")
    user.status = "staged"
    db.commit()
    uid = user.id
    gid = admin.post("/admin/groups", {"name": "Ordinary fixture"}).json()["id"]
    group_path = f"/admin/groups/{gid}"
    assert admin.get(group_path).json()["staged_member_picker_eligible"] is True
    assert admin.patch(f"/admin/users/{uid}", {"status": "active"}).status_code == 200
    assert admin.post(group_path + "/members", {"user_id": uid, "staged_picker": True}).status_code == 409
    assert admin.get(group_path).json()["members"] == []
    assert admin.post(group_path + "/members", {"user_id": uid}).status_code == 201


def test_staged_picker_capability_excludes_nonregular_group_types(admin, db):
    from backend.app.groups.model import Group

    for index, (group_type, system) in enumerate((("other", True), ("app_access", False), ("role", False), ("push", False))):
        group = Group(name=f"Fixture {index}", is_system_group=system)
        group.type = group_type
        db.add(group)
        db.flush()
        group_id = group.id
        db.commit()
        response = admin.get(f"/admin/groups/{group_id}")
        assert response.status_code == 200
        assert response.json()["staged_member_picker_eligible"] is False


def test_staged_picker_excludes_recipe_acl_group(admin, db):
    from backend.app.groups.model import Group
    from backend.app.recipes.models import RecipeFolder

    group = Group(name="Ordinary fixture")
    db.add(group)
    db.flush()
    gid = group.id
    db.add(RecipeFolder(name="Synthetic ACL", use_group_ids=[gid]))
    db.commit()
    response = admin.get(f"/admin/groups/{gid}")
    assert response.status_code == 200
    assert response.json()["staged_member_picker_eligible"] is False
