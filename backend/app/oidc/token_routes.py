"""/oauth/token, /oauth/userinfo and discovery. CORS is non-credentialed and narrow (see oidc/cors.py)."""

from typing import Optional

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session

from backend.app import ratelimit
from backend.app.tenancy import issuer as tenant_issuer
from backend.app.audit.model import AuditAction
from backend.app.audit.service import record
from backend.app.config import settings
from backend.app.db import get_db
from backend.app.oidc import cors, introspect as intro, keys, refresh, tokens
from backend.app.oidc.claims import user_claims
from backend.app.oidc.clients import SUPPORTED_SCOPES
from datetime import datetime, timezone

from backend.app.oidc.models import AccessToken, OIDCClient
from backend.app.users.model import User

router = APIRouter(tags=["oidc"])
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
FORM = "application/x-www-form-urlencoded"


def _error(e: tokens.TokenError) -> JSONResponse:
    headers = dict(NO_STORE)
    if e.www_authenticate:
        headers["WWW-Authenticate"] = e.www_authenticate
    return JSONResponse({"error": e.error, "error_description": e.description}, status_code=e.status, headers=headers)


@router.options("/oauth/token")
def token_preflight(request: Request, db: Session = Depends(get_db)):
    return Response(status_code=204, headers=cors.preflight_token(db, request))


@router.options("/oauth/revoke")
def revoke_preflight(request: Request, db: Session = Depends(get_db)):
    return Response(status_code=204, headers=cors.preflight_token(db, request))


@router.options("/oauth/userinfo")
def userinfo_preflight():
    return Response(status_code=204, headers=cors.USERINFO_PREFLIGHT)


@router.post("/oauth/token")
async def token(request: Request, db: Session = Depends(get_db)):
    resp = await _token(request, db)
    cid = None
    try:
        cid = (await request.form()).get("client_id")  # cached by the first read
    except Exception:
        pass
    if isinstance(cid, str):
        resp.headers.update(cors.token_headers(db, request, cid))
    return resp


async def _token(request: Request, db: Session):
    ident = ratelimit.client_ip(request)
    await run_in_threadpool(ratelimit.check, "oauth_token", ident, settings.RATE_LIMIT_TOKEN_FAILURES)
    content_type = (request.headers.get("content-type") or "").lower()
    # Form parsing needs the event loop. SQLAlchemy, signing and advisory lock waits do not.
    pairs = (await request.form()).multi_items() if content_type.startswith(FORM) else None
    return await run_in_threadpool(_token_grant, request, db, pairs, ident)


def _token_grant(request: Request, db: Session, pairs, ident: str):
    try:
        if pairs is None:
            raise tokens.TokenError("invalid_request", f"Content-Type must be {FORM}")
        form = dict(pairs)
        if len(pairs) != len(form):
            raise tokens.TokenError("invalid_request", "repeated parameter")
        client = tokens.authenticate(db, request.headers.get("authorization"), form, "token")

        def audit(action: str, user_id: Optional[int], meta: dict):
            record(db, AuditAction(action), request, None, user_id, "user", {"client_id": client.client_id, **meta})

        grant = form.get("grant_type")
        if grant == "client_credentials":
            body = tokens.client_credentials(db, client, form)
            record(db, AuditAction.OIDC_TOKEN_ISSUED, request, None, client.id, "oidc_client",
                   {"client_id": client.client_id, "scope": body["scope"], "grant": grant})
            db.commit()
            return JSONResponse(body, headers=NO_STORE)
        if grant == "refresh_token":
            body, user = refresh.rotate(db, client, form, audit)
        else:
            body, user = tokens.exchange_code(db, client, form, audit)
        record(db, AuditAction.OIDC_TOKEN_ISSUED, request, user, user.id, "user",
               {"client_id": client.client_id, "scope": body["scope"], "grant": grant})
        db.commit()
    except tokens.TokenError as e:
        db.rollback()  # exchange_code already committed anything that must persist (a burned or replayed code)
        if e.error in ("invalid_client", "invalid_grant"):
            ratelimit.hit("oauth_token", ident, settings.RATE_LIMIT_TOKEN_WINDOW_SECONDS)
        return _error(e)
    except keys.KeyConfigError:
        db.rollback()  # nothing was spent: the code is still usable once signing is configured
        return JSONResponse({"error": "server_error", "error_description": "signing is not configured"}, 503, headers=NO_STORE)
    return JSONResponse(body, headers=NO_STORE)


