"""Explicitly reviewed mixed CSV changes. Legacy imports and existing-user preview are separate."""

import hashlib
import hmac
import json
import time
from collections import Counter
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import Field, ValidationError
from sqlalchemy import func, or_, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from backend.app.admin_roles import permissions
from backend.app.admin_roles.models import AdminRoleAssignment, GroupAdminRole
from backend.app.admin_roles.resolve import roles_of
from backend.app.audit.model import AuditAction, AuditEvent
from backend.app.audit.service import record
from backend.app.auth.deps import require_admin
from backend.app.config import settings
from backend.app.db import get_db
from backend.app.groups.model import user_group_association
from backend.app.profiles import catalog as profile_catalog
from backend.app.provisioning.models import ProvisioningApp
from backend.app.recipes.models import Recipe
from backend.app.security_policy import service as policy
from backend.app.tenancy import tenant_session
from backend.app.users import csvio, naming
from backend.app.users.csv_routes import (
    _UNAVAILABLE, _UPDATE_IDENTIFIERS, _UPDATE_NAMES, _UPDATE_REFERENCE,
    UpdatePreviewBody, _existing_user_rows, _preview_targets,
)
from backend.app.users.model import User
from backend.app.users.routes import UserCreate, _clean_attrs

router = APIRouter(prefix="/admin/users/mixed-import", tags=["users-csv"])
_STALE = "The approved preview is no longer current. Check the file again."
_CREATE_ERROR = "A new user needs valid names and an exact email or username that is not in use."
_GROUP_ERROR = "Group additions are unavailable in mixed import. Use the separately reviewed group tools."
_AUTOMATION_ERROR = "This change can trigger enabled automation and is unavailable in mixed import."
_PLAN_TTL = 600


class ApplyBody(UpdatePreviewBody):
    plan_id: str = Field(min_length=1, max_length=128)
    selected_lines: list[int] = Field(min_length=1, max_length=csvio.MAX_ROWS)
    allow_create: bool = False


def _roles(db: Session, actor: User) -> list[str]:
    if not actor.is_admin or actor.status != "active" or actor.needs_mfa_setup:
        raise HTTPException(status_code=403, detail="Forbidden")
    roles = roles_of(db, actor.id) if not actor.is_super_admin else []
    if not actor.is_super_admin and not permissions.allowed(roles, "POST", "/admin/users/import"):
        raise HTTPException(status_code=403, detail="Your administrator role does not allow this")
    return roles


def _parse(csv: str):
    try:
        headers, rows = csvio.read(csv)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Could not read the CSV. Check its format and row limit.") from exc
    if not _UPDATE_IDENTIFIERS.intersection(headers) or not rows:
        raise HTTPException(status_code=422, detail="A CSV with an id, email, or username column and at least one row is required.")
    return headers, rows


def _create_candidate(db: Session, row):
    if row.get("id") or not (row.get("email") or row.get("username")):
        return None
    # Check both supplied identifiers separately, even when the all-agree resolver had no result.
    source = {key: row[key] for key in ("email", "username") if row.get(key)}
    if any("\x00" in value or len(value) > (255 if key == "email" else 100) for key, value in source.items()):
        return None
    conditions = [func.lower(getattr(User, key)) == value.lower() for key, value in source.items()]
    if db.query(User.id).filter(or_(*conditions)).first():
        return None
    try:
        body = UserCreate(first_name=row.get("first_name", ""), last_name=row.get("last_name", ""),
                          username=row.get("username") or None, email=row.get("email") or None, generate_password=True)
        username = body.username or naming.generate_username(db, body.first_name, body.last_name)
        email = str(body.email).lower() if body.email is not None else naming.email_for(username)
        if not email or username in naming.RESERVED or db.query(User.id).filter(or_(
            func.lower(User.email) == email.lower(), func.lower(User.username) == username.lower(),
        )).first():
            return None
        attrs = _clean_attrs(db, {"user_type": profile_catalog.DEFAULT_USER_TYPE}, {})
    except (ValueError, ValidationError, HTTPException):
        return None
    return {"email": email, "username": username, "first_name": body.first_name, "last_name": body.last_name, "attrs": attrs}


