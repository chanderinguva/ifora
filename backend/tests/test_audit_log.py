"""System log: richer filters, the action catalogue, and a CSV export that is safe to open in a spreadsheet."""

import csv
import io
from datetime import datetime, timedelta, timezone

from backend.app.audit.model import AuditAction, AuditEvent
from tests.conftest import make_user


def test_actions_catalogue_lists_every_action(admin):
    items = admin.get("/admin/audit/actions").json()["items"]
    assert "LOGIN_SUCCESS" in items and "USER_STATUS_CHANGED" in items and "AUDIT_EXPORTED" in items


def test_filter_by_target_and_text(db, admin):
    u = make_user(db, "needle.user@example.com")
    admin.post("/admin/users/bulk", {"user_ids": [u.id], "action": "suspend"})
    r = admin.get(f"/admin/audit?target_type=user&target_id={u.id}").json()
    assert r["totalResults"] >= 1 and all(e["target_id"] == str(u.id) for e in r["Resources"])
    by_text = admin.get("/admin/audit?q=suspended").json()
    assert by_text["totalResults"] >= 1
    by_actor = admin.get("/admin/audit?q=admin@example.com").json()
    assert by_actor["totalResults"] >= 1
    assert admin.get("/admin/audit?q=zzzz-no-such-thing").json()["totalResults"] == 0


def test_filter_by_time_window(admin):
    now = datetime.now(timezone.utc)
    future = (now + timedelta(days=1)).isoformat()
    past = (now - timedelta(days=1)).isoformat()
    import urllib.parse as up
    assert admin.get("/admin/audit?since=" + up.quote(future)).json()["totalResults"] == 0
    assert admin.get("/admin/audit?since=" + up.quote(past)).json()["totalResults"] >= 1
    assert admin.get("/admin/audit?until=" + up.quote(past)).json()["totalResults"] == 0


def test_filters_reject_bad_input(admin):
    assert admin.get("/admin/audit?target_type=Robert'); DROP TABLE x;--").status_code == 422
    assert admin.get("/admin/audit?since=not-a-date").status_code == 422
    assert admin.get("/admin/audit?action=NOPE").status_code == 422


def test_export_csv_and_it_is_audited(admin):
    r = admin.get("/admin/audit/export?action=LOGIN_SUCCESS")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"] and r.headers["cache-control"] == "no-store"
    rows = list(csv.reader(io.StringIO(r.text)))
    assert rows[0][:3] == ["id", "timestamp", "actor_id"] and len(rows) >= 2
    assert all(row[5] == "LOGIN_SUCCESS" for row in rows[1:])
    logged = admin.get("/admin/audit?action=AUDIT_EXPORTED").json()
    assert logged["totalResults"] == 1 and logged["Resources"][0]["metadata"]["filters"]["action"] == "LOGIN_SUCCESS"


def test_csv_export_matches_filtered_system_log(db, admin):
    selected = make_user(db, "audit-selected@example.com")
    other = make_user(db, "audit-other@example.com")
    now = datetime.now(timezone.utc)
    matching = []
    for offset, uid in enumerate((selected.id, other.id, selected.id)):
        event = AuditEvent(AuditAction.USER_STATUS_CHANGED, target_type="user", target_id=str(uid))
        event.timestamp = now + timedelta(seconds=offset)
        db.add(event)
        db.flush()
        if uid == selected.id:
            matching.append(str(event.id))
    db.commit()

    filters = f"target_type=user&target_id={selected.id}"
    listing = admin.get(f"/admin/audit?{filters}")
    export = admin.get(f"/admin/audit/export?{filters}")
    assert listing.status_code == export.status_code == 200
    events = listing.json()["Resources"]
    rows = list(csv.DictReader(io.StringIO(export.text)))
    assert len(events) == len(rows) == 2
    assert [row["id"] for row in rows] == [str(event["id"]) for event in events] == matching[::-1]
    assert all(row["target_id"] == str(selected.id) for row in rows)


