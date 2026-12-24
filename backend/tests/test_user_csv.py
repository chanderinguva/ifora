"""Users as CSV: export, template, import with a dry run."""

import csv
import io
from uuid import UUID

import pytest

from backend.app.audit.model import AuditEvent
from backend.app.config import settings
from backend.app.groups.model import Group
from backend.app.users.model import User
from backend.app.users import csv_routes
from tests.conftest import Api, make_user
from tests.test_tenancy import tenant_b  # noqa: F401
from tests.test_tenant_issuers import multi  # noqa: F401


def rows_of(text):
    return list(csv.DictReader(io.StringIO(text)))


def imp(a, text, **kw):
    r = a.post("/admin/users/import", {"csv": text, **kw})
    return r


HEAD = "first_name,last_name,username,email,user_type,department,groups\r\n"


def test_template_lists_the_columns_with_samples(admin):
    r = admin.get("/admin/users/import-template.csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv") and "attachment" in r.headers["content-disposition"]
    rows = rows_of(r.text)
    assert {"username", "email", "first_name", "last_name", "user_type", "groups"} <= set(rows[0]) and len(rows) == 2
    cols = admin.get("/admin/users/import-columns").json()
    assert cols["max_rows"] == 500 and [c["name"] for c in cols["columns"] if c["required"]] == ["first_name", "last_name"]


def test_template_imports_cleanly_as_a_dry_run(admin, db, monkeypatch):
    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "corp.example.com")
    db.add(Group(name="Team - Platform Engineering"))
    db.add(Group(name="Project - Migration 2027"))
    db.commit()
    r = imp(admin, admin.get("/admin/users/import-template.csv").text).json()
    assert r["dry_run"] is True and r["total"] == 2 and r["invalid"] == 0, r
    assert db.query(User).filter(User.email.like("%lovelace%")).count() == 0       # a dry run writes nothing


def test_export_roundtrip_columns_groups_and_no_secrets(admin, db):
    g = Group(name="Team - Ops")
    db.add(g)
    db.commit()
    u = make_user(db, "ex.one@example.com", first_name="Ex", last_name="One", username="ex.one")
    from sqlalchemy import insert
    from backend.app.groups.model import user_group_association

    db.execute(insert(user_group_association).values(user_id=u.id, group_id=g.id))
    db.commit()
    r = admin.get("/admin/users/export.csv?q=ex.one")
    assert r.status_code == 200
    (row,) = rows_of(r.text)
    assert row["email"] == "ex.one@example.com" and row["groups"] == "Team - Ops" and row["status"] == "active"
    assert "password" not in r.text.lower().split("\r\n")[0] and u.password_hash not in r.text
    assert db.query(AuditEvent).filter(AuditEvent.action == "USERS_EXPORTED").count() == 1


def test_export_neutralises_spreadsheet_formulas_and_import_undoes_it(admin, db):
    make_user(db, "form@example.com", first_name="=HYPERLINK(\"http://evil\")", last_name="Safe", username="form")
    out = admin.get("/admin/users/export.csv?q=form").text
    (row,) = rows_of(out)
    assert row["first_name"].startswith("'=")
    from backend.app.users import csvio

    assert csvio.unsafe(row["first_name"]) == '=HYPERLINK("http://evil")'


def test_import_creates_staged_users_with_attributes_and_groups(admin, db, monkeypatch):
    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "corp.example.com")
    db.add(Group(name="Team - Data"))
    db.commit()
    text = HEAD + "Ada,Lovelace,,,Employee,Engineering,Team - Data\r\nGrace,Hopper,grace.h,grace@example.com,Intern,Research,\r\n"
    r = imp(admin, text, dry_run=False).json()
    assert r["created"] == 2 and r["outcome"] == "staged", r
    ada = db.query(User).filter(User.email == "ada.lovelace@corp.example.com").one()
    assert ada.username == "ada.lovelace" and ada.status == "staged" and ada.get_profile_attributes()["department"] == "Engineering"
    assert [g.name for g in ada.groups] == ["Team - Data"]
    grace = db.query(User).filter(User.username == "grace.h").one()
    assert grace.get_profile_attributes()["user_type"] == "Intern" and grace.is_admin is False
    assert Api().login("ada.lovelace@corp.example.com", "anything").status_code in (401, 403)     # no usable password
    summary = db.query(AuditEvent).filter_by(action="USERS_IMPORTED").one()
    assert summary.actor_id == str(admin.user.id)
    assert (summary.target_type, summary.target_id) == ("user", None)
    counts = {key: summary.event_metadata[key] for key in ("rows", "created", "failed", "invited")}
    assert counts == {"rows": 2, "created": 2, "failed": 0, "invited": False}

    targets = {str(ada.id), str(grace.id)}
    creations = db.query(AuditEvent).filter_by(action="USER_CREATED", target_type="user").filter(AuditEvent.target_id.in_(targets)).all()
    assert len(creations) == 2
    assert {event.target_id for event in creations} == targets
    assert all(event.actor_id == str(admin.user.id) for event in creations)
    assert UUID(summary.event_metadata["import_id"]).version == 4
    assert summary.event_metadata["source"] == "csv_import"
    assert all(event.event_metadata["source"] == "csv_import" for event in creations)
    assert {event.event_metadata["import_id"] for event in creations} == {summary.event_metadata["import_id"]}
    assert "import_id" not in r



