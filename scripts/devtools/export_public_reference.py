#!/usr/bin/env python3
"""Build a local, version-named bundle of the curated public reference."""

import argparse
import ast
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC_PATH = "frontend/public/developer-api/v1/openapi.json"
POSTMAN_GENERATOR = ROOT / "frontend/src/lib/openapi.ts"
SDK_GENERATOR = ROOT / "sdk/python/generate.py"
EXPECTED_AUTH = {
    "/.well-known/openid-configuration": False,
    "/oauth/jwks": False,
    "/saml/metadata": False,
    "/scim/v2/ServiceProviderConfig": True,
    "/scim/v2/ResourceTypes": True,
    "/scim/v2/Schemas": True,
    "/scim/v2/Users": True,
    "/scim/v2/Groups": True,
}

# Invoke the existing pure generators, not the Python generator's network/
# package-writing main() or the browser's download() function.
NODE_BUILD = """
import { readFileSync } from 'node:fs';
const { operations, postmanCollection } = await import(process.argv[1]);
const spec = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(postmanCollection(spec, operations(spec)), null, 2));
"""
PYTHON_BUILD = """
import json, runpy, sys
source, count = runpy.run_path(sys.argv[1])["build"](json.load(sys.stdin))
if count != 8:
    raise ValueError("Expected eight operations")
sys.stdout.buffer.write(source.encode("utf-8"))
"""


class ExportError(Exception):
    """An expected failure that can be reported without dumping source data."""


def json_bytes(value):
    # Sort mapping keys recursively, but preserve ordered lists (parameters,
    # enums, alternatives, etc.). The canonical bytes are also what we export.
    return (json.dumps(value, sort_keys=True, ensure_ascii=False, indent=2, allow_nan=False)
            + "\n").encode("utf-8")


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ExportError("Duplicate JSON mapping key in the curated reference")
        result[key] = value
    return result


def load_reference():
    try:
        return json.loads(
            (ROOT / SPEC_PATH).read_text(encoding="utf-8"),
            object_pairs_hook=unique_object,
        )
    except (OSError, UnicodeError, ValueError) as error:
        raise ExportError("Could not read valid curated reference JSON") from error


def version_of(spec):
    if not isinstance(spec, dict) or not isinstance(spec.get("info"), dict):
        raise ExportError("Missing curated reference info")
    version = spec["info"].get("version")
    # Bound numeric components as well as rejecting traversal, newlines, and
    # suffixes: the current reference uses numeric release versions.
    component = r"(?:0|[1-9][0-9]{0,9})"
    if not isinstance(version, str) or not re.fullmatch(rf"{component}\.{component}\.{component}", version):
        raise ExportError("Expected a numeric reference version (x.y.z)")
    return version


def reject_unreviewed_nested_fields(value):
    """The present self-contained reference has no external or linked operations."""
    if isinstance(value, dict):
        if set(value) & {"$ref", "operationRef", "links", "callbacks", "webhooks", "servers"}:
            raise ExportError("Curated reference must not contain linked operations, callbacks, or servers")
        for child in value.values():
            reject_unreviewed_nested_fields(child)
    elif isinstance(value, list):
        for child in value:
            reject_unreviewed_nested_fields(child)


def validate_scope(spec):
    version = version_of(spec)
    if spec.get("openapi") != "3.0.3":
        raise ExportError("Only the reviewed OpenAPI 3.0.3 schema version is supported")
    if set(spec) != {"openapi", "info", "paths", "components"}:
        raise ExportError("Curated reference top-level fields have changed")
    components = spec["components"]
    if not isinstance(components, dict) or set(components) != {"securitySchemes"}:
        raise ExportError("Curated reference components have changed")
    schemes = components["securitySchemes"]
    if not isinstance(schemes, dict) or set(schemes) != {"scimBearer"}:
        raise ExportError("Curated reference security schemes have changed")
    scheme = schemes["scimBearer"]
    if (not isinstance(scheme, dict) or set(scheme) - {"type", "scheme", "description"}
            or scheme.get("type") != "http" or scheme.get("scheme") != "bearer"
            or not isinstance(scheme.get("description", ""), str)):
        raise ExportError("Curated SCIM bearer definition has changed")
    reject_unreviewed_nested_fields(spec)
    paths = spec.get("paths")
    if not isinstance(paths, dict) or set(paths) != set(EXPECTED_AUTH):
        raise ExportError("Curated reference must contain exactly the eight reviewed paths")
    for path, bearer in EXPECTED_AUTH.items():
        item = paths[path]
        if not isinstance(item, dict) or set(item) != {"get"} or not isinstance(item["get"], dict):
            raise ExportError("Curated reference permits only the eight reviewed GET operations")
        if item["get"].get("security") != ([{"scimBearer": []}] if bearer else []):
            raise ExportError("Curated reference authorization declarations have changed")
        # OAuth/SCIM only use the reviewed metadata fields. Reject callbacks,
        # request bodies, and any other new operation shape until reviewed.
        allowed = {"summary", "description", "tags", "security", "responses", "parameters"}
        if set(item["get"]) - allowed:
            raise ExportError("Curated GET operation contains unreviewed fields")
    return version


