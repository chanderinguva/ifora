# IFORA-71: Public route review baseline

Reviewed source revision: `6321ad4f941840d4ba134ea9fc264d9d2512be7d`. Scope is limited to public branding and password policy, and signed inbound recipe webhooks. This inventory is a static review, not evidence of deployed ingress controls or a passing test run.

| Method and route | Why callers do not need a browser session | Boundaries observed in source | Existing test suite |
| --- | --- | --- | --- |
| `GET /api/v1/branding` | Sign-in page loads branding before sign-in. | Display name, color, tagline, logo metadata and environment label; no request body or account data. | [Branding](../../backend/tests/test_branding.py) |
| `GET /api/v1/branding/logo` | Sign-in page loads the configured logo. | Validated raster image or not found; image-specific content and cache headers. No request body. | [Branding](../../backend/tests/test_branding.py) |
| `GET /api/v1/password-policy` | Pre-authentication password setup displays applicable rules. | Returns only user-facing rules and minimum length. No request body; no-cache response. | [Security policy](../../backend/tests/test_security_policy.py) |
| `POST /api/v1/hooks/recipes/{public_id}` | External callers authenticate the request itself. | HMAC with constant-time comparison, timestamp window, duplicate suppression, body validation, throttling and recipe quota. No payload reflected in the response. | [Recipe security](../../backend/tests/test_recipes_security.py): signature, replay and body-limit cases |

Before closing the ticket, run the named tests and record results against the reviewed commit. Check deployment-level throttling and size controls separately in the approved test environment rather than inferring them from application code. This PR changes no behavior.