def test_a_bad_row_does_not_stop_the_good_ones_and_is_reported_by_line(admin, db, monkeypatch):
    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "corp.example.com")
    make_user(db, "taken@example.com", username="taken")
    text = (HEAD + "Good,One,,,Employee,,\r\n" + "Bad,Type,,,Wizard,,\r\n" + "Dup,Email,,taken@example.com,Employee,,\r\n"
            + "No,Group,,,Employee,,Nope\r\n" + "Dup,Name,taken,,Employee,,\r\n" + ",Missing,,,Employee,,\r\n")
    r = imp(admin, text, dry_run=False).json()
    assert r["created"] == 1 and r["invalid"] == 5
    by = {x["line"]: x for x in r["results"]}
    assert by[2]["created"] is True and by[2]["username"] == "good.one"
    assert by[3]["errors"] == ["User type must be one of: Employee, Contingent Worker, Intern, Service Account, Test Account, Shared Account, Agent Account"]
    summary = db.query(AuditEvent).filter_by(action="USERS_IMPORTED").one()
    creation = db.query(AuditEvent).filter_by(action="USER_CREATED").one()
    assert creation.event_metadata["import_id"] == summary.event_metadata["import_id"]
    assert summary.event_metadata["failed"] == 5
    assert "already in use" in by[4]["errors"][0] and "no group named" in by[5]["errors"][0] and "already in use" in by[6]["errors"][0] and by[7]["errors"]


def test_repeats_inside_a_file_and_re_importing_the_same_file_are_refused(admin, monkeypatch):
    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "corp.example.com")
    text = HEAD + "A,B,a.b,,Employee,,\r\nC,D,a.b,,Employee,,\r\n"
    r = imp(admin, text, dry_run=False).json()
    assert r["created"] == 1 and "repeated in this file" in r["results"][1]["errors"][0]
    again = imp(admin, text, dry_run=False)
    assert again.status_code == 409 and "already imported" in again.json()["detail"]
    assert imp(admin, text, dry_run=True).status_code == 200      # a dry run is always allowed


def test_header_problems_are_rejected_up_front(admin):
    assert imp(admin, "first_name,last_name,password\r\nA,B,x\r\n").status_code == 422
    assert imp(admin, "first_name,last_name,is_admin\r\nA,B,true\r\n").status_code == 422
    assert "Unknown column" in imp(admin, "first_name,last_name,salary\r\nA,B,1\r\n").json()["detail"]
    assert imp(admin, "first_name\r\nA\r\n").status_code == 422
    assert imp(admin, "first_name,last_name\r\n").status_code == 422
    assert imp(admin, "").status_code == 422
    assert imp(admin, "first_name,first_name,last_name\r\nA,B,C\r\n").status_code == 422


def test_row_limit_and_bom_and_read_only_columns(admin, monkeypatch):
    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "corp.example.com")
    big = "first_name,last_name\r\n" + "A,B\r\n" * 501
    assert imp(admin, big).status_code == 422
    ok = "﻿First Name,Last Name,Status,ID\r\nAnn,Bee,active,12\r\n"       # Excel BOM, spaced headers, exported read-only columns
    r = imp(admin, ok).json()
    assert r["valid"] == 1


