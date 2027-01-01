"""Manually run with the offline export tool's Python and Node dependencies."""

import ast
import hashlib
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import export_public_reference as exporter


ROOT = Path(__file__).resolve().parents[2]
FILES = (
    exporter.SPEC_PATH,
    "frontend/src/lib/openapi.ts",
    "sdk/python/generate.py",
    "scripts/devtools/export_public_reference.py",
)
EXPECTED = {
    "/.well-known/openid-configuration": False,
    "/oauth/jwks": False,
    "/saml/metadata": False,
    "/scim/v2/ServiceProviderConfig": True,
    "/scim/v2/ResourceTypes": True,
    "/scim/v2/Schemas": True,
    "/scim/v2/Users": True,
    "/scim/v2/Groups": True,
}


def reorder(value, rng):
    if isinstance(value, dict):
        entries = list(value.items())
        if rng is None:
            entries.reverse()
        else:
            rng.shuffle(entries)
        return {key: reorder(item, rng) for key, item in entries}
    if isinstance(value, list):
        return [reorder(item, rng) for item in value]
    return value


def read_bundle(path):
    return {item.name: item.read_bytes() for item in path.iterdir()}


class ExportCommandTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.scratch = Path(self.temp.name)
        self.checkout = self.scratch / "checkout"
        for name in FILES:
            target = self.checkout / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        self.spec_file = self.checkout / exporter.SPEC_PATH
        self.spec = json.loads(self.spec_file.read_bytes())

    def command(self, destination, hash_seed="0"):
        env = dict(os.environ, PYTHONHASHSEED=hash_seed)
        return subprocess.run(
            [sys.executable, "-B", str(self.checkout / FILES[-1]), "--output", str(destination)],
            cwd=self.scratch, capture_output=True, text=True, timeout=70, env=env,
        )

    def test_repeat_and_reordered_inputs_produce_identical_versioned_bundles(self):
        original_sources = {name: (self.checkout / name).read_bytes() for name in FILES}
        baseline_dir = self.scratch / "first"
        result = self.command(baseline_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        baseline = read_bundle(baseline_dir)
        # CLI runs in a fresh process from a non-repository cwd each time.
        for n, spec in enumerate((self.spec, reorder(self.spec, None), reorder(self.spec, random.Random(40)))):
            self.assertEqual(spec, self.spec)
            raw = json.dumps(spec).encode("utf-8")
            self.spec_file.write_bytes(raw)
            if n:
                self.assertNotEqual(raw, original_sources[exporter.SPEC_PATH])
            dest = self.scratch / f"repeat-{n}"
            result = self.command(dest, str(n + 11))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(read_bundle(dest), baseline)
            self.assertEqual(self.spec_file.read_bytes(), raw)
        for name in FILES[1:]:
            self.assertEqual((self.checkout / name).read_bytes(), original_sources[name])

        version = self.spec["info"]["version"]
        openapi = f"ifora-openapi-{version}.json"
        postman = f"ifora-postman-{version}.json"
        sdk = f"ifora-python-source-{version}.py"
        manifest = f"ifora-manifest-{version}.json"
        self.assertEqual(set(baseline), {openapi, postman, sdk, manifest})
        self.assertEqual(json.loads(baseline[openapi]), self.spec)
        document = json.loads(baseline[openapi])
        self.assertEqual(set(document["paths"]), set(EXPECTED))
        for path, bearer in EXPECTED.items():
            self.assertEqual(set(document["paths"][path]), {"get"})
            self.assertEqual(
                document["paths"][path]["get"]["security"],
                [{"scimBearer": []}] if bearer else [],
            )
        receipt = json.loads(baseline[manifest])
        self.assertEqual(receipt, {
            "reference_version": version,
            "source": exporter.SPEC_PATH,
            "artifacts": {name: {
                "bytes": len(baseline[name]),
                "sha256": hashlib.sha256(baseline[name]).hexdigest(),
            } for name in (openapi, postman, sdk)},
        })

        collection = json.loads(baseline[postman])
        self.assertEqual(collection["info"]["name"], f'{self.spec["info"]["title"]} {version}')
        self.assertEqual(collection["variable"], [{"key": "baseUrl", "value": ""}, {"key": "scimToken", "value": ""}])
        rows = [item["request"] for folder in collection["item"] for item in folder["item"]]
        self.assertCountEqual(
            [(row["method"], row["url"]["raw"]) for row in rows],
            [("GET", "{{baseUrl}}" + path) for path in EXPECTED],
        )
        for row in rows:
            path = row["url"]["raw"].removeprefix("{{baseUrl}}")
            expected = {"type": "bearer", "bearer": [{"key": "token", "value": "{{scimToken}}", "type": "string"}]} if EXPECTED[path] else {"type": "noauth"}
            self.assertEqual(row["auth"], expected)
            self.assertTrue(all(param["value"] == "" for param in row["url"]["query"]))

        compile(baseline[sdk], "<local generated Python source>", "exec")
        tree = ast.parse(baseline[sdk])
        operations = next(
            ast.literal_eval(node.value) for node in tree.body
            if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == "OPERATIONS" for target in node.targets)
        )
        self.assertCountEqual([(method, path) for method, path, _ in operations], [("GET", p) for p in EXPECTED])
        for data in baseline.values():
            self.assertNotIn(str(self.scratch).encode(), data)
        for name in sorted(baseline):
            print(f"{hashlib.sha256(baseline[name]).hexdigest()}  {len(baseline[name])} bytes  {name}")

    def test_invalid_version_rejected_without_writes(self):
        for version in ("../1.0.0", "1.0", "", None, "1.0.0\n", "01.2.3", "1.2.3-rc.1"):
            with self.subTest(version=version):
                self.spec["info"]["version"] = version
                self.spec_file.write_text(json.dumps(self.spec))
                dest = self.scratch / "invalid"
                self.assertNotEqual(self.command(dest).returncode, 0)
                self.assertFalse(dest.exists())

    def test_unreviewed_operations_or_auth_rejected_without_writes(self):
        for change in ("extra", "write", "auth", "missing"):
            with self.subTest(change=change):
                spec = json.loads(json.dumps(self.spec))
                users = spec["paths"]["/scim/v2/Users"]
                if change == "extra":
                    spec["paths"]["/api/v1/admin/secret"] = users
                elif change == "write":
                    users["post"] = users["get"]
                elif change == "auth":
                    users["get"]["security"] = []
                else:
                    del spec["paths"]["/scim/v2/Users"]
                self.spec_file.write_text(json.dumps(spec))
                dest = self.scratch / "outside-scope"
                self.assertNotEqual(self.command(dest).returncode, 0)
                self.assertFalse(dest.exists())

    def test_unreviewed_spec_features_rejected_without_writes(self):
        for change in ("openapi", "webhooks", "callbacks", "scheme", "scheme_extra",
                       "scheme_metadata", "scheme_missing", "components_callbacks", "external_reference", "response_links"):
            with self.subTest(change=change):
                spec = json.loads(json.dumps(self.spec))
                users = spec["paths"]["/scim/v2/Users"]["get"]
                if change == "openapi":
                    spec["openapi"] = "3.1.0"
                elif change == "webhooks":
                    spec["webhooks"] = {"hook": {"post": {}}}
                elif change == "callbacks":
                    users["callbacks"] = {"hook": {"https://example.invalid": {"post": {}}}}
                elif change == "scheme":
                    spec["components"]["securitySchemes"]["scimBearer"]["scheme"] = "basic"
                elif change == "scheme_extra":
                    spec["components"]["securitySchemes"]["new"] = {"type": "apiKey"}
                elif change == "scheme_metadata":
                    spec["components"]["securitySchemes"]["scimBearer"]["bearerFormat"] = "JWT"
                elif change == "scheme_missing":
                    del spec["components"]["securitySchemes"]["scimBearer"]["type"]
                elif change == "components_callbacks":
                    spec["components"]["callbacks"] = {"hook": {"request": {"post": {}}}}
                elif change == "external_reference":
                    users["responses"]["200"] = {"$ref": "https://example.invalid/schema"}
                elif change == "response_links":
                    users["responses"]["200"]["links"] = {"write": {"operationRef": "#/paths/write"}}
                self.spec_file.write_text(json.dumps(spec))
                dest = self.scratch / "unreviewed-feature"
                self.assertNotEqual(self.command(dest).returncode, 0)
                self.assertFalse(dest.exists())

    def test_scim_description_is_allowed_without_changing_scheme(self):
        self.spec["components"]["securitySchemes"]["scimBearer"]["description"] = "Reviewed SCIM token guidance."
        self.assertEqual(exporter.validate_scope(self.spec), self.spec["info"]["version"])

    def test_existing_destinations_are_not_modified(self):
        existing = self.scratch / "existing"
        existing.mkdir()
        for marker in (False, True):
            if marker:
                (existing / "keep").write_bytes(b"existing")
            before = read_bundle(existing)
            self.assertNotEqual(self.command(existing).returncode, 0)
            self.assertEqual(read_bundle(existing), before)
        symlink = self.scratch / "link"
        symlink.symlink_to(self.scratch / "missing")
        self.assertNotEqual(self.command(symlink).returncode, 0)
        self.assertTrue(symlink.is_symlink())

    def test_generator_failure_does_not_create_output(self):
        dest = self.scratch / "generation-failed"
        with patch.object(exporter, "run_generator", side_effect=exporter.ExportError("synthetic failure")):
            self.assertEqual(exporter.main(["--output", str(dest)]), 1)
        self.assertFalse(dest.exists())

    def test_output_write_failure_removes_partial_bundle(self):
        dest = self.scratch / "write-failed"
        real_open = Path.open

        def fail_second(path, *args, **kwargs):
            if path.name == "second":
                raise OSError("synthetic failure")
            return real_open(path, *args, **kwargs)

        with patch.object(Path, "open", fail_second):
            with self.assertRaises(exporter.ExportError):
                exporter.write_bundle(dest, {"first": b"one", "second": b"two"})
        self.assertFalse(dest.exists())

    def test_concurrent_destination_claim_does_not_overwrite(self):
        dest = self.scratch / "conflict"
        dest.mkdir()
        (dest / "first").write_bytes(b"keep")
        with self.assertRaises(exporter.ExportError):
            exporter.write_bundle(dest, {"first": b"replacement"})
        self.assertEqual(read_bundle(dest), {"first": b"keep"})


if __name__ == "__main__":
    unittest.main()
