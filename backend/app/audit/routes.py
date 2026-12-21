"""Admin audit log and dashboard statistics."""

from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel
from sqlalchemy import String, cast, false, func, or_
from sqlalchemy.orm import Session

from backend.app.audit.model import AuditAction, AuditEvent
from backend.app.audit.service import record
from backend.app.auth.deps import require_admin
from backend.app.auth.session import Session as AuthSession
from backend.app.auth.session import SessionStatus
from backend.app.db import get_db
from backend.app.groups.model import Group, user_group_association
from backend.app.listing import ListParams, list_params, paginate, sortable
from backend.app.scim import filter as flt
from backend.app.users.model import User

router = APIRouter(prefix="/admin", tags=["audit"])

AUDIT_LIST_ATTRS = {
    "action": flt.Attr("str", AuditEvent.action), "actor_id": flt.Attr("str", AuditEvent.actor_id),
    "actor_type": flt.Attr("str", AuditEvent.actor_type), "target_type": flt.Attr("str", AuditEvent.target_type),
    "target_id": flt.Attr("str", AuditEvent.target_id), "timestamp": flt.Attr("date", AuditEvent.timestamp),
}
AUDIT_SORT = sortable(AUDIT_LIST_ATTRS, id=AuditEvent.id)

_ACTIONS = "^(" + "|".join(a.value for a in AuditAction) + ")$"


def _with_actor_email(db: Session, events):
    ids = {int(e.actor_id) for e in events if e.actor_id and e.actor_id.isdigit()}
    emails = {u.id: u.email for u in db.query(User.id, User.email).filter(User.id.in_(ids))} if ids else {}
    out = []
    for e in events:
        d = e.to_dict()
        d["actor_email"] = emails.get(int(e.actor_id)) if e.actor_id and e.actor_id.isdigit() else None
        out.append(d)
    return out


def _like(value: str) -> str:
    return "%" + value.lower().replace("\\", "").replace("%", "").replace("_", "") + "%"


def _filtered(
    db: Session, action, actor_id, target_type, target_id, q, since, until,
):
    """One filter for the list and the export, so what you see is what you download."""
    query = db.query(AuditEvent)
    if action:
        query = query.filter(AuditEvent.action == action)
    if actor_id:
        query = query.filter(AuditEvent.actor_id == str(actor_id))
    if target_type:
        query = query.filter(AuditEvent.target_type == target_type)
    if target_id:
        query = query.filter(AuditEvent.target_id == str(target_id))
    if since:
        query = query.filter(AuditEvent.timestamp >= since)
    if until:
        query = query.filter(AuditEvent.timestamp <= until)
    if q:
        like = _like(q)
        emails = [i for (i,) in db.query(User.id).filter(func.lower(User.email).like(like)).limit(200)]
        query = query.filter(or_(
            func.lower(AuditEvent.action).like(like),
            func.lower(cast(AuditEvent.event_metadata, String)).like(like),
            func.lower(func.coalesce(AuditEvent.actor_ip_address, "")).like(like),
            AuditEvent.actor_id.in_([str(i) for i in emails]) if emails else false(),
        ))
    return query


_FILTERS = dict(
    action=Query(None, pattern=_ACTIONS),
    actor_id=Query(None, ge=1),
    target_type=Query(None, max_length=50, pattern="^[a-z_]+$"),
    target_id=Query(None, max_length=255),
    q=Query(None, max_length=100),
    since=Query(None),
    until=Query(None),
)