def test_permissions(db, member):
    assert member.get("/admin/users/export.csv").status_code == 403
    assert member.post("/admin/users/import", {"csv": HEAD}).status_code == 403
    desk = make_user(db, "hd@example.com", admin=True, roles=["help_desk_admin"])
    a = Api()
    a.login(desk.email)
    assert a.get("/admin/users/export.csv").status_code == 200                # users READ
    assert a.get("/admin/users/import-template.csv").status_code == 200
    assert a.post("/admin/users/import", {"csv": HEAD + "A,B,,,,,\r\n", "dry_run": True}).status_code == 403   # cannot create users
    app = make_user(db, "app@example.com", admin=True, roles=["app_admin"])
    b = Api()
    b.login(app.email)
    assert b.get("/admin/users/export.csv").status_code == 200 and b.post("/admin/users/import", {"csv": HEAD}).status_code == 403


def test_preview_id_is_stable_and_allows_the_unchanged_import(admin, db):
    text = HEAD + "Plan,Fresh,plan.fresh,plan.fresh@example.com,Employee,,\r\n"
    first = imp(admin, text)
    assert first.status_code == 200
    plan_id = first.json()["plan_id"]
    assert len(plan_id) == 64
    assert imp(admin, text).json()["plan_id"] == plan_id
    assert db.query(User).filter_by(email="plan.fresh@example.com").count() == 0
    applied = imp(admin, text, dry_run=False, plan_id=plan_id)
    assert applied.status_code == 200 and applied.json()["created"] == 1
    assert db.query(User).filter_by(email="plan.fresh@example.com").one().status == "staged"


def test_changed_directory_eligibility_rejects_the_entire_preview_before_creating_users(admin, db):
    text = HEAD + (
        "Plan,One,plan.one,plan.one@example.com,Employee,,\r\n"
        "Plan,Two,plan.two,plan.two@example.com,Employee,,\r\n"
    )
    preview = imp(admin, text).json()
    assert preview["valid"] == 2
    make_user(db, "plan.one@example.com")
    audits_before = db.query(AuditEvent).filter_by(action="USERS_IMPORTED").count()
    rejected = imp(admin, text, dry_run=False, plan_id=preview["plan_id"])
    assert rejected.status_code == 409
    assert rejected.json()["detail"] == "The import preview is out of date. Check the file again."
    assert db.query(User).filter_by(email="plan.two@example.com").count() == 0
    assert db.query(AuditEvent).filter_by(action="USERS_IMPORTED").count() == audits_before


def test_group_resolution_and_invite_choice_are_part_of_the_preview(admin, db):
    group = Group(name="Preview Group")
    db.add(group)
    db.commit()
    text = HEAD + "Plan,Group,plan.group,plan.group@example.com,Employee,,Preview Group\r\n"
    preview = imp(admin, text).json()
    assert preview["valid"] == 1
    assert imp(admin, text, dry_run=False, plan_id=preview["plan_id"], send_invite=True).status_code == 409

    # The same name still resolves, but now to a different group than was previewed.
    group.name = "Former Preview Group"
    db.add(Group(name="Preview Group"))
    db.commit()
    assert imp(admin, text).json()["valid"] == 1
    assert imp(admin, text, dry_run=False, plan_id=preview["plan_id"]).status_code == 409
    assert db.query(User).filter_by(email="plan.group@example.com").count() == 0


def test_role_group_eligibility_change_stops_import_before_other_rows_apply(admin, db):
    from backend.app.admin_roles.models import GroupAdminRole

    group = Group(name="Later Protected")
    db.add(group)
    db.commit()
    text = HEAD + (
        "Plan,Plain,plan.plain,plan.plain@example.com,Employee,,\r\n"
        "Plan,Protected,plan.protected,plan.protected@example.com,Employee,,Later Protected\r\n"
    )
    before = imp(admin, text).json()
    assert before["valid"] == 2
    db.add(GroupAdminRole(group_id=group.id, role="report_admin"))
    db.commit()
    audit_count = db.query(AuditEvent).filter_by(action="USERS_IMPORTED").count()

    rejected = imp(admin, text, dry_run=False, plan_id=before["plan_id"])
    assert rejected.status_code == 409
    assert db.query(User).filter(User.email.in_(["plan.plain@example.com", "plan.protected@example.com"])).count() == 0
    assert db.query(AuditEvent).filter_by(action="USERS_IMPORTED").count() == audit_count
    fresh = imp(admin, text).json()
    assert fresh["valid"] == 1 and fresh["invalid"] == 1
    assert fresh["results"][1]["errors"] == ["groups: only a super administrator may assign members to 'Later Protected'"]



