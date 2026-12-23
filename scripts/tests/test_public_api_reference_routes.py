"""Source-only check for the deliberately curated public API reference.

This compares literal GET route declarations and their registration in the
application, including the mounted SCIM app. It never imports or runs the API.
It is not a full OpenAPI schema, response, or route-inventory drift check.
"""
import ast
import json
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SPEC = "frontend/public/developer-api/v1/openapi.json"
API = "backend/app/api.py"
SCIM_APP = "backend/app/scim/app.py"
ROUTERS = (
    ("backend/app/oidc/routes.py", "public_router", "oidc_public_router"),
    ("backend/app/oidc/token_routes.py", "router", "oidc_token_router"),
    ("backend/app/saml/routes.py", "public_router", "saml_public"),
)
REVIEWED_GETS = {
    "/.well-known/openid-configuration", "/oauth/jwks", "/saml/metadata",
    *("/scim/v2/" + name for name in ("ServiceProviderConfig", "ResourceTypes", "Schemas", "Users", "Groups")),
}


def read_source(path):
    return (ROOT / path).read_text(encoding="utf-8")


def method_calls(tree, receiver, method):
    return [
        node for node in ast.walk(tree) if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == method
        and isinstance(node.func.value, ast.Name) and node.func.value.id == receiver
    ]


def kw_string(call, name, default=""):
    value = next((kw.value for kw in call.keywords if kw.arg == name), ast.Constant(default))
    return ast.literal_eval(value)


def included_prefix(tree, alias):
    matches = [
        call for call in method_calls(tree, "app", "include_router")
        if call.args and isinstance(call.args[0], ast.Name) and call.args[0].id == alias
    ]
    if len(matches) != 1:
        raise AssertionError(f"Expected one registration for app.include_router({alias}), found {len(matches)}")
    return kw_string(matches[0], "prefix")


def check_import(tree, path, name, alias):
    module = path.removesuffix(".py").replace("/", ".")
    if not any(
        isinstance(node, ast.ImportFrom) and node.module == module
        and any(item.name == name and (item.asname or item.name) == alias for item in node.names)
        for node in ast.walk(tree)
    ):
        raise AssertionError(f"Missing import: {module}.{name} as {alias}")


def declared_gets(tree, router, prefix):
    constructors = [
        node.value for node in tree.body if isinstance(node, ast.Assign)
        and any(isinstance(t, ast.Name) and t.id == router for t in node.targets)
        and isinstance(node.value, ast.Call) and isinstance(node.value.func, ast.Name)
        and node.value.func.id == "APIRouter"
    ]
    if len(constructors) != 1:
        raise AssertionError(f"Expected one literal APIRouter declaration for {router}")
    router_prefix = kw_string(constructors[0], "prefix")
    return {
        prefix + router_prefix + ast.literal_eval(call.args[0])
        for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        for call in node.decorator_list if isinstance(call, ast.Call)
        and isinstance(call.func, ast.Attribute) and call.func.attr == "get"
        and isinstance(call.func.value, ast.Name) and call.func.value.id == router
        and call.args
    }


def registered_gets(read):
    api = ast.parse(read(API))
    routes = set()
    for path, router, alias in ROUTERS:
        check_import(api, path, router, alias)
        routes |= declared_gets(ast.parse(read(path)), router, included_prefix(api, alias))
    check_import(api, SCIM_APP, "create_scim_app", "create_scim_app")
    mounts = [
        call for call in method_calls(api, "app", "mount")
        if len(call.args) == 2 and isinstance(call.args[1], ast.Call)
        and isinstance(call.args[1].func, ast.Name) and call.args[1].func.id == "create_scim_app"
    ]
    if len(mounts) != 1:
        raise AssertionError("Expected one main app mount for create_scim_app()")
    mount = ast.literal_eval(mounts[0].args[0])
    scim_app = ast.parse(read(SCIM_APP))
    path = "backend/app/scim/routes.py"
    check_import(scim_app, path, "router", "router")
    routes |= declared_gets(ast.parse(read(path)), "router", mount + included_prefix(scim_app, "router"))
    return routes


class PublicApiReferenceTests(unittest.TestCase):
    def test_curated_reference_matches_registered_get_declarations(self):
        paths = json.loads(read_source(SPEC))["paths"]
        declared = registered_gets(read_source)
        self.assertEqual(set(paths), REVIEWED_GETS)
        for path, item in paths.items():
            self.assertEqual(set(item), {"get"}, f"Unexpected operation(s) on {path}")
        missing = set(paths) - declared
        self.assertFalse(missing, "Published GET routes missing from registered declarations: " + ", ".join(sorted(missing)))


if __name__ == "__main__":
    unittest.main()
