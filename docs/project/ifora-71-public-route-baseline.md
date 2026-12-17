# IFORA-71: Public route review baseline

Reviewed source revision: `6321ad4f941840d4ba134ea9fc264d9d2512be7d`. Scope is limited to public branding and password policy, and signed inbound recipe webhooks. This inventory is a static review, not evidence of deployed ingress controls or a passing test run.

| Method and route | Why callers do not need a browser session | Boundaries observed in source | Existing test suite |
| --- | --- | --- | --- |
| `GET /api/v1/branding` | Sign-in page loads branding before sign-in. | Display name, color, tagline, logo metadata and environment label; no request body or account data. | [Branding](../../backend/tests/test_branding.py) |
| `GET /api/v1/branding/logo` | Sign-in page loads the configured logo. | Validated raster image or not found; image-specific content and cache headers. No request body. | [Branding](../../backend/tests/test_branding.py) |
| `GET /api/v1/password-policy` | Pre-authentication password setup displays applicable rules. | Returns only user-facing rules and minimum length. No request body; no-cache response. | [Security policy](../../backend/tests/test_security_policy.py) |
| `POST /api/v1/hooks/recipes/{public_id}` | External callers authenticate the request itself. | HMAC with constant-time comparison, timestamp window, duplicate suppression, body validation, throttling and recipe quota. No payload reflected in the response. | [Recipe security](../../backend/tests/test_recipes_security.py): signature, replay and body-limit cases |

Before closing the ticket, run the named tests and record results against the reviewed commit. Check deployment-level throttling and size controls separately in the approved test environment rather than inferring them from application code. This PR changes no behavior.

## Evidence snapshot (2026-12-17)

The scoped router wiring in [`backend/app/api.py`](../../backend/app/api.py) was reread at `15f07111c08dde4822d35a61fa51a8d4116a43d0`. [PR #177](https://github.com/chanderinguva/ifora/pull/177) records the earlier application-level run. This snapshot did not rerun the suite or inspect live ingress.

| Scoped route | Named application-level evidence in the linked suite above |
| --- | --- |
| Branding summary | `test_public_branding_defaults_need_no_sign_in` |
| Branding logo | `test_logo_accepts_only_validated_raster_images` |
| Password policy | `test_public_password_rules_expose_only_the_rules` |
| Recipe webhook | `test_webhook_signature_checks`, `test_webhook_replay_is_deduplicated`, `test_webhook_limits_and_availability` |

Treat deployed request-size and throttling controls as unverified. Before closure, record the reviewed edge configuration revision, the approved non-production verification evidence, and an owner and closure gate for any confirmed finding. The four entries here are the ticket's scoped surfaces, not a global inventory of all intentionally public Ifora endpoints.
