"""Users as CSV: export, an import template, and import with a dry run (Okta-style bulk operations).

Import only creates users (existing ones are reported, never overwritten), never sets passwords or administrator rights, and
runs each row through the same code as the create-user API, so every rule (naming convention, reserved names, attribute types,
group guards, audit) applies. New accounts are invited by email, or left staged for an administrator to invite later.
"""

import hashlib
import hmac
import json
import re
from collections import Counter, defaultdict
from typing import Any, Dict, List, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from backend.app import mailer
from backend.app.admin_roles import permissions
from backend.app.admin_roles.models import AdminRoleAssignment, GroupAdminRole
from backend.app.admin_roles.resolve import role_group_ids, roles_of
from backend.app.audit.model import AuditAction, AuditEvent
from backend.app.audit.service import record
from backend.app.auth.deps import require_admin
from backend.app.config import settings
from backend.app.db import get_db
from backend.app.groups.model import Group, user_group_association
from backend.app.profiles import catalog as profile_catalog
from backend.app.users import csvio, lifecycle, naming
from backend.app.users.model import User
from backend.app.users.routes import UserCreate, _clean_attrs, _create_user

router = APIRouter(prefix="/admin/users", tags=["users-csv"])
EXPORT_LIMIT = 50_000
SAMPLE = [
    {"username": "ada.lovelace", "email": "ada.lovelace@example.com", "first_name": "Ada", "last_name": "Lovelace", "user_type": "Employee",
     "department": "Engineering", "groups": "Team - Platform Engineering;Project - Migration 2027"},
    {"first_name": "Grace", "last_name": "Hopper", "user_type": "Contingent Worker", "department": "Research"},
]


def _attr_keys(db: Session) -> List[str]:
    return [a.key for a in profile_catalog.catalog(db) if a.key not in profile_catalog.RESERVED]


def _filename(kind: str) -> Dict[str, str]:
    return {"Content-Disposition": f'attachment; filename="{kind}.csv"', "Cache-Control": "no-store"}


@router.get("/export.csv")
def export_users(request: Request, q: Optional[str] = Query(None, max_length=100), status: Optional[str] = Query(None, pattern=lifecycle.STATUS_PATTERN),
                 db: Session = Depends(get_db), actor: User = Depends(require_admin)):
    query = db.query(User)
    if q:
        like = f"%{q.lower().replace('%', '').replace('_', '')}%"
        query = query.filter(or_(func.lower(User.email).like(like), func.lower(User.username).like(like),
                                 func.lower(User.first_name).like(like), func.lower(User.last_name).like(like)))
    if status:
        query = query.filter(User.status == status)
    users = query.order_by(User.id).limit(EXPORT_LIMIT).all()
    names: Dict[int, List[str]] = {}
    if users:
        rows = (db.query(user_group_association.c.user_id, Group.name).join(Group, Group.id == user_group_association.c.group_id)
                .filter(user_group_association.c.user_id.in_([u.id for u in users])).order_by(Group.name))
        for uid, gname in rows:
            names.setdefault(uid, []).append(gname)
    keys = _attr_keys(db)
    headers = csvio.CORE + keys + [csvio.GROUPS] + csvio.READ_ONLY
    out = []
    for u in users:
        attrs = u.get_profile_attributes()
        out.append({"username": u.username, "email": u.email, "first_name": u.first_name, "last_name": u.last_name,
                    **{k: attrs.get(k) for k in keys}, csvio.GROUPS: ";".join(names.get(u.id, [])), "status": u.status, "id": u.id,
                    "last_login_at": u.last_login_at.isoformat() if u.last_login_at else "", "created_at": u.created_at.isoformat() if u.created_at else ""})
    record(db, AuditAction.USERS_EXPORTED, request, actor, None, "user", {"count": len(users), "q": q or "", "status": status or ""})
    db.commit()
    return Response(csvio.write(headers, out), media_type="text/csv; charset=utf-8", headers=_filename("users"))


