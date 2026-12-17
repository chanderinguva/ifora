# ADR 008: Recipe engine (identity workflow automation)

## Status

Accepted. This backfill records the existing design and its current limits.

## Context

Identity changes can trigger workflows, but a failed or rolled-back change must not start a workflow. Operators also need to know what definition a job ran.

## Decision

- Publish versioned workflow definitions. Each job carries the definition and version it runs so later edits do not change the job in flight.
- Emit supported recipe events into a transactional outbox. When emitted by audit recording, the outbox and audit entries use the same database session as the triggering change.
- Dispatch committed events into jobs and execute them separately from the initiating request. The worker claims jobs with a lease; dispatch uses idempotency keys.

## Consequences

Committed events require a running worker before their workflows execute. An outbox is not a general audit-streaming service, tamper-evidence mechanism, or exactly-once guarantee for external actions. Restoring a version changes the draft; publishing it remains explicit.

## Repository evidence

- [Audit recording](../../backend/app/audit/service.py), [recipe events](../../backend/app/recipes/events.py), and [worker](../../backend/app/recipes/engine.py)
- [Recipe and job models](../../backend/app/recipes/models.py) and [execution tests](../../backend/tests/test_recipes.py)
