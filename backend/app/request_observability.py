"""Process-local, bounded request telemetry. Never label a request's raw path."""

from collections import Counter, defaultdict
from contextlib import nullcontext
from threading import Lock
from time import perf_counter

UNMATCHED = "__unmatched__"
METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"})
BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1., 2.5, 5., 10.)
LOGIN_ROUTE = "/api/v1/login"
LOGIN_OUTCOMES = frozenset({"session", "mfa_required", "password_change_required"})
PROBE_PATHS = frozenset({"/health", "/health/live", "/health/ready", "/metrics"})


def route_templates(routes, prefix=""):
    """Snapshot trusted route-object identities and declared templates once at app startup."""
    found = {}

    def merge(items):
        for identity, template in items.items():
            # A router reused with multiple prefixes is ambiguous from its original object alone.
            found[identity] = template if identity not in found or found[identity] == template else UNMATCHED

    for route in routes:
        # Pinned FastAPI uses included-router wrappers, whose original routes are matched
        # with a declared prefix. Older FastAPI materializes prefixed APIRoutes directly.
        original = getattr(route, "original_router", None)
        context = getattr(route, "include_context", None)
        if original is not None and context is not None:
            merge(route_templates(original.routes, prefix + context.prefix))
            continue
        children = getattr(route, "routes", None)
        if children:
            merge(route_templates(children, prefix + route.path.rstrip("/")))
        elif hasattr(route, "path_format"):
            merge({id(route): prefix + route.path_format})
    return found


def _labels(route, method, **extra):
    # Values originate in the finite startup registry, fixed allowlists or literals.
    values = {"route": route, "method": method, **extra}
    def escape(value):
        return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    return "{" + ",".join(f'{key}="{escape(value)}"' for key, value in sorted(values.items())) + "}"


class RequestMetrics:
    def __init__(self, templates):
        self.templates = dict(templates)
        self._lock = Lock()
        self._requests = Counter()
        self._login_outcomes = Counter()
        self._histograms = defaultdict(lambda: [0, 0., [0] * len(BUCKETS)])

    def observe(self, scope, status, duration):
        route = self.templates.get(id(scope.get("route")), UNMATCHED)
        if route in PROBE_PATHS:
            return
        method = scope.get("method")
        method = method if method in METHODS else "OTHER"
        status_class = f"{status // 100}xx" if isinstance(status, int) and 100 <= status <= 599 else "other"
        with self._lock:
            self._requests[(route, method, status_class)] += 1
            if route == LOGIN_ROUTE and method == "POST":
                outcome = scope.get("ifora.login_outcome")
                if status != 200 or outcome not in LOGIN_OUTCOMES:
                    outcome = {401: "rejected", 403: "refused", 422: "invalid_request",
                               429: "throttled", 503: "unavailable"}.get(status, "other")
                self._login_outcomes[outcome] += 1
            h = self._histograms[(route, method)]
            h[0] += 1
            h[1] += duration
            for i, upper in enumerate(BUCKETS):
                if duration <= upper:
                    h[2][i] += 1

    def render(self):
        with self._lock:
            requests = dict(self._requests)
            login_outcomes = dict(self._login_outcomes)
            histograms = {key: (v[0], v[1], tuple(v[2])) for key, v in self._histograms.items()}
        name = "identityforge_http_requests_total"
        hist = "identityforge_http_request_duration_seconds"
        out = [f"# HELP {name} HTTP requests by declared route, method and status class.",
               f"# TYPE {name} counter"]
        for (route, method, status), count in sorted(requests.items()):
            out.append(f"{name}{_labels(route, method, status_class=status)} {count}")
        login = "identityforge_password_login_requests_total"
        out += [f"# HELP {login} Password login endpoint outcomes; MFA/password-change outcomes are not sessions.",
                f"# TYPE {login} counter"]
        for outcome, count in sorted(login_outcomes.items()):
            out.append(f'{login}{{outcome="{outcome}"}} {count}')
        out += [f"# HELP {hist} HTTP request processing latency in seconds.",
                f"# TYPE {hist} histogram"]
        for (route, method), (count, total, buckets) in sorted(histograms.items()):
            for upper, bucket_count in zip(BUCKETS, buckets):
                out.append(f"{hist}_bucket{_labels(route, method, le=f'{upper:g}')} {bucket_count}")
            out.append(f"{hist}_bucket{_labels(route, method, le='+Inf')} {count}")
            out.append(f"{hist}_sum{_labels(route, method)} {total:g}")
            out.append(f"{hist}_count{_labels(route, method)} {count}")
        return "\n".join(out) + "\n"


class RequestObservabilityMiddleware:
    def __init__(self, app, metrics, tracing=None):
        self.app = app
        self.metrics = metrics
        self.tracing = tracing

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        started = perf_counter()
        status = None

        async def capture(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        with self.tracing.span() if self.tracing else nullcontext(None) as trace:
            try:
                await self.app(scope, receive, capture)
            except Exception:
                if status is None:
                    status = 500
                raise
            finally:
                self.metrics.observe(scope, status, max(0., perf_counter() - started))
                if trace is not None:
                    route = self.metrics.templates.get(id(scope.get("route")), UNMATCHED)
                    method = scope.get("method")
                    trace.set_attribute("http.route", route)
                    trace.set_attribute("http.request.method", method if method in METHODS else "OTHER")
                    if isinstance(status, int) and 100 <= status <= 599:
                        trace.set_attribute("http.response.status_code", status)