def test_exact_utc_window_matches_system_log_and_csv(db, admin):
    selected = make_user(db, "audit-window-selected@example.com")
    other = make_user(db, "audit-window-other@example.com")
    start = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)
    end = start + timedelta(minutes=1)
    matches = []
    for target_id, timestamp, in_window in (
        (selected.id, start - timedelta(seconds=1), False),
        (selected.id, start, True),
        (other.id, start + timedelta(seconds=30), False),
        (selected.id, end, True),
        (selected.id, end + timedelta(seconds=1), False),
    ):
        event = AuditEvent(AuditAction.USER_STATUS_CHANGED, target_type="user", target_id=str(target_id))
        event.timestamp = timestamp
        db.add(event)
        db.flush()
        if in_window:
            matches.append(str(event.id))
    db.commit()

    filters = {
        "target_type": "user",
        "target_id": selected.id,
        "since": start.isoformat().replace("+00:00", "Z"),
        "until": end.isoformat().replace("+00:00", "Z"),
    }
    listing = admin.get("/admin/audit", params=filters)
    export = admin.get("/admin/audit/export", params=filters)
    assert listing.status_code == export.status_code == 200
    events = listing.json()
    rows = list(csv.DictReader(io.StringIO(export.text)))
    assert events["totalResults"] == 2
    assert [str(event["id"]) for event in events["Resources"]] == [row["id"] for row in rows] == matches[::-1]


def test_export_neutralises_spreadsheet_formulas():
    from backend.app.audit.routes import _csv_cell

    for evil in ("=1+1", "+1", "-1", "@SUM(A1)", "\tx"):
        assert _csv_cell(evil).startswith("'")
    assert _csv_cell("plain") == "plain" and _csv_cell(None) == ""


def test_audit_endpoints_require_admin(member):
    for path in ("/admin/audit", "/admin/audit/actions", "/admin/audit/export"):
        assert member.get(path).status_code == 403


def test_directory_import_report_projects_only_retained_summaries(db, admin, super_admin, member):
    from tests.test_admin_roles import give

    path = "/admin/audit/reports/directory-imports"
    now = datetime.now(timezone.utc)
    valid = {"rows": 3, "created": 1, "failed": 2, "invited": False, "import_id": "not-public",
             "sha256": "not-public", "email": "not-public"}
    old = AuditEvent(AuditAction.USERS_IMPORTED, metadata=valid)
    old.timestamp = now - timedelta(days=8)
    future = AuditEvent(AuditAction.USERS_IMPORTED, metadata=valid)
    future.timestamp = now + timedelta(days=1)
    current = [AuditEvent(AuditAction.USERS_IMPORTED, metadata=valid) for _ in range(25)]
    malformed = AuditEvent(AuditAction.USERS_IMPORTED, metadata={**valid, "created": True})
    legacy = AuditEvent(AuditAction.USERS_IMPORTED, metadata={"rows": 0, "created": 0, "failed": 0, "invited": True})
    for event in [*current, malformed, legacy]:
        event.timestamp = now
    db.add_all([old, future, *current, malformed, legacy, AuditEvent(AuditAction.USER_CREATED, metadata=valid)])
    db.commit()

    assert member.get(path).status_code == 403
    give(super_admin, admin, "help_desk_admin")
    assert admin.get(path).status_code == 403
    give(super_admin, admin, "report_admin")
    response = admin.get(path)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    first = response.json()
    assert first["total"] == 27 and len(first["items"]) == 25
    assert [item["id"] for item in first["items"]] == [legacy.id, malformed.id, *[event.id for event in reversed(current[2:])]]
    assert first["items"][0]["counts"] == {"processed": 0, "created": 0, "not_created": 0, "invitations_requested": True}
    assert first["items"][1]["counts"] is None
    assert first["items"][2]["counts"] == {"processed": 3, "created": 1, "not_created": 2, "invitations_requested": False}
    assert all(set(item) == {"id", "timestamp", "counts"} for item in first["items"])
    assert "not-public" not in response.text and "sha256" not in response.text
    assert [item["id"] for item in admin.get(path + "?days=30&page=2").json()["items"]] == [current[1].id, current[0].id, old.id]
    arriving = AuditEvent(AuditAction.USERS_IMPORTED, metadata=valid)
    arriving.timestamp = datetime.now(timezone.utc)
    db.add(arriving)
    db.commit()
    anchored = admin.get(path, params={"page": 2, "as_of": first["as_of"]}).json()
    assert anchored["total"] == 27
    assert [item["id"] for item in anchored["items"]] == [current[1].id, current[0].id]
    assert admin.get(path, params={"as_of": "2020-01-01T00:00:00Z"}).status_code == 422
    assert admin.get(path + "?days=8").status_code == 422
    assert admin.get(path + "?page=0").status_code == 422