@router.get("/import-template.csv")
def import_template(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    headers = csvio.CORE + _attr_keys(db) + [csvio.GROUPS]
    return Response(csvio.write(headers, SAMPLE), media_type="text/csv; charset=utf-8", headers=_filename("users-import-template"))


@router.get("/import-columns")
def import_columns(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """What each column means, for the import dialog."""
    cols = [
        {"name": "first_name", "required": True, "help": "Given name"}, {"name": "last_name", "required": True, "help": "Family name"},
        {"name": "username", "required": False, "help": "Leave empty to generate first.last (a number is added on a clash)"},
        {"name": "email", "required": False, "help": f"Leave empty to use username@{settings.PRIMARY_EMAIL_DOMAIN}" if settings.PRIMARY_EMAIL_DOMAIN else "Required: no primary email domain is configured"},
    ]
    cols += [{"name": a.key, "required": False, "help": a.display_name + (f" (one of: {', '.join(a.enum_options)})" if a.enum_options else "")}
             for a in profile_catalog.catalog(db) if a.key not in profile_catalog.RESERVED]
    cols.append({"name": "groups", "required": False, "help": "Existing group names separated by ;"})
    return {"columns": cols, "ignored_on_import": csvio.READ_ONLY, "max_rows": csvio.MAX_ROWS, "email_configured": mailer.configured()}


class ImportBody(BaseModel):
    csv: str = Field(..., max_length=csvio.MAX_BYTES)
    dry_run: bool = True
    plan_id: Optional[str] = Field(None, max_length=128, description="Preview ID from a matching dry run, if used")
    send_invite: bool = False   # email each new user a set-password link; otherwise they are left staged
    allow_repeat: bool = False  # import a file that was already imported (otherwise refused, to stop double imports)


def _msgs(e: ValidationError) -> List[str]:
    return [f"{'.'.join(str(p) for p in x['loc']) or 'row'}: {x['msg'].removeprefix('Value error, ')}" for x in e.errors()]


def _group_names(row: Dict[str, str]) -> List[str]:
    return [name.strip() for name in row.get(csvio.GROUPS, "").split(";") if name.strip()]


def _plan(db: Session, row: Dict[str, str], keys: List[str], seen_email: set, seen_user: set,
          groups_by_name: Dict[str, Group], protected_group_ids: set[int]) -> Dict[str, Any]:
    errors: List[str] = []
    profile = {}
    attrs = {k: row[k] for k in keys if row.get(k, "") != ""}
    group_ids: List[int] = []
    for name in _group_names(row):
        g = groups_by_name.get(name)
        if g is None:
            errors.append(f"groups: no group named '{name}'")
        elif g.is_system_group:
            errors.append(f"groups: '{name}' is a system group")
        elif g.id in protected_group_ids:
            errors.append(f"groups: only a super administrator may assign members to '{name}'")
        else:
            group_ids.append(g.id)
    try:
        body = UserCreate(email=row.get("email") or None, username=row.get("username") or None, first_name=row.get("first_name", ""),
                          last_name=row.get("last_name", ""), generate_password=True, profile_attributes=attrs, group_ids=group_ids)
    except ValidationError as e:
        errors += _msgs(e)
        body = None
    if body is not None:
        try:
            profile = _clean_attrs(db, {"user_type": profile_catalog.DEFAULT_USER_TYPE, **body.profile_attributes}, {})
        except HTTPException as e:
            errors.append(str(e.detail))
        if body.username and body.username in naming.RESERVED:
            errors.append("username: reserved")
        if body.email is None and not settings.PRIMARY_EMAIL_DOMAIN:
            errors.append("email: required (no primary email domain is configured)")
        if body.email is not None:
            em = str(body.email).lower()
            if em in seen_email:
                errors.append("email: repeated in this file")
            elif db.query(User.id).filter(func.lower(User.email) == em).first():
                errors.append("email: already in use (existing users are not changed by import)")
            seen_email.add(em)
        if body.username:
            if body.username in seen_user:
                errors.append("username: repeated in this file")
            elif db.query(User.id).filter(func.lower(User.username) == body.username).first():
                errors.append("username: already in use (existing users are not changed by import)")
            seen_user.add(body.username)
    return {"ok": not errors, "errors": errors, "body": body, "profile": profile}


def _preview_id(db: Session, actor: User, command: ImportBody, digest: str, plans: list, email_configured: bool) -> str:
    """Sign the pre-write eligibility snapshot, not an authorization or reservation."""
    snapshot = [
        db.info.get("tenant_id"), actor.id, digest, command.send_invite, command.allow_repeat,
        email_configured if command.send_invite else None, settings.PRIMARY_EMAIL_DOMAIN,
        [
            [row["_line"], plan["errors"], plan["profile"], plan["body"].group_ids if plan["body"] else None]
            for row, plan in plans
        ],
    ]
    canonical = json.dumps(snapshot, sort_keys=True, separators=(",", ":")).encode()
    return hmac.new(settings.SECRET_KEY.encode(), b"ifora:csv-import-preview:v1\0" + canonical, hashlib.sha256).hexdigest()


def _check_apply(db: Session, body: ImportBody, digest: str, email_configured: bool) -> None:
    if body.send_invite and not email_configured:
        raise HTTPException(status_code=409, detail="Email is not configured on this server, so invitations cannot be sent")
    if not body.allow_repeat and db.query(AuditEvent.id).filter(AuditEvent.action == AuditAction.USERS_IMPORTED.value,
                                                                 AuditEvent.event_metadata["sha256"].astext == digest).first():
        raise HTTPException(status_code=409, detail="This exact file was already imported. Importing it again would create duplicates for rows without a username or email.")


class UpdatePreviewBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    csv: str = Field(..., max_length=csvio.MAX_BYTES)


_UPDATE_NAMES = ("first_name", "last_name")  # Both group-rule validators forbid these fields.
_UPDATE_IDENTIFIERS = {"id", "email", "username"}
_UPDATE_REFERENCE = _UPDATE_IDENTIFIERS | set(csvio.READ_ONLY)
_UNAVAILABLE = "Cannot preview this row. Check the user identifiers and the fields or groups provided."


def _preview_target_id(raw: str) -> int | None:
    if not re.fullmatch(r"[1-9][0-9]{0,9}", raw):
        return None
    value = int(raw)
    return value if value <= 2_147_483_647 else None


def _preview_targets(db: Session, rows: list[dict[str, str]]) -> tuple[list[int | None], dict[int, User]]:
    def name(raw: str, limit: int) -> str | None:
        return raw.lower() if raw and len(raw) <= limit and "\x00" not in raw else None

    keys = [
        (_preview_target_id(row.get("id", "")), name(row.get("email", ""), 255), name(row.get("username", ""), 100))
        for row in rows
    ]
    id_keys, email_keys, username_keys = ({value for value in column if value is not None} for column in zip(*keys))
    email, username = func.lower(User.email), func.lower(User.username)
    candidates = db.query(User, email, username).filter(or_(
        User.id.in_(id_keys), email.in_(email_keys), username.in_(username_keys),
    ))
    users, by_email, by_username = {}, defaultdict(set), defaultdict(set)
    for user, normalized_email, normalized_username in candidates:
        users[user.id] = user
        by_email[normalized_email].add(user.id)
        by_username[normalized_username].add(user.id)
    matched = []
    for row, (user_id, email_key, username_key) in zip(rows, keys):
        provided = []
        if row.get("id"):
            provided.append({user_id} if user_id in users else set())
        if row.get("email"):
            provided.append(by_email.get(email_key, set()))
        if row.get("username"):
            provided.append(by_username.get(username_key, set()))
        matched.append(next(iter(provided[0])) if provided and len(provided[0]) == 1
                       and all(candidates == provided[0] for candidates in provided) else None)
    return matched, {i: users[i] for i in set(matched) if i is not None}


@router.post("/update-preview")
def preview_existing_users(
    body: UpdatePreviewBody, response: Response, db: Session = Depends(get_db), actor: User = Depends(require_admin),
):
    """Read-only preview: no plan token and no path to apply the proposed changes."""
    # Reuse the import permission, including route-specific role exclusions.
    actor_roles = roles_of(db, actor.id) if not actor.is_super_admin else []
    if not actor.is_super_admin and not permissions.allowed(actor_roles, "POST", "/admin/users/import"):
        raise HTTPException(status_code=403, detail="Your administrator role does not allow this")
    try:
        headers, rows = csvio.read(body.csv)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Could not read the CSV. Check its format and row limit.") from exc
    if not _UPDATE_IDENTIFIERS.intersection(headers) or not rows:
        raise HTTPException(status_code=422, detail="A CSV with an id, email, or username column and at least one row is required.")
    response.headers["Cache-Control"] = "no-store"

    return _existing_user_rows(db, headers, rows, actor, actor_roles)


def _existing_user_rows(db: Session, headers, rows, actor: User, actor_roles):
    ids, targets = _preview_targets(db, rows)
    frequencies = Counter(ids)
    membership = user_group_association.c
    delegated = {uid for (uid,) in db.query(AdminRoleAssignment.user_id).filter(AdminRoleAssignment.user_id.in_(targets))}
    delegated.update(uid for (uid,) in db.query(membership.user_id)
                     .join(GroupAdminRole, GroupAdminRole.group_id == membership.group_id)
                     .filter(membership.user_id.in_(targets)))
    row_groups = [list(dict.fromkeys(_group_names(row))) for row in rows]
    names = {name for requested in row_groups if len(requested) <= 20 for name in requested}
    groups = {}
    if names and (actor.is_super_admin or permissions.allowed(actor_roles, "POST", "/admin/groups/{group_id}/members")):
        groups = {g.name: g for g in db.query(Group).filter(Group.name.in_(names)).all()}
    protected = set(role_group_ids(db, (g.id for g in groups.values())))
    eligible = {name for name, group in groups.items() if not group.is_system_group and group.id not in protected}
    memberships = {}
    if eligible and targets:
        table = user_group_association.c
        for user_id, group_id in db.query(table.user_id, table.group_id).filter(
            table.user_id.in_(targets), table.group_id.in_([groups[name].id for name in eligible]),
        ):
            memberships.setdefault(user_id, set()).add(group_id)

    unsupported = set(headers) - _UPDATE_REFERENCE - {*_UPDATE_NAMES, csvio.GROUPS}
    results = []
    for row, target_id, requested_groups in zip(rows, ids, row_groups):
        target = targets.get(target_id)
        desired = {key: row[key] for key in _UPDATE_NAMES if row.get(key)}
        if (target is None or frequencies[target_id] != 1 or target.is_admin or target.is_super_admin or target_id in delegated
                or any(row.get(key) for key in unsupported) or any(len(value) > 100 for value in desired.values())
                or len(requested_groups) > 20 or any(name not in eligible for name in requested_groups)):
            results.append({"line": row["_line"], "status": "unavailable", "errors": [_UNAVAILABLE],
                            "profile_changes": [], "group_additions": []})
            continue
        changed = [key for key, value in desired.items() if getattr(target, key) != value]
        additions = [name for name in requested_groups if groups[name].id not in memberships.get(target_id, set())]
        results.append({"line": row["_line"], "status": "proposed" if changed or additions else "unchanged",
                        "errors": [], "profile_changes": changed, "group_additions": additions})
    return {"total": len(results), "results": results}


@router.post("/import")
def import_users(body: ImportBody, request: Request, db: Session = Depends(get_db), actor: User = Depends(require_admin)):
    try:
        headers, rows = csvio.read(body.csv)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    keys = _attr_keys(db)
    known = set(csvio.CORE) | set(keys) | {csvio.GROUPS} | set(csvio.READ_ONLY)
    if {"password", "is_admin", "is_super_admin"} & set(headers):
        raise HTTPException(status_code=422, detail="Import cannot set passwords or administrator rights; remove those columns")
    unknown = [h for h in headers if h not in known]
    if unknown:
        raise HTTPException(status_code=422, detail=f"Unknown column(s): {', '.join(unknown)}. Define attributes in the Profile editor first, or download the template.")
    missing = [c for c in ("first_name", "last_name") if c not in headers]
    if missing:
        raise HTTPException(status_code=422, detail=f"Missing required column(s): {', '.join(missing)}")
    if not rows:
        raise HTTPException(status_code=422, detail="The file has no data rows")
    digest = hashlib.sha256(body.csv.encode()).hexdigest()
    email_configured = mailer.configured() if body.send_invite else False
    if not body.dry_run and body.plan_id is None:
        _check_apply(db, body, digest, email_configured)
    groups_by_name = {g.name: g for g in db.query(Group).all()}
    seen_email: set = set()
    seen_user: set = set()
    protected_group_ids: set[int] = set()
    if (body.dry_run or body.plan_id is not None) and not actor.is_super_admin:
        # The same eligibility predicate as create_user's final guard, evaluated once per file.
        referenced_ids = {groups_by_name[name].id for row in rows for name in _group_names(row) if name in groups_by_name}
        protected_group_ids = set(role_group_ids(db, referenced_ids))
    plans = [(r, _plan(db, r, keys, seen_email, seen_user, groups_by_name, protected_group_ids)) for r in rows]
    plan_id = _preview_id(db, actor, body, digest, plans, email_configured) if body.dry_run or body.plan_id is not None else None
    if not body.dry_run and body.plan_id is not None:
        if plan_id is None or not hmac.compare_digest(body.plan_id.encode(), plan_id.encode()):
            raise HTTPException(status_code=409, detail="The import preview is out of date. Check the file again.")
        _check_apply(db, body, digest, email_configured)
    import_id = None if body.dry_run else uuid4()
    results: List[Dict[str, Any]] = []
    created = 0
    for row, plan in plans:
        item = {"line": row["_line"], "email": row.get("email", ""), "username": row.get("username", ""), "name": f"{row.get('first_name', '')} {row.get('last_name', '')}".strip(),
                "ok": plan["ok"], "errors": plan["errors"], "created": False}
        if plan["ok"] and not body.dry_run:
            b: UserCreate = plan["body"]
            b.send_invite, b.generate_password = body.send_invite, not body.send_invite
            try:
                out = _create_user(b, request, db, actor, csv_import_id=import_id)
                item.update(created=True, username=out["username"], email=out["email"])
                created += 1
                if not body.send_invite:
                    u = db.get(User, out["id"])
                    u.status = "staged"     # no usable password exists; an administrator invites them later
                    db.commit()
            except HTTPException as e:
                db.rollback()
                item.update(ok=False, errors=[str(e.detail)])
        results.append(item)
    valid = sum(1 for r in results if r["ok"])
    if import_id is not None:
        record(db, AuditAction.USERS_IMPORTED, request, actor, None, "user",
               {"sha256": digest, "rows": len(results), "created": created, "failed": len(results) - created,
                "invited": body.send_invite, "source": "csv_import", "import_id": str(import_id)})
        db.commit()
    return {"dry_run": body.dry_run, "total": len(results), "valid": valid, "invalid": len(results) - valid, "created": created, "results": results,
            "outcome": "staged" if not body.send_invite else "invited", **({"plan_id": plan_id} if body.dry_run else {})}