@router.get("/audit")
def list_audit(
    action: Optional[str] = _FILTERS["action"],
    actor_id: Optional[int] = _FILTERS["actor_id"],
    target_type: Optional[str] = _FILTERS["target_type"],
    target_id: Optional[str] = _FILTERS["target_id"],
    q: Optional[str] = _FILTERS["q"],
    since: Optional[datetime] = _FILTERS["since"],
    until: Optional[datetime] = _FILTERS["until"],
    p: ListParams = Depends(list_params),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    query = _filtered(db, action, actor_id, target_type, target_id, q, since, until)
    return paginate(query, p, sort=AUDIT_SORT, default_order=[AuditEvent.timestamp.desc(), AuditEvent.id.desc()], tiebreak=AuditEvent.id,
                    filter_attrs=AUDIT_LIST_ATTRS, render=lambda rows: _with_actor_email(db, rows))


class DirectoryImportCounts(BaseModel):
    processed: int
    created: int
    not_created: int
    invitations_requested: bool


class MixedDirectoryImportCounts(BaseModel):
    selected: int
    created: int
    updated: int


DirectoryImportMode = Literal["create_only", "mixed"]


class DirectoryImportSummary(BaseModel):
    id: int
    timestamp: datetime
    counts: DirectoryImportCounts | None


class MixedDirectoryImportSummary(BaseModel):
    id: int
    timestamp: datetime
    mode: Literal["mixed"] = "mixed"
    counts: None = None
    mixed_counts: MixedDirectoryImportCounts | None


class DirectoryImportPage(BaseModel):
    items: list[MixedDirectoryImportSummary | DirectoryImportSummary]
    total: int
    as_of: datetime


def _directory_import_counts(metadata) -> DirectoryImportCounts | None:
    if not isinstance(metadata, dict):
        return None
    rows, created, failed, invited = (metadata.get(key) for key in ("rows", "created", "failed", "invited"))
    if any(type(value) is not int or value < 0 for value in (rows, created, failed)):
        return None
    if created + failed != rows or type(invited) is not bool:
        return None
    return DirectoryImportCounts(processed=rows, created=created, not_created=failed, invitations_requested=invited)


def _mixed_directory_import_counts(metadata) -> MixedDirectoryImportCounts | None:
    if not isinstance(metadata, dict):
        return None
    selected, created, updated = (metadata.get(key) for key in ("selected", "created", "updated"))
    if any(type(value) is not int or value < 0 for value in (selected, created, updated)):
        return None
    if selected != created + updated:
        return None
    return MixedDirectoryImportCounts(selected=selected, created=created, updated=updated)


@router.get("/audit/reports/directory-imports")
def directory_imports(
    response: Response,
    days: Literal["7", "30"] = "7",
    mode: DirectoryImportMode = "create_only",
    as_of: datetime | None = None,
    page: int = Query(1, ge=1, le=2_147_483_647),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
) -> DirectoryImportPage:
    """Read tenant-scoped import summaries without exposing raw audit metadata."""
    response.headers["Cache-Control"] = "no-store"
    now = datetime.now(timezone.utc)
    if as_of is not None and (as_of.utcoffset() is None or not now - timedelta(days=1) <= as_of <= now):
        raise HTTPException(status_code=422, detail="Report window expired or invalid; reload the first page.")
    end = now if as_of is None else as_of.astimezone(timezone.utc)
    mixed = mode == "mixed"
    action = AuditAction.USERS_MIXED_IMPORTED if mixed else AuditAction.USERS_IMPORTED
    query = db.query(AuditEvent.id, AuditEvent.timestamp, AuditEvent.event_metadata).filter(
        AuditEvent.action == action.value,
        AuditEvent.timestamp >= end - timedelta(days=int(days)),
        AuditEvent.timestamp <= end,
    )
    rows = query.order_by(AuditEvent.timestamp.desc(), AuditEvent.id.desc()).offset((page - 1) * 25).limit(25).all()
    return DirectoryImportPage(
        items=[
            MixedDirectoryImportSummary(id=row.id, timestamp=row.timestamp, mixed_counts=_mixed_directory_import_counts(row.event_metadata))
            if mixed else DirectoryImportSummary(id=row.id, timestamp=row.timestamp, counts=_directory_import_counts(row.event_metadata))
            for row in rows
        ],
        total=query.count(),
        as_of=end,
    )


@router.get("/audit/actions")
def audit_actions(_: User = Depends(require_admin)):
    return {"items": sorted(a.value for a in AuditAction)}


EXPORT_MAX = 10000


def _csv_cell(v) -> str:
    """Neutralise spreadsheet formula injection: audit fields can hold attacker-chosen text."""
    t = "" if v is None else str(v)
    return "'" + t if t[:1] in ("=", "+", "-", "@", "\t", "\r") else t


@router.get("/audit/export")
def export_audit(
    request: Request,
    action: Optional[str] = _FILTERS["action"],
    actor_id: Optional[int] = _FILTERS["actor_id"],
    target_type: Optional[str] = _FILTERS["target_type"],
    target_id: Optional[str] = _FILTERS["target_id"],
    q: Optional[str] = _FILTERS["q"],
    since: Optional[datetime] = _FILTERS["since"],
    until: Optional[datetime] = _FILTERS["until"],
    db: Session = Depends(get_db),
    actor: User = Depends(require_admin),
):
    """CSV of the filtered events (newest first, at most 10,000). The export itself is audited."""
    import csv
    import io
    import json

    from fastapi.responses import Response

    query = _filtered(db, action, actor_id, target_type, target_id, q, since, until)
    total = query.count()
    rows = _with_actor_email(db, query.order_by(AuditEvent.timestamp.desc(), AuditEvent.id.desc()).limit(EXPORT_MAX).all())
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["id", "timestamp", "actor_id", "actor_email", "actor_ip_address", "action", "target_type", "target_id", "metadata"])
    for e in rows:
        w.writerow([_csv_cell(x) for x in (e["id"], e["timestamp"], e["actor_id"], e["actor_email"], e["actor_ip_address"], e["action"],
                                           e["target_type"], e["target_id"], json.dumps(e["metadata"]) if e["metadata"] else "")])
    record(db, AuditAction.AUDIT_EXPORTED, request, actor, None, "audit", {"rows": len(rows), "matched": total, "filters": {
        k: str(v) for k, v in dict(action=action, actor_id=actor_id, target_type=target_type, target_id=target_id, q=q, since=since, until=until).items() if v}})
    db.commit()
    return Response(buf.getvalue(), media_type="text/csv; charset=utf-8", headers={
        "Content-Disposition": 'attachment; filename="audit-log.csv"', "Cache-Control": "no-store", "X-Truncated": "true" if total > EXPORT_MAX else "false"})