def test_csv_import_audit_id_is_per_apply_and_not_used_for_manual_or_preview(admin, db, monkeypatch):
    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "corp.example.com")
    text = HEAD + "Iris,Sample,,,Employee,,\r\n"
    assert imp(admin, text).status_code == 200
    assert db.query(AuditEvent).filter(AuditEvent.action.in_(["USER_CREATED", "USERS_IMPORTED"])).count() == 0
    for _ in range(2):
        assert imp(admin, text, dry_run=False, allow_repeat=True).json()["created"] == 1
    summaries = db.query(AuditEvent).filter_by(action="USERS_IMPORTED").all()
    creations = db.query(AuditEvent).filter_by(action="USER_CREATED").all()
    assert len(summaries) == len(creations) == 2
    assert len({row.event_metadata["sha256"] for row in summaries}) == 1
    ids = {row.event_metadata["import_id"] for row in summaries}
    assert len(ids) == 2 and {row.event_metadata["import_id"] for row in creations} == ids
    manual = admin.post("/admin/users", {"first_name": "Manual", "last_name": "Only", "generate_password": True})
    assert manual.status_code == 201
    event = db.query(AuditEvent).filter_by(action="USER_CREATED", target_id=str(manual.json()["id"])).one()
    assert "import_id" not in event.event_metadata and "source" not in event.event_metadata


def test_invited_csv_apply_correlates_existing_lifecycle_events(admin, db, monkeypatch):
    from backend.app.users import routes as user_routes

    email = "invite-fixture@example.com"
    sent, allowlisted = [], []

    def send_link(user, purpose, _token, _db):
        sent.append((user.id, purpose))
        return True

    def add_to_allowlist(address):
        allowlisted.append(address)
        return "disabled"

    monkeypatch.setattr(csv_routes.mailer, "configured", lambda: True)
    monkeypatch.setattr(user_routes.recovery_routes, "send_link", send_link)
    monkeypatch.setattr(user_routes.access_allowlist, "add", add_to_allowlist)
    text = HEAD + f"Iris,Invitation,iris.invitation,{email},Employee,,\r\n"
    audited = db.query(AuditEvent).filter(AuditEvent.action.in_(["USER_CREATED", "USER_INVITED", "USERS_IMPORTED"]))
    preview = imp(admin, text, send_invite=True)
    assert preview.status_code == 200 and preview.json()["valid"] == 1
    assert audited.count() == 0 and not sent and not allowlisted

    applied = imp(admin, text, dry_run=False, plan_id=preview.json()["plan_id"], send_invite=True)
    assert applied.status_code == 200
    receipt = applied.json()
    assert receipt["outcome"] == "invited" and receipt["created"] == 1
    user = db.query(User).filter_by(email=email).one()
    assert user.status == "provisioned"
    assert sent == [(user.id, "invite")] and allowlisted == [email]

    events = {event.action: event for event in audited.all()}
    assert audited.count() == len(events) == 3
    created, invited, summary = (events[action] for action in ("USER_CREATED", "USER_INVITED", "USERS_IMPORTED"))
    assert all(event.actor_id == str(admin.user.id) and event.target_type == "user" for event in events.values())
    assert created.target_id == invited.target_id == str(user.id) and summary.target_id is None
    assert summary.event_metadata["invited"] is True
    assert {key: summary.event_metadata[key] for key in ("rows", "created", "failed")} == {
        "rows": 1, "created": 1, "failed": 0,
    }
    assert created.event_metadata["source"] == summary.event_metadata["source"] == "csv_import"
    import_id = summary.event_metadata["import_id"]
    assert UUID(import_id).version == 4 and created.event_metadata["import_id"] == import_id


def test_csv_creation_keeps_import_id_if_summary_is_interrupted(admin, db, monkeypatch):
    monkeypatch.setattr(settings, "PRIMARY_EMAIL_DOMAIN", "corp.example.com")

    def stop_before_summary(*args, **kwargs):
        raise RuntimeError("synthetic summary interruption")

    monkeypatch.setattr(csv_routes, "record", stop_before_summary)
    with pytest.raises(RuntimeError, match="synthetic summary interruption"):
        imp(admin, HEAD + "Iris,Interrupted,,,Employee,,\r\n", dry_run=False)
    creation = db.query(AuditEvent).filter_by(action="USER_CREATED").one()
    assert creation.event_metadata["source"] == "csv_import"
    assert UUID(creation.event_metadata["import_id"]).version == 4
    assert db.query(AuditEvent).filter_by(action="USERS_IMPORTED").count() == 0


