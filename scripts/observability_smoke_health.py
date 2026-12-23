import os, sys, httpx

base = "http://localhost:8000"
live = httpx.get(base + "/health/live", timeout=8)
ready = httpx.get(base + "/health/ready", timeout=8)
metrics = httpx.get(base + "/metrics", headers={"Authorization": "Bearer " + os.environ["METRICS_TOKEN"]}, timeout=15)
expect_up = sys.argv[1] == "up"
assert live.status_code == 200 and live.json() == {"status": "healthy"}, live.status_code
assert ready.status_code == (200 if expect_up else 503) and ready.json() == {
    "status": "ready" if expect_up else "not-ready"
}, ready.status_code
assert metrics.status_code == 200 and f"identityforge_redis_up {int(expect_up)}" in metrics.text
print("PASS real app dependency", sys.argv[1], "liveness 200 readiness", ready.status_code, "metrics guard stays functional")
