# Ifora local operator runbooks (IFORA-39)

## Signal interpretation

`/health` retains the legacy response. `/health/live` reports only process liveness; `/health/ready` returns a
generic status and HTTP 503 if database access, migration head, or Redis checks fail. This does not alter the
production reverse proxy or existing healthcheck configuration. New health paths are tenant-independent (exact
path match only) to support local probes; they expose no host, version, or configuration values. Keep probes
and the existing protected `/metrics` endpoint on private operator access. Do not add public ingress access.

The request counts and duration histogram are local to the one API process used by the current Docker image.
They reset on restart. Prometheus can aggregate independent instances if the deployment is scaled, but cannot
recover reset data. New route labels come from declared route objects, never the request path; unmatched routes
share a sentinel. Methods/status classes are finite. The existing per-application provisioning gauges retain
their compatibility labels; their app-ID cardinality is not bounded by this change. Do not claim otherwise.
Password login outcomes distinguish a completed session from MFA/password-change steps; the failure spike alert
refers specifically to rejected password requests, not every sign-in mechanism. If a DB query cannot be completed,
its gauges are absent rather than silently reported as zero.

Optional local OpenTelemetry needs the pinned SDK dependency. Disabled by default. No request header/body,
email, token, exception event, or remote exporter is configured by the instrumentation. Local trace IDs correlate
request span records and existing structured application logs only. Do not ship them or enable remote export as
part of this change. Validate alert examples locally with `promtool check rules docs/operations/prometheus-alerts.yml`.
Also validate alert firing/non-firing with `promtool test rules docs/operations/prometheus-alerts.test.yml`.
These are example thresholds, not measured SLAs or notification setup.

To repeat the real synthetic route, Redis outage and trace checks, supply an explicitly reviewed locally built immutable image ID
(obtain it with `docker image inspect -f '{{.Id}}' <local-tag>`) to `IFORA_OBSERVABILITY_API_IMAGE=<local-image-id> bash scripts/test_observability.sh true` and repeat with
`false`. Each run creates a fresh internal-only network, database, Redis and API, stops/restarts only its own
Redis container, and removes only its recorded IDs. A cleanup error fails the run and retains its private fixture env.
The drill guard has a daemon-free fixture test: `bash scripts/tests/test_restore_drill_guard.sh`.

## Redis outage

- Trigger: readiness fails, Redis dependency gauge reaches zero, worker heartbeat ages or rate limiter reports Redis errors.
- Triage: confirm process liveness independently; inspect Redis container state and configured private network;
  verify Redis service ping using the deployment's existing secure procedure. Do not display auth values or dump keys.
- Contain: credential endpoints intentionally fail closed when Redis is unavailable. Do not switch
  RATE_LIMIT_FAIL_CLOSED or disable throttling to get a green dashboard. Already-valid sessions follow existing behavior.
- Recover: restore Redis connectivity through the authorized operations procedure; verify readiness, normal synthetic sign-in,
  worker heartbeat and queue lag from a disposable test environment first. Escalate persistent failure.

## Database restore

- Trigger: verified database loss or corruption, or approved recovery exercise. Stop writes through the existing runbook;
  preserve the original volume and backup manifest. Never restore on top of a live stack unattended.
- Use the README's backup/restore procedure and latest verified dump, keep separate encryption-key material private.
  Restore into an empty uniquely owned disposable project first. Check checksum, migration head and seeded counts.
- `scripts/restore-drill.sh` requires a locally built, exact reviewed API image and unique source/destination projects. Never supply a live container as the restore target. The drill verifies exact container/
  project/service identity, internal network and dedicated Postgres volume before any backup or restore.
  Specify `IFORA_DRILL_API_IMAGE` as the immutable local image ID,, verified `IFORA_DRILL_COMMIT` and an unused private
  `IFORA_DRILL_EVIDENCE_FILE`. No host ports or external dependencies are needed for the run.
- Evidence: end-to-end restore start through readiness and successful normal admin/seed login, timestamps of the last
  synthetic write before simulated outage versus the newest recovered write, matched counts and migration revision,
  and rollback status. Report these as **observed synthetic RTO/RPO measurements**, not production objectives or guarantees.
  RPO is a measured write-gap in this controlled fixture, not a backup-cadence SLA. Do not include raw marker data,
  backup paths or credentials. Actual production recovery requires separate authorization.

## Key rotation

- Trigger: approved credential lifetime or suspected exposure. Inventory which family is affected and dependants;
  never paste, echo or export keys. Keep rollback/recovery material private.
- Existing encryption supports current/previous-key reads for relevant connector and recipe data. A successful startup
  or read does not show all rows were rewrapped. Do not retire the previous key based on that result alone. SAML staged
  certificates are published before activation; relying-party uptake must be checked separately.
- Existing provisioning connection tests use the stored credential, not test-before-swap. Request a scoped rotation
  plan and verified synthetic restore/rewrap evidence before touching a live credential. See README credential lifecycle status.

## Stuck worker

- Trigger: queue age or heartbeat alert. Check recipe-worker health and private service state; verify DB/Redis
  readiness and queue depth first. Distinguish delayed queued tasks, currently running work, and exhausted retries.
- Use existing Activity/retry UI or approved operator runbook. Do not reset a running lease, discard queued work,
  recreate downstream accounts, or change worker concurrency on the basis of an alert. Preserve audit evidence.
- Verify observed recovery in a synthetic fixture, queue age decreases, worker heartbeat returns, and the same downstream
  account remains intact. Escalate exhausted retries or unknown remote outcome to the responsible operator.

## Lockout storm

- Trigger: sustained rejected password attempts; inspect aggregate counts and authorized System Log events for device/tenant
  context. Do not export users, passwords, tokens, or raw logs into public evidence.
- Check Redis readiness and baseline legitimate traffic, isolate upstream dependency failure versus policy behavior.
  Keep fallback credential protections and account lockouts in place. Do not lower password checks or bulk-unlock accounts.
- Use the authorized individual recovery procedures for affected users; validate correct authentication and expected
  existing lockout behavior with synthetic accounts. Escalate widespread unexpected failures to security and operations.