def _plan(db: Session, actor: User, csv: str, *, lock_targets: bool = False):
    roles = _roles(db, actor)
    headers, rows = _parse(csv)
    identifiers, targets = _preview_targets(db, rows)
    if lock_targets and targets:
        db.query(User).filter(User.id.in_(targets)).order_by(User.id).populate_existing().with_for_update().all()
    existing = _existing_user_rows(db, [key for key in headers if key != "action"], rows, actor, roles)["results"]
    triggers = {trigger for (trigger,) in db.query(Recipe.published_trigger_type).filter(
        Recipe.enabled.is_(True), Recipe.published_trigger_type.in_(("user.created", "user.updated")),
    )} if settings.RECIPES_ENABLED else set()
    provisioned = db.query(ProvisioningApp.id).filter(ProvisioningApp.enabled.is_(True)).first() is not None
    unsupported = set(headers) - _UPDATE_REFERENCE - {*_UPDATE_NAMES, "groups", "action"}
    private, public = {}, []
    for row, uid, result in zip(rows, identifiers, existing, strict=True):
        line, action = row["_line"], row.get("action", "").lower()
        status, error, fields, change = "unavailable", _UNAVAILABLE, [], None
        if action not in ("", "create", "update") or any(row.get(key) for key in unsupported):
            pass
        elif uid is not None and action != "create" and result["status"] != "unavailable":
            if result["group_additions"]:
                error = _GROUP_ERROR
            elif result["status"] == "unchanged":
                status, error = "unchanged", None
            elif provisioned or "user.updated" in triggers:
                error = _AUTOMATION_ERROR
            else:
                fields = result["profile_changes"]
                target = targets[uid]
                change = {"user_id": uid, "old": {key: getattr(target, key) for key in _UPDATE_NAMES},
                          "new": {key: row[key] for key in fields}, "version": target.updated_at.isoformat(),
                          "status": target.status, "email": target.email, "username": target.username}
                status, error = "update", None
        elif uid is None and action != "update" and not row.get("id"):
            if row.get("groups"):
                error = _GROUP_ERROR
            elif provisioned or "user.created" in triggers:
                error = _AUTOMATION_ERROR
            else:
                change = _create_candidate(db, row)
                if change:
                    status, error, fields = "create", None, list(_UPDATE_NAMES)
                else:
                    error = _CREATE_ERROR
        if change is not None:
            private[line] = change
        public.append({"line": line, "status": status, "errors": [error] if error else [],
                       "profile_changes": fields, "group_additions": []})

    creates = [private[row["line"]] for row in public if row["status"] == "create"]
    duplicate_emails = Counter(data["email"].lower() for data in creates)
    duplicate_usernames = Counter(data["username"].lower() for data in creates)
    for row in public:
        if row["status"] == "create":
            data = private[row["line"]]
            if duplicate_emails[data["email"].lower()] > 1 or duplicate_usernames[data["username"].lower()] > 1:
                del private[row["line"]]
                row.update(status="unavailable", errors=[_UNAVAILABLE], profile_changes=[])
    return public, private


def _mac(tenant_id, actor_id, csv, expires, public, private):
    state = [tenant_id, actor_id, hashlib.sha256(csv.encode()).hexdigest(), expires, public, private]
    data = json.dumps(state, sort_keys=True, separators=(",", ":")).encode()
    return hmac.new(settings.SECRET_KEY.encode(), b"ifora:mixed-csv:v1\0" + data, hashlib.sha256).hexdigest()


@router.post("/preview")
def preview(body: UpdatePreviewBody, response: Response, db: Session = Depends(get_db), actor: User = Depends(require_admin)):
    public, private = _plan(db, actor, body.csv)
    expires = int(time.time()) + _PLAN_TTL
    token = f"{expires}.{_mac(db.info['tenant_id'], actor.id, body.csv, expires, public, private)}"
    response.headers["Cache-Control"] = "no-store"
    return {"total": len(public), "plan_id": token, "results": public}


def _plan_expiry(token: str) -> int:
    expiry, _, signature = token.partition(".")
    now = int(time.time())
    if not expiry.isascii() or not expiry.isdecimal() or len(expiry) > 12 or len(signature) != 64:
        raise HTTPException(status_code=409, detail=_STALE)
    expires = int(expiry)
    if not now < expires <= now + _PLAN_TTL:
        raise HTTPException(status_code=409, detail=_STALE)
    return expires


