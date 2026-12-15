"""Role-area contract for the administrator routes in the IFORA-70 inventory.

These policy checks complement, rather than replace, object-level API tests.
"""
import pytest
from fastapi.routing import APIRoute

from backend.app.access_requests import routes as requests
from backend.app.admin_roles import permissions
from backend.app.applications.routes import router as applications
from backend.app.groups.routes import router as groups
from backend.app.provisioning.routes import router as provisioning
from backend.app.swa.routes import admin_router as swa

ROUTERS = (
    (groups, "groups"),
    (applications, "applications"),
    (provisioning, "applications"),
    (swa, "applications"),
    (requests.admin_router, "applications"),
    (requests.settings_router, "applications"),
)
ROUTES = [
    pytest.param(area, method, route.path, id=f"{method} {route.path}")
    for router, area in ROUTERS
    for route in router.routes
    if isinstance(route, APIRoute)
    for method in sorted(route.methods)
]


@pytest.mark.parametrize("area,method,path", ROUTES)
def test_declared_admin_route_respects_role_area(area, method, path):
    is_read = method in {"GET", "HEAD", "OPTIONS"}
    assert permissions.area_for(path) == area
    expected = {
        "org_admin": True,
        "read_only_admin": is_read,
        "app_admin": area == "applications" or is_read,
        "group_admin": area == "groups",
        "help_desk_admin": is_read,
        "report_admin": False,
    }
    for role, allowed in expected.items():
        assert permissions.allowed([role], method, path) is allowed, role
    assert not permissions.allowed([], method, path)
