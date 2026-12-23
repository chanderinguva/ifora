import os
import httpx
from backend.app.api import app  # load model registry as the real app does
from backend.app.scim import auth
from backend.app.scim.models import ScimToken
from backend.app.tenancy import tenant_session

base = "http://localhost:8000"
admin = httpx.Client(base_url=base, headers={"Origin": "http://localhost:3000"}, timeout=10)
email = "metric-synthetic@test.example"
password = "SyntheticOp$42strong!"
response = admin.post(
    "/api/v1/admin/bootstrap",
    json={
        "email": email,
        "password": password,
        "first_name": "Synthetic",
        "last_name": "Operator",
        "secret_key": os.environ["ADMIN_SECRET_KEY"],
    },
)
assert response.status_code == 200, ("bootstrap", response.status_code)
response = admin.post("/api/v1/login", json={"email": email, "password": password})
assert response.status_code == 200 and response.json()["success"] is True, ("login", response.status_code)
admin.headers["X-CSRF-Token"] = response.json()["csrf_token"]
token = auth.new_token()
with tenant_session() as db:
    db.add(ScimToken(name="synthetic-metrics", token_hash=auth.hash_token(token), token_prefix=token[:13]))
    db.commit()
scim = httpx.Client(base_url=base, headers={"Authorization": f"Bearer {token}", "Content-Type": "application/scim+json"}, timeout=10)
uuids = []
for i in range(2):
    r = admin.post("/api/v1/admin/groups", json={"name": f"metric-group-private-{i}"})
    assert r.status_code == 201, ("create group", r.status_code)
    gid = r.json()["id"]
    assert admin.get(f"/api/v1/admin/groups/{gid}").status_code == 200
    r = scim.post(
        "/scim/v2/Users",
        json={
            "schemas": ["urn:ietf:params:scim:schemas:core:2.0:User"],
            "userName": f"metric-user-private-{i}",
            "name": {"givenName": "Synthetic", "familyName": "User"},
            "emails": [{"value": f"private{i}@test.example", "type": "work", "primary": True}],
            "active": True,
        },
    )
    assert r.status_code == 201, ("SCIM create", r.status_code)
    uid = r.json()["id"]
    uuids.append(uid)
    assert scim.get(f"/scim/v2/Users/{uid}").status_code == 200
deny = httpx.get(base + "/metrics", timeout=10)
assert deny.status_code == 401 and "# TYPE" not in deny.text and "identityforge_" not in deny.text
# Existing guard's exact wrong-token contract, disposable synthetic token only.
deny = httpx.get(base + "/metrics", headers={"Authorization": "Bearer " + "wrong" * 8}, timeout=10)
assert deny.status_code == 401 and "# TYPE" not in deny.text
r = httpx.get(base + "/metrics", headers={"Authorization": "Bearer " + os.environ["METRICS_TOKEN"]}, timeout=10)
assert r.status_code == 200, ("metrics", r.status_code)
body = r.text
assert 'identityforge_http_request_duration_seconds_count{method="GET",route="/api/v1/admin/groups/{group_id}"} 2' in body
assert 'identityforge_http_request_duration_seconds_count{method="GET",route="/scim/v2/Users/{uid}"} 2' in body
assert 'identityforge_password_login_requests_total{outcome="session"} 1' in body
assert all(x not in body for x in uuids + [email, password, token, "metric-group-private", "metric-user-private"])
assert "identityforge_database_up 1" in body and "identityforge_redis_up 1" in body and "identityforge_migrations_at_head 1" in body
assert httpx.get(base + "/health/live", timeout=5).json() == {"status": "healthy"}
assert httpx.get(base + "/health/ready", timeout=5).json() == {"status": "ready"}
print(
    "PASS real app: group and mounted SCIM route counts 2 each; bounded labels, no raw sentinel; login session outcome; metrics denied/authorized and healthy ready"
)


if os.environ["OTEL_TRACING_ENABLED"] == "false":
    assert app.state.request_tracing.provider is None
    print("PASS tracing disabled; no SDK provider")
    raise SystemExit(0)
# Actual SDK in-memory capture on the normal authentication path, same disposable migrated DB.
from backend.app.api import create_app
from fastapi.testclient import TestClient
from structlog.testing import capture_logs
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

candidate = create_app()
provider = candidate.state.request_tracing.provider
assert provider is not None
exporter = InMemorySpanExporter()
provider.add_span_processor(SimpleSpanProcessor(exporter))
try:
    with capture_logs() as logs:
        with TestClient(candidate, base_url="http://localhost:8000") as tc:
            result = tc.post("/api/v1/login", headers={"Origin": "http://localhost:3000"}, json={"email": email, "password": password})
            assert result.status_code == 200 and result.json()["success"]
    spans = exporter.get_finished_spans()
    assert len(spans) == 1, len(spans)
    span = spans[0]
    assert span.attributes["http.route"] == "/api/v1/login", span.attributes
    assert not span.events
    tid = f"{span.context.trace_id:032x}"
    assert any(row["event"] == "request.trace" and row.get("trace_id") == tid for row in logs)
    assert email not in str(span.attributes) and password not in str(span.attributes)
    assert email not in str(span.resource.attributes) and password not in str(span.resource.attributes)
    print("PASS actual SDK synthetic login, matching local trace ID record, no credentials, no exception events")
finally:
    provider.shutdown()