def test_existing_user_preview_proposes_changes_without_applying(admin, db):
    from backend.app.groups.model import user_group_association

    user = make_user(db, "existing@example.com", first_name="Old")
    group = Group(name="Preview team")
    db.add(group)
    db.commit()
    audit_count = db.query(AuditEvent).count()
    memberships = db.query(user_group_association).count()
    response = admin.post("/admin/users/update-preview", {"csv": f"id,first_name,last_name,groups\n{user.id},New,,Preview team\n"})
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == {"total": 1, "results": [{"line": 2, "status": "proposed", "errors": [],
                                                       "profile_changes": ["first_name"], "group_additions": ["Preview team"]}]}
    assert "New" not in response.text and "Old" not in response.text
    db.expire_all()
    assert db.get(User, user.id).first_name == "Old"
    assert db.query(user_group_association).count() == memberships
    assert db.query(AuditEvent).count() == audit_count
    assert admin.post("/admin/users/update-preview", {"csv": f"id,first_name\n{user.id},Old\n"}).json()["results"][0]["status"] == "unchanged"


def test_existing_user_preview_rejects_conflicts_duplicate_rows_and_rule_fields(admin, db):
    user = make_user(db, "existing@example.com")
    other = make_user(db, "other@example.com")
    text = f"id,email,department\n{user.id},other@example.com,\n{other.id},,Sales\n,,"  # blank rows are ignored
    # Separately exercise repeated IDs and known unsupported attribute, without returning submitted identity values.
    for value in [text, f"id,first_name\n{user.id},First\n{user.id},Second\n"]:
        response = admin.post("/admin/users/update-preview", {"csv": value})
        assert response.status_code == 200
        assert [row["status"] for row in response.json()["results"]] == ["unavailable", "unavailable"]
        assert "other@example.com" not in response.text and "Sales" not in response.text


def test_existing_user_preview_preserves_import_role_restriction(super_admin, admin):
    from tests.test_admin_roles import give

    give(super_admin, admin, "help_desk_admin")
    assert admin.post("/admin/users/update-preview", {"csv": "id,first_name\n1,New\n"}).status_code == 403



def test_existing_user_preview_does_not_offer_role_groups(admin, db):
    from backend.app.admin_roles.models import GroupAdminRole

    user = make_user(db, "existing@example.com")
    protected = Group(name="Protected preview team")
    db.add(protected)
    db.flush()
    db.add(GroupAdminRole(group_id=protected.id, role="report_admin"))
    db.commit()
    response = admin.post("/admin/users/update-preview", {"csv": f"id,groups\n{user.id},Protected preview team\n"})
    assert response.status_code == 200
    assert response.json()["results"][0]["status"] == "unavailable"
    assert response.json()["results"][0]["group_additions"] == []
    assert "Protected preview team" not in response.text


def test_existing_user_preview_handles_oversized_group_row_and_delegated_target(admin, db):
    from backend.app.admin_roles.models import AdminRoleAssignment

    oversized = make_user(db, "oversized@example.com")
    delegated = make_user(db, "delegated@example.com")
    ordinary = make_user(db, "ordinary@example.com")
    assert not delegated.is_admin
    group = Group(name="Preview team")
    db.add_all([group, AdminRoleAssignment(user_id=delegated.id, role="report_admin")])
    db.commit()
    too_many = ";".join(f"Group {index}" for index in range(21))
    text = f"id,first_name,groups\n{oversized.id},Name,{too_many}\n{delegated.id},Name,\n{ordinary.id},,Preview team\n"
    response = admin.post("/admin/users/update-preview", {"csv": text})
    assert response.status_code == 200
    rows = response.json()["results"]
    assert [row["status"] for row in rows] == ["unavailable", "unavailable", "proposed"]
    assert rows[2]["group_additions"] == ["Preview team"]


def test_existing_preview_accepts_either_identifier_without_returning_values(admin, db):
    user = make_user(db, "fixture.preview@example.test", username="fixture.preview", first_name="Original")
    audit = db.query(AuditEvent).count()
    for csv_text in [
        "email,first_name\nFIXTURE.PREVIEW@example.test,Proposed",
        "username,first_name\nFIXTURE.PREVIEW,Proposed",
        f"id,email,username,first_name\n{user.id},fixture.preview@example.test,fixture.preview,Proposed",
    ]:
        response = admin.post("/admin/users/update-preview", {"csv": csv_text})
        assert response.status_code == 200
        assert response.json() == {"total": 1, "results": [{
            "line": 2, "status": "proposed", "errors": [], "profile_changes": ["first_name"], "group_additions": [],
        }]}
        assert all(value not in response.text for value in ("fixture.preview", "Original", "Proposed"))
    db.expire_all()
    assert db.get(User, user.id).first_name == "Original"
    assert db.query(AuditEvent).count() == audit


