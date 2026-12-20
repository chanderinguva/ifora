git: error: couldn't create cache file '/tmp/xcrun_db-Y4bdOfYq' (errno=Operation not permitted)
2026-12-19 22:43:13.202 xcodebuild[99366:45889765]  DVTFilePathFSEvents: Failed to start fs event stream.
2026-12-19 22:43:13.501 xcodebuild[99366:45889763] [MT] DVTDeveloperPaths: Failed to get length of DARWIN_USER_CACHE_DIR from confstr(3), error = Error Domain=NSPOSIXErrorDomain Code=5 "Input/output error". Using NSCachesDirectory instead.
git: warning: confstr() failed with code 5: couldn't get path of DARWIN_USER_TEMP_DIR; using /tmp instead
git: error: couldn't create cache file '/tmp/xcrun_db-1h1HPvpB' (errno=Operation not permitted)
2026-12-19 22:43:14.143 xcodebuild[99368:45889807]  DVTFilePathFSEvents: Failed to start fs event stream.
2026-12-19 22:43:14.300 xcodebuild[99368:45889805] [MT] DVTDeveloperPaths: Failed to get length of DARWIN_USER_CACHE_DIR from confstr(3), error = Error Domain=NSPOSIXErrorDomain Code=5 "Input/output error". Using NSCachesDirectory instead.
8c3c36bea304ab3aa59b57a8fd211224b5f167af
"""Mixed apply is explicitly reviewed and uses only ordinary disposable test users."""

from backend.app.audit.model import AuditEvent
from backend.app.users.model import User
from tests.conftest import make_user

PATH = "/admin/users/mixed-import"


def preview(admin, csv):
    response = admin.post(PATH + "/preview", {"csv": csv})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def test_mixed_import_review_then_apply_and_exact_retry(admin, db):
    old = make_user(db, "existing@example.com", first_name="Previous")
    same = make_user(db, "unchanged@example.com", first_name="Same")
    csv = ("action,id,email,username,first_name,last_name\n"
           f"update,{old.id},existing@example.com,,Changed,\n"
           ",,new@example.com,new.csv,New,Account\n"
           ",,unselected@example.com,not.selected,Unselected,Account\n"
           f"update,{same.id},unchanged@example.com,,Same,\n"
           "update,,missing@example.com,,Missing,Account\n")
    result = preview(admin, csv)
    assert [row["status"] for row in result["results"]] == ["update", "create", "create", "unchanged", "unavailable"]
    assert "existing@example.com" not in str(result) and "new@example.com" not in str(result)
    assert db.query(User).filter_by(email="new@example.com").count() == 0
    assert db.get(User, old.id).first_name == "Previous"
    body = {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [2, 3]}
    assert admin.post(PATH + "/apply", body).status_code == 422
    assert db.query(User).filter_by(email="new@example.com").count() == 0
    body["allow_create"] = True
    applied = admin.post(PATH + "/apply", body)
    assert applied.status_code == 200, applied.text
    receipt = applied.json()
    assert receipt["results"] == [{"line": 2, "status": "updated"}, {"line": 3, "status": "created"}]
    assert admin.post(PATH + "/apply", body).json() == receipt
    assert admin.post(PATH + "/apply", {**body, "selected_lines": [2]}).status_code == 409
    db.expire_all()
    assert db.get(User, old.id).first_name == "Changed"
    created = db.query(User).filter_by(email="new@example.com").one()
    assert created.status == "staged"
    assert db.query(User).filter_by(email="unselected@example.com").count() == 0
    assert db.query(User).filter_by(email="missing@example.com").count() == 0
    events = db.query(AuditEvent).filter(AuditEvent.event_metadata["import_id"].astext == receipt["import_id"]).all()
    assert len(events) == 3
    assert all(event.actor_id == str(admin.user.id) and event.event_metadata["source"] == "csv_mixed_import" for event in events)
    batch = next(event.event_metadata for event in events if event.action == "USERS_MIXED_IMPORTED")
    assert batch["outcomes"] == receipt["results"]
    counts = {"selected": 2, "eligible": 3, "created": 1, "updated": 1, "unchanged": 1, "excluded": 1, "eligible_unselected": 1}
    assert {key: batch[key] for key in counts} == counts
    assert {(event.action, event.target_id, event.event_metadata.get("line")) for event in events} == {
        ("USER_UPDATED", str(old.id), 2), ("USER_CREATED", str(created.id), 3), ("USERS_MIXED_IMPORTED", None, None),
    }
    assert db.query(AuditEvent).filter_by(action="USERS_IMPORTED").count() == 0