@router.get("/stats")
def stats(db: Session = Depends(get_db), actor: User = Depends(require_admin)):
    now = datetime.now(timezone.utc)
    users_total = db.query(func.count(User.id)).scalar()
    users_active = db.query(func.count(User.id)).filter(User.status == "active").scalar()
    admins = db.query(func.count(User.id)).filter(User.is_admin.is_(True)).scalar()
    groups = db.query(func.count(Group.id)).scalar()
    memberships = db.execute(func.count().select().select_from(user_group_association)).scalar()
    sessions = (
        db.query(func.count(AuthSession.id))
        .filter(AuthSession.status == SessionStatus.ACTIVE.value, AuthSession.expires_at > now)
        .scalar()
    )
    failed_24h = (
        db.query(func.count(AuditEvent.id))
        .filter(AuditEvent.action == AuditAction.LOGIN_FAILURE.value, AuditEvent.timestamp > now - timedelta(hours=24))
        .scalar()
    )
    from backend.app.admin_roles.permissions import has_access

    # the system log is the reports area's: other roles get the counts but not the events (actors, IPs, details)
    recent = (db.query(AuditEvent).order_by(AuditEvent.timestamp.desc(), AuditEvent.id.desc()).limit(8).all()
              if has_access(db, actor, "reports") else [])
    return {
        "users_total": users_total,
        "users_active": users_active,
        "admins": admins,
        "groups": groups,
        "memberships": memberships,
        "active_sessions": sessions,
        "failed_logins_24h": failed_24h,
        "recent_events": _with_actor_email(db, recent),
    }