@router.post("/apply")
def apply(body: ApplyBody, request: Request, response: Response, db: Session = Depends(get_db), actor: User = Depends(require_admin)):
    expires = _plan_expiry(body.plan_id)
    lines = sorted(body.selected_lines)
    if len(set(lines)) != len(lines):
        raise HTTPException(status_code=422, detail="Choose each row only once.")
    tenant_id, actor_id = db.info["tenant_id"], actor.id
    receipt_key = hashlib.sha256(json.dumps([body.plan_id, hashlib.sha256(body.csv.encode()).hexdigest(),
                                             lines, body.allow_create], separators=(",", ":")).encode()).hexdigest()
    token_hash = hashlib.sha256(body.plan_id.encode()).hexdigest()
    response.headers["Cache-Control"] = "no-store"
    with tenant_session(tenant_id, strict=True) as tx:
        try:
            tx.connection(execution_options={"isolation_level": "SERIALIZABLE"})
            tx.execute(text("SET LOCAL lock_timeout = '2s'"))
            tx.execute(text("SET LOCAL statement_timeout = '15s'"))
            if not tx.execute(text("SELECT pg_try_advisory_xact_lock(:ns, :tenant)"),
                              {"ns": 261127, "tenant": tenant_id}).scalar():
                raise HTTPException(status_code=409, detail=_STALE)
            current_actor = tx.query(User).filter_by(id=actor_id).with_for_update().one_or_none()
            if current_actor is None:
                raise HTTPException(status_code=403, detail="Forbidden")
            if not current_actor.is_super_admin:
                # Normal role/membership removals delete these rows; hold the rows that authorize this transaction.
                tx.query(AdminRoleAssignment.id).filter_by(user_id=actor_id).order_by(AdminRoleAssignment.id).with_for_update().all()
                table = user_group_association.c
                group_ids = [gid for (gid,) in tx.query(table.group_id).filter(table.user_id == actor_id)
                             .order_by(table.group_id).with_for_update().all()]
                if group_ids:
                    tx.query(GroupAdminRole.id).filter(GroupAdminRole.group_id.in_(group_ids)).order_by(
                        GroupAdminRole.id,
                    ).with_for_update().all()
            _roles(tx, current_actor)
            prior = tx.query(AuditEvent).filter_by(action=AuditAction.USERS_MIXED_IMPORTED.value, actor_id=str(actor_id)).filter(
                AuditEvent.event_metadata["plan"].astext == token_hash,
            ).one_or_none()
            if prior is not None:
                meta = prior.event_metadata
                if meta.get("receipt") != receipt_key:
                    raise HTTPException(status_code=409, detail=_STALE)
                return {"import_id": meta["import_id"], "results": meta["outcomes"]}
            public, private = _plan(tx, current_actor, body.csv, lock_targets=True)
            expected = _mac(tenant_id, actor_id, body.csv, expires, public, private)
            if not hmac.compare_digest(body.plan_id.split(".")[1].encode(), expected.encode()):
                raise HTTPException(status_code=409, detail=_STALE)
            status_by_line = {row["line"]: row["status"] for row in public}
            if any(line not in private for line in lines):
                raise HTTPException(status_code=422, detail="Select only rows with proposed changes.")
            if not body.allow_create and any(status_by_line[line] == "create" for line in lines):
                raise HTTPException(status_code=422, detail="Confirm creation before applying new users.")
            import_id, outcomes = str(uuid4()), []
            for line in lines:
                change = private[line]
                metadata = {"source": "csv_mixed_import", "import_id": import_id, "line": line}
                if status_by_line[line] == "create":
                    user = User(email=change["email"], username=change["username"], first_name=change["first_name"],
                                last_name=change["last_name"], password=policy.generate(tx))
                    user.status = "staged"
                    user.set_profile_attributes(change["attrs"])
                    tx.add(user)
                    tx.flush()
                    record(tx, AuditAction.USER_CREATED, request, current_actor, user.id, "user", metadata)
                    outcomes.append({"line": line, "status": "created"})
                else:
                    user = tx.get(User, change["user_id"])
                    for key, value in change["new"].items():
                        setattr(user, key, value)
                    tx.flush()
                    record(tx, AuditAction.USER_UPDATED, request, current_actor, user.id, "user",
                           {**metadata, "fields": sorted(change["new"])})
                    outcomes.append({"line": line, "status": "updated"})
            created = sum(row["status"] == "created" for row in outcomes)
            record(tx, AuditAction.USERS_MIXED_IMPORTED, request, current_actor, None, "user", {
                "source": "csv_mixed_import", "import_id": import_id, "plan": token_hash, "receipt": receipt_key,
                "selected": len(lines), "eligible": len(private), "created": created, "updated": len(lines) - created,
                "unchanged": sum(row["status"] == "unchanged" for row in public),
                "excluded": sum(row["status"] == "unavailable" for row in public), "eligible_unselected": len(private) - len(lines),
                "outcomes": outcomes,
            })
            tx.commit()
        except DBAPIError as exc:
            tx.rollback()
            code = getattr(exc.orig, "pgcode", None)
            if code in {"40001", "40P01", "55P03"} or isinstance(exc, IntegrityError):
                raise HTTPException(status_code=409, detail=_STALE) from exc
            raise
    return {"import_id": import_id, "results": outcomes}
