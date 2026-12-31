import json
from pathlib import Path
from runpy import run_path


def test_public_reference_generation_is_deterministic():
    root = Path(__file__).resolve().parents[3]
    generator = run_path(str(root / "sdk/python/generate.py"))
    spec = json.loads((root / "frontend/public/developer-api/v1/openapi.json").read_text(encoding="utf-8"))
    first, count = generator["build"](spec)
    repeated, repeated_count = generator["build"](spec)
    reordered, reordered_count = generator["build"](json.loads(json.dumps(spec, sort_keys=True)))
    expected = sum(method in item for item in spec["paths"].values() for method in generator["METHODS"])

    assert count == repeated_count == reordered_count == expected > 0
    assert first.encode("utf-8") == repeated.encode("utf-8") == reordered.encode("utf-8")
    compile(first, "<public reference SDK>", "exec")
