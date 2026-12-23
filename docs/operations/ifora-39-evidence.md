# IFORA-39 synthetic operability verification

This is **disposable local verification only**, not a production RTO/RPO or capacity objective.
No production deployment, data, user accounts, network endpoints, credentials, or configuration were used.

- Pinned repository base: `ed463e65363f3eb9f032e90cd687596c84a31667`. All 491 tracked
  backend, scripts, Docker, documentation and root build-file blobs in the isolated archive were hash-verified
  against the pinned source before patch application.
- Runtime candidate image ID: `sha256:ef92a2f57bfdd7db1bccf040bbb69174456d20cf60743b90c5b65b333d4a1aed`.
  It was formed from the cached locked API image with the exact candidate backend and official hash-verified new SDK
  wheels, with no unrelated dependency version changes. FastAPI 0.162.5, Starlette 1.10.0, OTel SDK/API 1.45.2
  and semantic conventions 0.66b2. The image was used only for fresh internal-only fixture stacks.
- Touched pytest: `tests/test_metrics.py tests/test_tracing.py`: **7 passed**, 4.83 s, actual disposable PG/Redis and
  locked pytest 9.2.0. Locked Ruff 0.8.4 passed touched backend and the reusable smoke clients.
- Actual app smoke tests: 355 declared route identities at startup. Two positive GETs each for distinct synthetic
  admin-group and mounted SCIM user IDs incremented the same declared-route histogram/counter (no raw IDs or fixture
  credential values); two unmatched requests use the fixed fallback. Invalid/missing metrics tokens returned 401
  with no metric exposition. Healthy liveness/readiness returned 200. Actual stop of the unique scratch Redis
  container returned liveness 200/readiness 503/authorized scrape Redis gauge 0; restart restored readiness 200
  and Redis gauge 1. Existing legacy per-application metric labels are retained for compatibility; their cardinality
  is not bounded by the new route instrumentation.
- Tracing: real synthetic normal login with enabled SDK produced one span and matching captured local structured
  trace ID; actual server emitted one login trace line with trace ID, no synthetic credential sentinels or exception
  events. Disabled tracing created no provider and emitted zero login trace lines. No remote exporter.
- Prometheus: official Prometheus/promtool v3.17.0 Darwin arm64 release archive SHA-256
  `9b104a44c145964e774e03a846a81a7021afc2647410a8d486119ca72e8523df` verified.
  `promtool check rules docs/operations/prometheus-alerts.yml`: success, four rules.
  `promtool test rules docs/operations/prometheus-alerts.test.yml`: all four firing and non-firing fixture
  scenarios passed. Thresholds are examples, not configured production alerts.
- Safety: daemon-free scratch ownership guard fixture accepted correct private identity and rejected missing,
  multiple or invalid IDs, unrelated project, published port, external network and wrong volume. The actual
  final drill passed deliberately conflicting **synthetic** shell credential values to demonstrate that the
  isolated generated environment wins. Each backup/restore/counts call used a validated nonempty scratch
  Postgres container ID and explicit fixture DB/user, never a default container.
- Runbooks: local Redis outage, database restore, key rotation, stuck worker and lockout storm documented.
  No actual credential rotation, production restore, or live operational intervention was exercised.

## Final guarded disposable recovery drill

Recorded 2026-12-23 at 18:17:39 UTC. Exact runtime candidate above; final safety-fixed drill script;
unique source/destination Compose projects and private internal networks. Both projects were removed,
and exact labels were checked afterward: zero remaining containers, volumes or networks.

| Observed verification | Result |
| --- | --- |
| Migration at application head | 0066 |
| Source and recovered tenants/users/groups | 1 / 26 / 4 |
| Applications and assignments | 0 / 0 |
| Dump bytes | 322775 |
| Backup / restore / destination API startup | 1.3 s / 3.1 s / 4.5 s |
| Restore start through readiness and two normal sign-ins | **8.870 s observed** |
| Latest committed synthetic source write vs newest recovered write | **2.449 s observed write gap** |
| Marker verification | Pre-backup marker intact; post-backup marker absent |
| Repeat restore into non-empty destination | Refused |
| Rollback to an older release | Not exercised |

Elapsed wall time was cross-checked against shell elapsed seconds to reject invalid cross-process clock
measurements. The simulated write gap is a fixture measurement, not the established production backup
cadence or a guaranteed recovery point objective. Earlier trial measurements have been superseded by
this guarded run. No backup location, synthetic identities, credentials or raw marker contents are recorded.