def test_mixed_preview_does_not_create_unknown_explicit_updates_or_conflicts(admin, db):
    a = make_user(db, "one@example.com")
    other = make_user(db, "other@example.com")
    csv = ("action,id,email,first_name,last_name,groups\n"
           "update,,missing@example.com,Missing,Test,\n"
           f",{a.id},other@example.com,Conflict,Test,\n"
           f",{a.id},,One,Test,\n"
           ",,one@example.com,One,Test,\n"
           f",{other.id},,Other,Test,Unknown team\n")
    result = preview(admin, csv)
    assert [row["status"] for row in result["results"]] == ["unavailable"] * 5


def test_mixed_apply_requires_reapproval_after_normal_user_edit(admin, db):
    user = make_user(db, "existing@example.com", first_name="Previous")
    csv = f"id,first_name\n{user.id},Proposed\n"
    result = preview(admin, csv)
    assert result["results"][0]["status"] == "update"
    assert admin.patch(f"/admin/users/{user.id}", {"first_name": "Normal edit"}).status_code == 200
    apply = admin.post(PATH + "/apply", {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [2]})
    assert apply.status_code == 409
    assert db.query(AuditEvent).filter_by(action="USERS_MIXED_IMPORTED").count() == 0
    db.expire_all()
    assert db.get(User, user.id).first_name == "Normal edit"


def test_mixed_apply_racing_same_valid_approval_records_one_receipt(admin, db):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from tests.conftest import Api

    csv = "email,username,first_name,last_name\nnew@example.com,new.csv,New,Account\n"
    result = preview(admin, csv)
    body = {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [2], "allow_create": True}
    second = Api()
    assert second.login(admin.user.email).status_code == 200
    barrier = Barrier(2)

    def apply_from(client):
        barrier.wait(timeout=5)
        return client.post(PATH + "/apply", body)

    with ThreadPoolExecutor(2) as executor:
        first = executor.submit(apply_from, admin)
        other = executor.submit(apply_from, second)
        responses = [first.result(timeout=20), other.result(timeout=20)]
    assert any(response.status_code == 200 for response in responses)
    assert all(response.status_code in (200, 409) for response in responses)
    replay = admin.post(PATH + "/apply", body)
    assert replay.status_code == 200
    assert all(response.json() == replay.json() for response in responses if response.status_code == 200)
    assert db.query(AuditEvent).filter_by(action="USERS_MIXED_IMPORTED").count() == 1
    assert db.query(User).filter_by(email="new@example.com").count() == 1


def test_mixed_apply_does_not_retry_create_after_normal_conflicting_creation(admin, db):
    from tests.conftest import STRONG

    csv = "email,username,first_name,last_name\nnew@example.com,new.csv,New,Account\n"
    result = preview(admin, csv)
    assert result["results"][0]["status"] == "create"
    admin_response = admin.post("/admin/users", {"email": "new@example.com", "username": "new.csv",
                                                 "first_name": "Existing", "last_name": "Account", "password": STRONG})
    assert admin_response.status_code == 201, admin_response.text
    applied = admin.post(PATH + "/apply", {"csv": csv, "plan_id": result["plan_id"],
                                             "selected_lines": [2], "allow_create": True})
    assert applied.status_code == 409
    assert db.query(AuditEvent).filter_by(action="USERS_MIXED_IMPORTED").count() == 0
    assert db.query(User).filter_by(email="new@example.com").one().first_name == "Existing"


def test_mixed_preview_does_not_partially_apply_a_group_row(admin, db):
    user = make_user(db, "existing@example.com", first_name="Previous")
    group = admin.post("/admin/groups", {"name": "Ordinary"}).json()["id"]
    csv = f"id,first_name,groups\n{user.id},Proposed,Ordinary\n"
    row = preview(admin, csv)["results"][0]
    assert row["status"] == "unavailable" and row["profile_changes"] == row["group_additions"] == []
    assert admin.post(f"/admin/groups/{group}/members", {"user_id": user.id}).status_code == 201
    row = preview(admin, csv)["results"][0]
    assert row["status"] == "update" and row["profile_changes"] == ["first_name"] and row["group_additions"] == []


