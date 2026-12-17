# ADR 005: OpenID Connect provider

## Status

Accepted. This backfill records the existing design and its current limits.

## Context

Relying parties need interoperable authentication and bounded access after sign-in. The provider also needs to keep authorization and token state scoped to the tenant.

## Decision

- Use authorization code flow with PKCE, server-validated clients, and provider-managed token signing. Keep browser sessions distinct from OAuth tokens.
- Keep refresh tokens opaque, store hashes, and rotate on use. Revocation and entitlement checks constrain renewal. Removing a grant does not remove a user's access if another valid grant remains.
- Attach a tenant to tenant-owned records. Scope supported ORM queries and writes to the tenant context, and require explicit opt-out for cross-tenant maintenance.

## Consequences

If a relying party validates a signed access token offline, it can continue accepting that token until expiry. Revoking Ifora refresh tokens is not downstream logout. Application-layer tenancy is not a claim of database row-level security or verified multi-tenant deployment isolation.

## Repository evidence

- [Authorization](../../backend/app/oidc/authorize.py), [refresh rotation](../../backend/app/oidc/refresh.py), and [entitlement revocation](../../backend/app/oidc/entitlement_revocation.py)
- [Tenant scoping](../../backend/app/tenancy.py) and [tenant tests](../../backend/tests/test_tenancy.py)
- [OIDC refresh tests](../../backend/tests/test_oidc_refresh.py)