def run_generator(command, canonical, label):
    # No inherited credentials, options, or user-defined Python/Node paths.
    env = {"PATH": os.defpath, "PYTHONHASHSEED": "0", "PYTHONDONTWRITEBYTECODE": "1"}
    try:
        return subprocess.run(
            command, input=canonical, capture_output=True, check=True,
            timeout=30, env=env,
        ).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise ExportError(f"{label} generator failed; check local dependencies") from error


def verify_generated(collection, sdk):
    """Fail closed if the existing generators no longer emit the reviewed scope."""
    try:
        postman = json.loads(collection)
        if postman["variable"] != [{"key": "baseUrl", "value": ""}, {"key": "scimToken", "value": ""}]:
            raise ExportError("Postman generator changed blank variables")
        requests = [item["request"] for folder in postman["item"] for item in folder["item"]]
        inventory = [
            (request["method"], request["url"]["raw"], request["auth"])
            for request in requests
        ]
        expected = [
            ("GET", "{{baseUrl}}" + path,
             {"type": "bearer", "bearer": [{"key": "token", "value": "{{scimToken}}", "type": "string"}]}
             if bearer else {"type": "noauth"})
            for path, bearer in EXPECTED_AUTH.items()
        ]
        if len(inventory) != len(expected) or any(row not in inventory for row in expected):
            raise ExportError("Postman generator changed reviewed requests or placeholder authorization")
        tree = ast.parse(sdk)
        compile(tree, "<generated public reference Python source>", "exec")
        operations = next(
            ast.literal_eval(node.value) for node in tree.body
            if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == "OPERATIONS" for target in node.targets)
        )
        actual = [(method, path) for method, path, _ in operations]
        if sorted(actual) != sorted(("GET", path) for path in EXPECTED_AUTH):
            raise ExportError("Python generator changed reviewed operations")
    except (KeyError, TypeError, ValueError, SyntaxError, StopIteration) as error:
        raise ExportError("Unexpected generated artifact structure") from error


def build_bundle(spec):
    version = validate_scope(spec)
    try:
        canonical = json_bytes(spec)
    except (ValueError, UnicodeError) as error:
        raise ExportError("Invalid data in the curated reference") from error
    node = shutil.which("node")
    if node is None:
        raise ExportError("Node 22.18+ with built-in TypeScript stripping is required")
    collection = run_generator(
        [node, "--input-type=module", "-e", NODE_BUILD, POSTMAN_GENERATOR.as_uri()],
        canonical, "Postman",
    )
    sdk = run_generator(
        [sys.executable, "-B", "-c", PYTHON_BUILD, str(SDK_GENERATOR)],
        canonical, "Python",
    )
    verify_generated(collection, sdk)
    artifacts = {
        f"ifora-openapi-{version}.json": canonical,
        f"ifora-postman-{version}.json": collection,
        f"ifora-python-source-{version}.py": sdk,
    }
    manifest = {
        "reference_version": version,
        "source": SPEC_PATH,
        "artifacts": {
            name: {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
            for name, data in artifacts.items()
        },
    }
    artifacts[f"ifora-manifest-{version}.json"] = json_bytes(manifest)
    return artifacts


def write_bundle(destination, artifacts):
    # Claim a fresh directory atomically. Never overwrite files or an existing
    # directory, including an empty one. Build/verification happened first.
    try:
        destination.mkdir(mode=0o700)
    except OSError as error:
        raise ExportError("Could not create fresh destination; parent must exist") from error
    created = []
    try:
        for name, data in artifacts.items():
            path = destination / name
            with path.open("xb") as file:
                created.append(path)
                file.write(data)
    except OSError as error:
        # Only remove our exclusively created files; don't erase unrelated
        # files that may have appeared in the claimed directory.
        for path in reversed(created):
            try:
                path.unlink()
            except OSError:
                pass
        try:
            destination.rmdir()
        except OSError:
            pass
        raise ExportError("Artifact write failed; inspect the destination before retrying") from error


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True,
                        help="Path of a NEW local directory (existing parent required)")
    args = parser.parse_args(argv)
    try:
        if args.output.exists() or args.output.is_symlink():
            raise ExportError("Output destination already exists; choose a fresh directory")
        if not args.output.parent.is_dir():
            raise ExportError("Output destination parent must already exist")
        artifacts = build_bundle(load_reference())
        write_bundle(args.output, artifacts)
    except ExportError as error:
        print(f"Export failed: {error}", file=sys.stderr)
        return 1
    print(f"Wrote {len(artifacts)} local public-reference artifacts to {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