def test_mixed_apply_rolls_back_new_user_when_receipt_cannot_be_written(admin, db, monkeypatch):
    from fastapi import HTTPException
    from backend.app.users import mixed_csv

    csv = "email,username,first_name,last_name\nnew@example.com,new.csv,New,Account\n"
    result = preview(admin, csv)
    real_record = mixed_csv.record

    def record(db, action, *args):
        if action.value == "USERS_MIXED_IMPORTED":
            raise HTTPException(409, detail="Disposable receipt fault")
        return real_record(db, action, *args)

    monkeypatch.setattr(mixed_csv, "record", record)
    response = admin.post(PATH + "/apply", {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [2], "allow_create": True})
    assert response.status_code == 409
    assert db.query(User).filter_by(email="new@example.com").count() == 0
    assert db.query(AuditEvent).filter(AuditEvent.event_metadata["source"].astext == "csv_mixed_import").count() == 0


def test_mixed_apply_rechecks_enabled_recipe_before_writing(admin, db):
    from tests.recipe_helpers import definition, make_recipe, step

    csv = "email,username,first_name,last_name\nnew@example.com,new.csv,New,Account\n"
    result = preview(admin, csv)
    assert result["results"][0]["status"] == "create"
    make_recipe(admin, definition("user.created", [step("s1", "log", {"message": "fixture"})]), "Fixture listener")
    assert preview(admin, csv)["results"][0]["status"] == "unavailable"
    response = admin.post(PATH + "/apply", {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [2], "allow_create": True})
    assert response.status_code == 409
    assert db.query(User).filter_by(email="new@example.com").count() == 0


def test_mixed_apply_does_not_overwrite_ordinary_concurrent_user_edit(admin, db, monkeypatch):
    from backend.app.users import mixed_csv
    from tests.conftest import Api

    user = make_user(db, "existing@example.com", first_name="Previous")
    csv = f"id,first_name\n{user.id},Proposed\n"
    result = preview(admin, csv)
    assert result["results"][0]["status"] == "update"
    other = Api()
    assert other.login(admin.user.email).status_code == 200
    resolve = mixed_csv._preview_targets
    wrote = False

    def resolve_then_edit(db, rows):
        nonlocal wrote
        matched = resolve(db, rows)
        if not wrote:
            wrote = True
            response = other.patch(f"/admin/users/{user.id}", {"first_name": "Concurrent edit"})
            assert response.status_code == 200
        return matched

    monkeypatch.setattr(mixed_csv, "_preview_targets", resolve_then_edit)
    response = admin.post(PATH + "/apply", {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [2]})
    assert wrote and response.status_code == 409
    db.expire_all()
    assert db.get(User, user.id).first_name == "Concurrent edit"
    assert db.query(AuditEvent).filter_by(action="USERS_MIXED_IMPORTED").count() == 0


def test_mixed_apply_respects_normal_import_role_change(super_admin, admin, db):
    from tests.test_admin_roles import give

    user = make_user(db, "existing@example.com", first_name="Previous")
    csv = f"id,first_name\n{user.id},Proposed\n"
    result = preview(admin, csv)
    give(super_admin, admin, "help_desk_admin")
    assert admin.post(PATH + "/preview", {"csv": csv}).status_code == 403
    assert admin.post(PATH + "/apply", {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [2]}).status_code == 403
    assert db.query(AuditEvent).filter_by(action="USERS_MIXED_IMPORTED").count() == 0


def test_mixed_create_requires_both_explicit_identity_values(admin, db, monkeypatch):
    from backend.app.config import settings

    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "fixture.example")
    csv = ("email,username,first_name,last_name\n"
           "only-mail@example.com,,Only,Email\n"
           ",only.user,Only,Username\n"
           "BOTH@EXAMPLE.COM,BOTh.Username,Both,Explicit\n")
    result = preview(admin, csv)
    assert [row["status"] for row in result["results"]] == ["unavailable", "unavailable", "create"]
    error = "A new user needs valid names and both an explicit email and username that are not in use."
    assert all(row["errors"] == [error] for row in result["results"][:2])
    assert not any(value in str(result) for value in ("only-mail", "only.user", "BOTH@EXAMPLE.COM", "BOTh.Username"))
    response = admin.post(PATH + "/apply", {"csv": csv, "plan_id": result["plan_id"], "selected_lines": [4], "allow_create": True})
    assert response.status_code == 200, response.text
    user = db.query(User).filter_by(email="both@example.com").one()
    assert user.username == "both.username" and user.status == "staged"
