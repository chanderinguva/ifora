"""Serialize entitlement withdrawal and final token issuance within each tenant."""

from uuid import uuid4

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from backend.app.applications.entitlement import application_denied
from backend.app.applications.models import Application, ApplicationAssignment
from backend.app.audit.model import AuditAction
from backend.app.audit.service import record
from backend.app.oidc.authorize import now
from backend.app.oidc.models import OIDCClient, RefreshToken
from backend.app.tenancy import TenantContextMissing
from backend.app.users.model import User

# Two-key PostgreSQL advisory-lock namespace ("IFRT"); the second key is the tenant's DB id.
_LOCK_NAMESPACE = 0x49465254


def _tenant(db: Session) -> int:
    tenant_id = db.info.get("tenant_id")
    if tenant_id is None or db.info.get("unscoped"):
        raise TenantContextMissing("OIDC entitlement changes require a scoped tenant session")
    return tenant_id


def lock(db: Session) -> int:
    """Held through the caller's commit/rollback; do not call key management while held."""
    tenant_id = _tenant(db)
    db.execute(select(func.pg_advisory_xact_lock(_LOCK_NAMESPACE, tenant_id)))
    return tenant_id


def _audit(db, tenant_id, user_id, app_id, reason, count, request, actor, source):
    # Use an internal ID rather than trusting or logging user-supplied headers.
    correlation = getattr(request.state, "oidc_withdrawal_correlation", None) if request is not None else None
    if correlation is None:
        correlation = str(uuid4())
        if request is not None:
            request.state.oidc_withdrawal_correlation = correlation
    record(db, AuditAction.OIDC_ENTITLEMENT_WITHDRAWAL, request, actor, user_id if user_id is not None else app_id,
           "user" if user_id is not None else "application", {
               "tenant_id": tenant_id, "application_id": app_id, "reason": reason,
               "correlation_id": correlation, "families_revoked": count,
               "outcome": "revoked" if count else "no_live_families",
               **({"automation_type": source[0], "automation_id": source[1]} if source else {}),
           })


def _clients(tenant_id: int, app_id: int):
    return select(OIDCClient.id).where(OIDCClient.tenant_id == tenant_id, OIDCClient.application_id == app_id)


def _revoke(db, tenant_id, where, user_id, app_id, reason, request, actor, source=None) -> int:
    # Count distinct families in SQL, not token rows. All predicates are explicitly tenant bound.
    changed = (
        update(RefreshToken.__table__)
        .where(RefreshToken.tenant_id == tenant_id, RefreshToken.revoked_at.is_(None), *where)
        .values(revoked_at=now())
        .returning(RefreshToken.family_id)
        .cte("revoked")
    )
    count = db.execute(select(func.count(func.distinct(changed.c.family_id)))).scalar_one()
    _audit(db, tenant_id, user_id, app_id, reason, count, request, actor, source)
    return count


def revoke_user(db: Session, user_id: int, reason: str, request=None, actor=None, *, source=None) -> int:
    tenant_id = lock(db)
    if db.get(User, user_id) is None:
        return 0
    return _revoke(db, tenant_id, [RefreshToken.user_id == user_id], user_id, None, reason, request, actor, source)


def revoke_app(db: Session, app_id: int, reason: str, request=None, actor=None) -> int:
    tenant_id = lock(db)
    if db.get(Application, app_id) is None:
        return 0
    return _revoke(db, tenant_id, [RefreshToken.client_pk.in_(_clients(tenant_id, app_id))],
                   None, app_id, reason, request, actor)


def recheck_app(db: Session, app_id: int, user_ids, reason: str, request=None, actor=None, *, source=None) -> int:
    """Revoke only families whose owners no longer have effective access after this mutation."""
    tenant_id = lock(db)
    app = db.get(Application, app_id)
    if app is None or (app.status == "active" and not app.require_assignment):
        return 0
    client_ids = _clients(tenant_id, app_id)
    q = select(RefreshToken.user_id).distinct().where(
        RefreshToken.tenant_id == tenant_id, RefreshToken.client_pk.in_(client_ids),
        RefreshToken.revoked_at.is_(None),
    )
    if user_ids is not None:
        q = q.where(RefreshToken.user_id.in_(user_ids))
    denied = [uid for uid in db.execute(q).scalars() if application_denied(db, app, uid)]
    return sum(_revoke(db, tenant_id, [RefreshToken.client_pk.in_(client_ids), RefreshToken.user_id == uid],
                       uid, app_id, reason, request, actor, source) for uid in sorted(denied))


def group_apps(db: Session, group_id: int) -> list[int]:
    return list(db.execute(select(ApplicationAssignment.application_id).where(
        ApplicationAssignment.tenant_id == _tenant(db), ApplicationAssignment.group_id == group_id
    )).scalars())


def recheck_group(db: Session, group_id: int, user_ids, reason: str, request=None, actor=None, *, source=None) -> int:
    return sum(recheck_app(db, app_id, user_ids, reason, request, actor, source=source)
               for app_id in sorted(set(group_apps(db, group_id))))
