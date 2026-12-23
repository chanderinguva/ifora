"""/metrics: off by default, token protected, aggregate counts only."""

from backend.app.config import settings
from tests.conftest import Api
from tests.recipe_helpers import new_user, new_group
from tests.test_scim import Scim, mk, mk_token

TOKEN = "t" * 40


def scrape(token=None):
    h = {"Authorization": f"Bearer {token}"} if token else {}
    return Api().c.get("/metrics", headers=h)


def test_endpoint_does_not_exist_without_a_token_setting(monkeypatch):
    monkeypatch.setattr(settings, "METRICS_TOKEN", "")
    assert scrape(TOKEN).status_code == 404


def test_weak_token_setting_is_refused(monkeypatch):
    monkeypatch.setattr(settings, "METRICS_TOKEN", "short")
    assert scrape("short").status_code == 404


def test_requires_the_exact_bearer_token(monkeypatch):
    monkeypatch.setattr(settings, "METRICS_TOKEN", TOKEN)
    for denied in (scrape(), scrape("wrong" * 8)):
        assert denied.status_code == 401
        assert "# TYPE" not in denied.text and "identityforge_" not in denied.text
    r = scrape(TOKEN)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/plain")


def test_exposes_counts_without_personal_data(monkeypatch, admin):
    monkeypatch.setattr(settings, "METRICS_TOKEN", TOKEN)
    new_user(admin, "metric.person@example.com")
    body = scrape(TOKEN).text
    assert "# TYPE identityforge_users gauge" in body and 'identityforge_users{status="active"}' in body
    assert "identityforge_recipe_worker_up" in body and "identityforge_active_sessions" in body
    assert "metric.person" not in body and "example.com" not in body


def test_metrics_route_template_labels(monkeypatch, admin, db):
    monkeypatch.setattr(settings, "METRICS_TOKEN", TOKEN)
    scim = Scim(mk_token(db))
    from backend.app.api import app

    metrics = app.state.request_metrics
    root_template = "/api/v1/admin/groups/{group_id}"
    # Resolve the finite declaration from the app registry, not from request values.
    # The SCIM identifier parameter name may be public_id or user_id; use the actual declared route.
    child_templates = [path for path in metrics.templates.values()
                       if path.startswith("/scim/v2/Users/{")]
    assert len(set(child_templates)) == 1
    child_template = child_templates[0]

    def sample(body, key):
        return next((float(line[len(key) + 1:]) for line in body.splitlines()
                     if line.startswith(key + " ")), 0)

    before = metrics.render()
    for index in range(2):
        gid = new_group(admin, f"metric-group-{index}")
        user = mk(scim, f"metric-private-{index}")
        assert admin.get(f"/admin/groups/{gid}").status_code == 200
        assert scim.get(f"/Users/{user['id']}").status_code == 200
        assert admin.c.get(f"/unknown-metric-sentinel-{index}").status_code == 404
        body = scrape(TOKEN).text
        assert f'route="{root_template}"' in body
        assert f'route="{child_template}"' in body
        assert user["id"] not in body
        assert "metric-private" not in body
        assert f'route="/api/v1/admin/groups/{gid}"' not in body
    assert "# TYPE identityforge_http_request_duration_seconds histogram" in body
    for template, status in ((root_template, "2xx"), (child_template, "2xx"), ("__unmatched__", "4xx")):
        count = f'identityforge_http_requests_total{{method="GET",route="{template}",status_class="{status}"}}'
        histogram_count = f'identityforge_http_request_duration_seconds_count{{method="GET",route="{template}"}}'
        assert sample(body, count) - sample(before, count) == 2
        assert sample(body, histogram_count) - sample(before, histogram_count) == 2
    assert "unknown-metric-sentinel" not in body
    assert "identityforge_database_up 1" in body
    assert "identityforge_migrations_at_head 1" in body
    assert "identityforge_redis_up 1" in body


def test_health_live_ready_with_disposable_dependencies():
    client = Api().c
    assert client.get("/health/live").json() == {"status": "healthy"}
    result = client.get("/health/ready")
    assert result.status_code == 200
    assert result.json() == {"status": "ready"}