def _bearer_error(error: Optional[str], desc: str = "", status: int = 401) -> JSONResponse:
    h = 'Bearer realm="oauth"' + (f', error="{error}", error_description="{desc}"' if error else "")
    return JSONResponse({"error": error or "invalid_request", "error_description": desc}, status, headers={**NO_STORE, "WWW-Authenticate": h})


@router.api_route("/oauth/userinfo", methods=["GET", "POST"])
def userinfo(request: Request, db: Session = Depends(get_db)):
    resp = _userinfo(request, db)
    resp.headers.update(cors.USERINFO)
    return resp


def _userinfo(request: Request, db: Session):
    auth = request.headers.get("authorization") or ""
    if not auth.lower().startswith("bearer ") or not auth[7:].strip():
        return _bearer_error(None, "a Bearer access token is required")  # header only: never a query parameter
    bearer = auth[7:].strip()
    if bearer.startswith(tokens.OPAQUE_PREFIX):
        claims = intro.opaque_claims(db, bearer, audience=tenant_issuer())
        if claims is None:
            return _bearer_error("invalid_token", "the access token is invalid or expired")
    else:
        try:
            claims = keys.verify_jwt(db, bearer, issuer=tenant_issuer(), audience=tenant_issuer(), typ="at+jwt")
        except keys.TokenError:
            return _bearer_error("invalid_token", "the access token is invalid or expired")
        except keys.KeyConfigError:
            return JSONResponse({"error": "server_error"}, 503, headers=NO_STORE)
    scopes = str(claims.get("scope", "")).split(" ")
    if "openid" not in scopes:
        return _bearer_error("insufficient_scope", "the openid scope is required", 403)
    user = db.query(User).filter(User.public_id == claims.get("sub")).first()
    client = db.query(OIDCClient).filter(OIDCClient.client_id == claims.get("client_id")).first()
    if user is None or user.status != "active" or client is None or client.status != "active":
        return _bearer_error("invalid_token", "the access token is invalid or expired")
    return JSONResponse(user_claims(db, user, scopes), headers=NO_STORE)


@router.get("/.well-known/openid-configuration")
def discovery(db: Session = Depends(get_db)):
    iss = tenant_issuer().rstrip("/")
    try:
        algs = keys.advertised_algs(db)
    except keys.KeyConfigError:  # signing not configured yet: say what we would use rather than failing discovery
        algs = [settings.OIDC_SIGNING_ALG]
    return JSONResponse({
        "issuer": tenant_issuer(),
        "authorization_endpoint": f"{iss}/oauth/authorize",
        "token_endpoint": f"{iss}/oauth/token",
        "userinfo_endpoint": f"{iss}/oauth/userinfo",
        "jwks_uri": f"{iss}/oauth/jwks",
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token", "client_credentials"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": algs,
        "scopes_supported": list(SUPPORTED_SCOPES),
        "token_endpoint_auth_methods_supported": ["client_secret_basic", "private_key_jwt", "none"],
        "token_endpoint_auth_signing_alg_values_supported": ["RS256", "ES256"],
        "code_challenge_methods_supported": ["S256"],
        "claims_supported": ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "amr", "acr", "at_hash", "name", "given_name",
                             "family_name", "preferred_username", "zoneinfo", "locale", "updated_at", "email", "groups"],
        "authorization_response_iss_parameter_supported": True,
        "revocation_endpoint": f"{iss}/oauth/revoke",
        "revocation_endpoint_auth_methods_supported": ["client_secret_basic", "private_key_jwt", "none"],
        "introspection_endpoint": f"{iss}/oauth/introspect",
        "introspection_endpoint_auth_methods_supported": ["client_secret_basic", "private_key_jwt"],
        "end_session_endpoint": f"{iss}/oauth/logout",
        "prompt_values_supported": ["none", "login", "consent", "select_account"],
        "acr_values_supported": ["urn:identityforge:acr:1", "urn:identityforge:acr:2"],
        "claims_parameter_supported": False,
        "request_parameter_supported": False,
        "request_uri_parameter_supported": False,
    }, headers={"Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*"})


