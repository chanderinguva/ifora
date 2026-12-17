# ADR 017: Self-service access requests

## Status

Accepted. This backfill records the existing design and its current limits.

## Context

Employees need to request eligible applications without the request itself granting access. Administrators and approvers need attributable decisions.

## Decision

Keep the request and its decision separate from existing application assignments. Eligible requests enter a pending state. Applications without an approval policy use the administrator decision flow; requests with a policy are routed to the authorized approvers for each stage. Prohibit self-approval and record the relevant decisions in audit events.

## Consequences

Access does not follow from submitting a request. Final approval requires an active application and requester, checks separation-of-duties conflicts, and grants access through the ordinary assignment path. A request workflow is not a periodic access review campaign or downstream sign-in control.

## Repository evidence

- [Access request models](../../backend/app/access_requests/models.py) and [request and approval routes](../../backend/app/access_requests/routes.py)
- [Access requests tests](../../backend/tests/test_access_requests.py)
