"""Opt-in, positive SCIM HTTP smoke test for a disposable, seeded stack.

Set IFORA_SCIM_TEST_ORIGIN and load a short-lived read-only token into
IFORA_SCIM_TEST_TOKEN. Seed exactly two synthetic active users and two regular
groups. Name one group "SCIM smoke fixture" and give it only the user who sorts
first by userName (choose distinct simple ASCII usernames). Give the other group
a different name to verify filtering. Run only against that disposable stack:
python -m pytest --confcutdir=backend/tests/scim_conformance -q \
    backend/tests/scim_conformance/test_rfc7644_core.py
"""

import json
import os
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

import pytest

CORE = "urn:ietf:params:scim:schemas:core:2.0:"
LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse"
MAX_BODY = 512 * 1024
PAGES = ("/Users?startIndex=1&count=1&sortBy=userName", "/Users?startIndex=2&count=1&sortBy=userName")
GROUP_NAME = "SCIM smoke fixture"
GROUP_FILTER = "/Groups?filter=" + quote(f'displayName eq "{GROUP_NAME}"', safe="")
PATHS = {"/ServiceProviderConfig", "/ResourceTypes", "/Schemas", *PAGES, GROUP_FILTER}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def validate_origin(value: str) -> str:
    try:
        parsed = urlsplit(value)
        if (
            parsed.scheme in {"http", "https"}
            and parsed.hostname in {"127.0.0.1", "::1"}
            and parsed.port
            and not (parsed.username or parsed.password or parsed.path)
        ):
            host = "[::1]" if parsed.hostname == "::1" else "127.0.0.1"
            canonical = f"{parsed.scheme}://{host}:{parsed.port}"
            if value == canonical:
                return canonical
    except ValueError:
        pass
    pytest.fail("SCIM smoke test requires a bare literal loopback origin with an explicit port.", pytrace=False)


def get_scim_json(origin: str, path: str, token: str) -> dict:
    if path not in PATHS:
        pytest.fail("Unsupported SCIM smoke-test operation.", pytrace=False)
    request = Request(
        validate_origin(origin) + "/scim/v2" + path,
        headers={"Accept": "application/scim+json", "Authorization": f"Bearer {token}"},
        method="GET",
    )
    opener = build_opener(ProxyHandler({}), NoRedirect())
    try:
        with opener.open(request, timeout=5) as response:
            if response.status != 200 or response.headers.get_content_type() != "application/scim+json":
                pytest.fail("SCIM smoke request did not return HTTP 200 with the SCIM media type.", pytrace=False)
            payload = response.read(MAX_BODY + 1)
    except HTTPError as exc:
        exc.close()
        pytest.fail(f"SCIM smoke request returned HTTP {exc.code}; redirects are disabled.", pytrace=False)
    except (URLError, ValueError, OSError):
        pytest.fail("SCIM smoke request did not complete on loopback.", pytrace=False)
    if len(payload) > MAX_BODY:
        pytest.fail("SCIM smoke response exceeded the size limit.", pytrace=False)
    try:
        body = json.loads(payload)
    except (UnicodeError, ValueError):
        pytest.fail("SCIM smoke response was not valid JSON.", pytrace=False)
    if not isinstance(body, dict):
        pytest.fail("SCIM smoke response was not a JSON object.", pytrace=False)
    return body


@pytest.fixture(scope="module")
def scim_settings() -> tuple[str, str]:
    value = os.environ.get("IFORA_SCIM_TEST_ORIGIN")
    if value is None:
        pytest.skip("Disposable SCIM HTTP smoke test was not enabled.")
    origin = validate_origin(value)
    token = os.environ.get("IFORA_SCIM_TEST_TOKEN", "")
    if not token or not token.isascii() or any(c.isspace() for c in token):
        pytest.fail("SCIM smoke test requires a short-lived read-only test credential.", pytrace=False)
    return origin, token


def test_discovery(scim_settings):
    origin, token = scim_settings
    for path, field, expected in (
        ("/ServiceProviderConfig", "schemas", {CORE + "ServiceProviderConfig"}),
        ("/ResourceTypes", "Resources", {"User", "Group"}),
        ("/Schemas", "Resources", {CORE + "User"}),
    ):
        values = get_scim_json(origin, path, token).get(field)
        if not isinstance(values, list):
            pytest.fail("SCIM discovery response omitted its expected list.", pytrace=False)
        present = {
            v for item in values if isinstance(v := (item.get("id") if isinstance(item, dict) else item), str)
        }
        if not expected <= present:
            pytest.fail("SCIM discovery response omitted an expected schema or resource type.", pytrace=False)


def users_page_ids(origin, token):
    ids = []
    for index, path in enumerate(PAGES, 1):
        page = get_scim_json(origin, path, token)
        resources = page.get("Resources")
        if not (
            page.get("schemas") == [LIST]
            and page.get("startIndex") == index
            and page.get("itemsPerPage") == 1
            and page.get("totalResults") == 2
            and isinstance(resources, list)
            and len(resources) == 1
            and isinstance(resources[0], dict)
        ):
            pytest.fail("SCIM smoke pagination did not return the expected two seeded users.", pytrace=False)
        user_id = resources[0].get("id")
        if not isinstance(user_id, str) or not user_id:
            pytest.fail("SCIM smoke page omitted the synthetic user ID.", pytrace=False)
        ids.append(user_id)
    if ids[0] == ids[1]:
        pytest.fail("SCIM smoke pages returned the same synthetic user.", pytrace=False)
    return ids


def test_users_pagination(scim_settings):
    users_page_ids(*scim_settings)


def test_group_filter_returns_the_seeded_users_membership(scim_settings):
    origin, token = scim_settings
    first_user, _ = users_page_ids(origin, token)
    page = get_scim_json(origin, GROUP_FILTER, token)
    resources = page.get("Resources")
    if not (
        page.get("schemas") == [LIST]
        and page.get("totalResults") == page.get("startIndex") == page.get("itemsPerPage") == 1
        and isinstance(resources, list)
        and len(resources) == 1
        and isinstance(resources[0], dict)
    ):
        pytest.fail("SCIM group filter did not return exactly the expected group.", pytrace=False)
    group = resources[0]
    members = group.get("members")
    if not (
        group.get("schemas") == [CORE + "Group"]
        and group.get("displayName") == GROUP_NAME
        and isinstance(group.get("id"), str)
        and group["id"]
        and isinstance(members, list)
        and len(members) == 1
        and isinstance(members[0], dict)
        and members[0].get("value") == first_user
        and members[0].get("type") == "User"
    ):
        pytest.fail("SCIM group omitted the group schema or expected synthetic user membership.", pytrace=False)