def test_directory_import_mixed_mode_is_filtered_anchored_and_counts_only(db, admin, super_admin, member):
    from tests.test_admin_roles import give

    path = "/admin/audit/reports/directory-imports"
    now = datetime.now(timezone.utc)
    valid = {"selected": 3, "created": 1, "updated": 2, "import_id": "not-public",
             "outcomes": [{"line": 7, "email": "hidden@example.test"}], "unchanged": 1}

    def event(action, metadata, at=now):
        item = AuditEvent(action, metadata=metadata)
        item.timestamp = at
        db.add(item)
        return item

    legacy = event(AuditAction.USERS_IMPORTED, {"rows": 1, "created": 1, "failed": 0, "invited": False})
    event(AuditAction.USER_CREATED, valid)
    event(AuditAction.USER_UPDATED, valid)
    old = event(AuditAction.USERS_MIXED_IMPORTED, valid, now - timedelta(days=8))
    event(AuditAction.USERS_MIXED_IMPORTED, valid, now + timedelta(hours=1))
    current = [event(AuditAction.USERS_MIXED_IMPORTED, valid) for _ in range(25)]
    malformed = [
        event(AuditAction.USERS_MIXED_IMPORTED, metadata)
        for metadata in (None, {"selected": 1, "created": 1}, {**valid, "selected": 5},
                         {**valid, "created": True}, {**valid, "updated": "2"},
                         {**valid, "created": 1.0}, {"selected": 0, "created": -1, "updated": 1})
    ]
    zero = event(AuditAction.USERS_MIXED_IMPORTED, {"selected": 0, "created": 0, "updated": 0})
    db.commit()

    assert member.get(path, params={"mode": "mixed"}).status_code == 403
    give(super_admin, admin, "help_desk_admin")
    assert admin.get(path, params={"mode": "mixed"}).status_code == 403
    give(super_admin, admin, "report_admin")
    assert [item["id"] for item in admin.get(path).json()["items"]] == [legacy.id]
    assert [item["id"] for item in admin.get(path, params={"mode": "create_only"}).json()["items"]] == [legacy.id]
    assert admin.get(path, params={"mode": "all"}).status_code == 422

    count_before = db.query(AuditEvent).count()
    response = admin.get(path, params={"mode": "mixed"})
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    first = response.json()
    assert first["total"] == 33 and len(first["items"]) == 25
    assert [item["id"] for item in first["items"]] == [zero.id, *[e.id for e in reversed(malformed)], *[e.id for e in reversed(current[8:])]]
    assert all(set(item) == {"id", "timestamp", "mode", "counts", "mixed_counts"} for item in first["items"])
    assert all(item["mode"] == "mixed" and item["counts"] is None for item in first["items"])
    assert first["items"][0]["mixed_counts"] == {"selected": 0, "created": 0, "updated": 0}
    assert all(item["mixed_counts"] is None for item in first["items"][1:8])
    assert first["items"][8]["mixed_counts"] == {"selected": 3, "created": 1, "updated": 2}
    assert all(value not in response.text for value in ("not-public", "hidden@example.test", "outcomes", "unchanged"))
    assert db.query(AuditEvent).count() == count_before

    event(AuditAction.USERS_MIXED_IMPORTED, valid, datetime.now(timezone.utc))
    db.commit()
    second = admin.get(path, params={"mode": "mixed", "page": 2, "as_of": first["as_of"]}).json()
    assert second["total"] == 33 and second["as_of"] == first["as_of"]
    assert [item["id"] for item in second["items"]] == [item.id for item in reversed(current[:8])]
    longer = admin.get(path, params={"mode": "mixed", "page": 2, "days": 30, "as_of": first["as_of"]}).json()
    assert longer["total"] == 34 and longer["items"][-1]["id"] == old.id
