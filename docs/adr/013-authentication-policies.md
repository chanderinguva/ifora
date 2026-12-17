# ADR 013: Network zones and per-application authentication policies

## Status

Accepted. This backfill records the existing design and its current limits.

## Context

Applications can require additional sign-in conditions beyond ordinary authentication and assignment. Those conditions should be evaluated consistently on the application entry points that enforce them.

## Decision

Use a shared evaluator to combine network zones, MFA, and authentication freshness. Evaluate blocked networks before allowed networks, then evaluate MFA and freshness using server-side session facts. A policy with an allow-list denies access if no configured zone matches. No configured policy adds no restriction at this layer; ordinary authentication and assignment still apply.

## Consequences

A matching network zone establishes only the evaluated source address, not device trust or the presence of a VPN client. These controls govern applicable Ifora-mediated sign-ins, not direct sign-in to a downstream application or continuous reevaluation of every existing session.

## Repository evidence

- [Policy evaluator](../../backend/app/policies/engine.py) and [admin API](../../backend/app/policies/routes.py)
- [OIDC entry points](../../backend/app/oidc/authorize_routes.py) and [SAML entry points](../../backend/app/saml/routes.py)
- [Application policy tests](../../backend/tests/test_auth_policies.py)