@router.post("/oauth/introspect")
async def introspect(request: Request, db: Session = Depends(get_db)):
    """RFC 7662. Only confidential/service clients, authenticated with their secret."""
    ident = ratelimit.client_ip(request)
    ratelimit.check("oauth_token", ident, settings.RATE_LIMIT_TOKEN_FAILURES)
    try:
        if not (request.headers.get("content-type") or "").lower().startswith(FORM):
            raise tokens.TokenError("invalid_request", f"Content-Type must be {FORM}")
        pairs = (await request.form()).multi_items()
        form = dict(pairs)
        if len(pairs) != len(form):
            raise tokens.TokenError("invalid_request", "repeated parameter")
        client = tokens.authenticate(db, request.headers.get("authorization"), form, "introspect")
        if client.client_type == "public":
            raise tokens.TokenError("invalid_client", "client authentication failed", 401, 'Basic realm="oauth"')
        raw = form.get("token")
        if not raw or len(raw) > 4096:
            raise tokens.TokenError("invalid_request", "token is required")
        body = intro.introspect(db, client, raw, form.get("token_type_hint"))
        db.commit()
    except tokens.TokenError as e:
        db.rollback()
        if e.error == "invalid_client":
            ratelimit.hit("oauth_token", ident, settings.RATE_LIMIT_TOKEN_WINDOW_SECONDS)
        return _error(e)
    return JSONResponse(body, headers=NO_STORE)


@router.post("/oauth/revoke")
async def revoke(request: Request, db: Session = Depends(get_db)):
    resp = await _revoke(request, db)
    cid = None
    try:
        cid = (await request.form()).get("client_id")  # public clients (browser apps) identify themselves in the body
    except Exception:
        pass
    if isinstance(cid, str):
        resp.headers.update(cors.token_headers(db, request, cid))
    return resp


async def _revoke(request: Request, db: Session):
    """RFC 7009. Revoking a refresh token ends its whole family; an opaque access token is revoked at once. JWT access
    tokens are self-contained and cannot be recalled, which the response says honestly instead of pretending."""
    ident = ratelimit.client_ip(request)
    ratelimit.check("oauth_token", ident, settings.RATE_LIMIT_TOKEN_FAILURES)
    try:
        if not (request.headers.get("content-type") or "").lower().startswith(FORM):
            raise tokens.TokenError("invalid_request", f"Content-Type must be {FORM}")
        pairs = (await request.form()).multi_items()
        form = dict(pairs)
        if len(pairs) != len(form):
            raise tokens.TokenError("invalid_request", "repeated parameter")
        client = tokens.authenticate(db, request.headers.get("authorization"), form, "revoke")
        raw = form.get("token")
        if not raw or len(raw) > 4096:
            raise tokens.TokenError("invalid_request", "token is required")
        if raw.startswith(tokens.OPAQUE_PREFIX):
            at = db.query(AccessToken).filter(AccessToken.token_hash == refresh._h(raw)).first()
            if at is not None and at.client_pk == client.id and at.revoked_at is None:  # someone else's token: silent no-op
                at.revoked_at = datetime.now(timezone.utc)
                record(db, AuditAction.OIDC_TOKEN_REVOKED, request, None, at.user_id, "user", {"client_id": client.client_id, "kind": "access_token"})
            db.commit()
            return JSONResponse({}, headers=NO_STORE)
        if form.get("token_type_hint") == "access_token" or raw.count(".") == 2:
            raise tokens.TokenError("unsupported_token_type", "this access token is a self-contained JWT and cannot be recalled; revoke the refresh token, or register the client with opaque access tokens")
        row = db.query(refresh.RefreshToken).filter(refresh.RefreshToken.token_hash == refresh._h(raw)).first()
        if row is not None and row.client_pk == client.id:  # someone else's token: succeed silently, change nothing
            n = refresh.revoke_family(db, row.family_id)
            if n:
                record(db, AuditAction.OIDC_TOKEN_REVOKED, request, None, row.user_id, "user", {"client_id": client.client_id, "family": row.family_id})
        db.commit()
    except tokens.TokenError as e:
        db.rollback()
        if e.error == "invalid_client":
            ratelimit.hit("oauth_token", ident, settings.RATE_LIMIT_TOKEN_WINDOW_SECONDS)
        return _error(e)
    return JSONResponse({}, headers=NO_STORE)
