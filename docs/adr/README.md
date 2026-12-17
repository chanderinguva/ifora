# Architecture decision records

These summaries preserve the established decision numbers. They distinguish current repository behavior from intended outcomes and do not introduce new architecture.

| ADR | Decision |
| --- | --- |
| [005](005-oidc-provider.md) | OpenID Connect provider |
| [008](008-recipe-engine.md) | Recipe engine (identity workflow automation) |
| [013](013-authentication-policies.md) | Network zones and per-application authentication policies |
| [017](017-access-requests.md) | Self-service access requests |

## Finding the IFORA-58 topics

- **Token revocation and tenant isolation:** [ADR 005](005-oidc-provider.md) covers both design areas. The [revocation implementation](../../backend/app/oidc/entitlement_revocation.py) and [tenant query scoping](../../backend/app/tenancy.py) describe the repository behavior, not downstream logout or a deployment-wide isolation certification.
- **Event-driven audit:** [ADR 008](008-recipe-engine.md) covers the workflow outbox, not a general audit-streaming architecture.
- **Session management:** The [session model](../../backend/app/auth/session.py), [session revocation helper](../../backend/app/auth/sessions_util.py), and [authenticated request checks](../../backend/app/auth/deps.py) describe local browser sessions, including inactivity and absolute lifetime checks. [ADR 013](013-authentication-policies.md) covers the per-app use of authentication facts. [ADR 017](017-access-requests.md) concerns access requests, not session management.
