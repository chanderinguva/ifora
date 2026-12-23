"""Actual synthetic login with the opt-in SDK exporter; no network exporter."""
from structlog.testing import capture_logs
from fastapi.testclient import TestClient
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from backend.app.api import create_app
from backend.app.config import settings
from tests.conftest import ORIGIN, make_user


def test_trace_spans_no_secrets(monkeypatch, db):
    email = "trace-private@example.com"
    password = "TracePrivate$123456789"
    make_user(db, email, password=password)
    monkeypatch.setattr(settings, "OTEL_TRACING_ENABLED", True)
    candidate = create_app()
    exporter = InMemorySpanExporter()
    provider = candidate.state.request_tracing.provider
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    try:
        with capture_logs() as logs:
            with TestClient(candidate, base_url="http://localhost:8000") as client:
                response = client.post("/api/v1/login", headers={"Origin": ORIGIN},
                                       json={"email": email, "password": password})
        assert response.status_code == 200 and response.json()["success"] is True
        spans = exporter.get_finished_spans()
        assert len(spans) == 1
        span = spans[0]
        assert span.attributes["http.route"] == "/api/v1/login"
        assert span.attributes["http.response.status_code"] == 200
        assert not span.events
        trace_id = f"{span.context.trace_id:032x}"
        assert any(row["event"] == "request.trace" and row.get("trace_id") == trace_id for row in logs)
        assert email not in str(span.attributes) and password not in str(span.attributes)
        assert email not in str(span.resource.attributes) and password not in str(span.resource.attributes)
        assert "authorization" not in str(span.attributes).lower()
    finally:
        provider.shutdown()