def test_existing_preview_requires_agreement_and_rejects_alias_duplicate_rows(admin, db):
    user = make_user(db, "fixture.preview@example.test", username="fixture.preview")
    distinct = make_user(db, "fixture.other@example.test", username="fixture.other")
    for text in (
        f"id,email,username,first_name\n{distinct.id},{user.email},,New",
        f"id,email,username,first_name\nnot-an-id,{user.email},,New",
        f"id,email,username,first_name\n,{user.email},fixture.other,New",
        f"id,email,username,first_name\n,{user.email},unknown,New",
        "id,email,username,first_name\n,,,New",
        f"id,email,username,first_name\n{user.id},,,New\n,,{user.username},New",
    ):
        response = admin.post("/admin/users/update-preview", {"csv": text})
        assert response.status_code == 200
        for row in response.json()["results"]:
            assert row["status"] == "unavailable"
            assert row["profile_changes"] == row["group_additions"] == []
    missing = admin.post("/admin/users/update-preview", {"csv": "first_name\nNew"})
    assert missing.status_code == 422
    assert missing.json()["detail"] == "A CSV with an id, email, or username column and at least one row is required."


def test_existing_preview_rejects_ambiguous_case_normalized_username_even_with_valid_id(admin, db):
    a = make_user(db, "one.preview@example.test", username="Fixture.Collision")
    make_user(db, "two.preview@example.test", username="fixture.collision")
    response = admin.post("/admin/users/update-preview", {
        "csv": f"id,username,first_name\n{a.id},FIXTURE.COLLISION,New",
    })
    assert response.status_code == 200
    assert response.json()["results"][0] == {
        "line": 2, "status": "unavailable",
        "errors": ["Cannot preview this row. Check the user identifiers and the fields or groups provided."],
        "profile_changes": [], "group_additions": [],
    }


@pytest.mark.parametrize("mode", ["legacy", "mixed"])
def test_csv_creates_same_email_independently_in_second_tenant(db, multi, mode):
    """A legitimate tenant-B admin can import an ordinary local record with the same email."""
    from tests.test_tenancy import b_session
    from tests.test_tenant_issuers import client, host_of

    email = "shared.fixture@example.com"
    original = make_user(db, email, first_name="TenantA", username="shared.fixture")
    original_values = (original.id, original.first_name, original.last_name, original.status, original.email, original.username)
    with b_session(multi["b_id"]) as other:
        actor = make_user(other, "tenant-b-admin@example.com", admin=True)
        api = Api()
        api.c = client(host_of(multi["b_slug"]))
        assert api.login(actor.email).status_code == 200
        data = "first_name,last_name,username,email\nTenantB,Import,shared.fixture," + email + "\n"
        if mode == "legacy":
            reviewed = imp(api, data)
            assert reviewed.status_code == 200 and reviewed.json()["valid"] == 1
            applied = imp(api, data, dry_run=False, plan_id=reviewed.json()["plan_id"])
            assert applied.status_code == 200 and applied.json()["created"] == 1
        else:
            reviewed = api.post("/admin/users/mixed-import/preview", {"csv": data})
            assert reviewed.status_code == 200 and reviewed.json()["results"][0]["status"] == "create"
            applied = api.post("/admin/users/mixed-import/apply", {
                "csv": data, "plan_id": reviewed.json()["plan_id"], "selected_lines": [2], "allow_create": True,
            })
            assert applied.status_code == 200 and applied.json()["results"] == [{"line": 2, "status": "created"}]
        imported = other.query(User).filter_by(email=email).one()
        assert imported.id != original.id and imported.tenant_id == multi["b_id"]
        assert (imported.first_name, imported.last_name, imported.username, imported.status) == ("TenantB", "Import", "shared.fixture", "staged")
    db.expire_all()
    original = db.query(User).filter_by(email=email).one()
    assert (original.id, original.first_name, original.last_name, original.status, original.email, original.username) == original_values
