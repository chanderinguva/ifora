# IFORA-70: Object authorization review baseline

Reviewed source revision: `6321ad4f941840d4ba134ea9fc264d9d2512be7d`. The 71 declarations below are a review inventory, not security sign-off. The final column is the declared entry gate, not evidence of object-level authorization.

For admin routes, verify the assigned role, tenant boundary and parent/child association wherever applicable. Preserve intentional tenant-wide permissions; creator ownership is not a blanket requirement. For end-user routes, verify caller ownership, assignment or delegated approval as appropriate. In the behavioral pass, record the exact passing test per route and confirm refused mutations leave no changes. Run with synthetic data on disposable services. Do not mark IFORA-70 done based on this inventory alone.

## groups

[Route source](../../backend/app/groups/routes.py) · [Existing test suite](../../backend/tests/test_groups.py)

| Method | Route template | Handler | Declared entry gate |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/groups/standards` | `group_standards` | Admin RBAC |
| GET | `/api/v1/admin/groups/analytics` | `group_analytics` | Admin RBAC |
| GET | `/api/v1/admin/groups` | `list_groups` | Admin RBAC |
| POST | `/api/v1/admin/groups` | `create_group` | Admin RBAC |
| GET | `/api/v1/admin/groups/{group_id}` | `get_group` | Admin RBAC |
| PATCH | `/api/v1/admin/groups/{group_id}` | `update_group` | Admin RBAC |
| DELETE | `/api/v1/admin/groups/{group_id}` | `delete_group` | Admin RBAC |
| POST | `/api/v1/admin/groups/{group_id}/members` | `add_member` | Admin RBAC |
| DELETE | `/api/v1/admin/groups/{group_id}/members/{user_id}` | `remove_member` | Admin RBAC |

## applications

[Route source](../../backend/app/applications/routes.py) · [Existing test suite](../../backend/tests/test_applications.py)

| Method | Route template | Handler | Declared entry gate |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/applications` | `list_applications` | Admin RBAC |
| POST | `/api/v1/admin/applications` | `create_application` | Admin RBAC |
| GET | `/api/v1/admin/applications/templates` | `templates` | Admin RBAC |
| POST | `/api/v1/admin/applications/from-template` | `from_template` | Admin RBAC |
| GET | `/api/v1/admin/applications/{app_id}` | `get_application` | Admin RBAC |
| PUT | `/api/v1/admin/applications/{app_id}` | `update_application` | Admin RBAC |
| DELETE | `/api/v1/admin/applications/{app_id}` | `delete_application` | Admin RBAC |
| POST | `/api/v1/admin/applications/{app_id}/oidc-client` | `attach_oidc_client` | Admin RBAC |
| DELETE | `/api/v1/admin/applications/{app_id}/oidc-client` | `detach_oidc_client` | Admin RBAC |
| PUT | `/api/v1/admin/applications/{app_id}/icon` | `set_icon` | Admin RBAC |
| DELETE | `/api/v1/admin/applications/{app_id}/icon` | `remove_icon` | Admin RBAC |
| GET | `/api/v1/admin/applications/{app_id}/icon` | `get_icon` | Admin RBAC |
| GET | `/api/v1/admin/applications/{app_id}/assignments` | `list_assignments` | Admin RBAC |
| POST | `/api/v1/admin/applications/{app_id}/assignments` | `add_assignment` | Admin RBAC |
| DELETE | `/api/v1/admin/applications/{app_id}/assignments/{assignment_id}` | `remove_assignment` | Admin RBAC |
| GET | `/api/v1/me/apps` | `my_apps` | Authenticated caller scope |
| POST | `/api/v1/me/apps/{app_id}/launch` | `launch` | Authenticated caller scope |
| GET | `/api/v1/me/apps/{app_id}/icon` | `my_app_icon` | Authenticated caller scope |

## swa

[Route source](../../backend/app/swa/routes.py) · [Existing test suite](../../backend/tests/test_swa.py)

| Method | Route template | Handler | Declared entry gate |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/applications/{app_id}/swa` | `get_config` | Admin RBAC |
| PUT | `/api/v1/admin/applications/{app_id}/swa` | `put_config` | Admin RBAC |
| DELETE | `/api/v1/admin/applications/{app_id}/swa` | `delete_config` | Admin RBAC |
| GET | `/api/v1/admin/applications/{app_id}/swa/credentials` | `list_credentials` | Admin RBAC |
| DELETE | `/api/v1/admin/applications/{app_id}/swa/credentials/{user_id}` | `reset_credential` | Admin RBAC |
| GET | `/api/v1/swa/apps/{app_id}` | `status` | Authenticated session |
| PUT | `/api/v1/swa/apps/{app_id}/credential` | `set_credential` | Authenticated session |
| DELETE | `/api/v1/swa/apps/{app_id}/credential` | `remove_credential` | Authenticated session |
| POST | `/api/v1/swa/apps/{app_id}/launch` | `launch` | Authenticated session |

## provisioning

[Route source](../../backend/app/provisioning/routes.py) · [Existing test suite](../../backend/tests/test_provisioning.py)

| Method | Route template | Handler | Declared entry gate |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/provisioning-apps/presets` | `presets` | Admin RBAC |
| GET | `/api/v1/admin/provisioning-apps/mapping` | `mapping_info` | Admin RBAC |
| GET | `/api/v1/admin/provisioning-apps` | `list_apps` | Admin RBAC |
| POST | `/api/v1/admin/provisioning-apps` | `create_app` | Admin RBAC + step-up |
| GET | `/api/v1/admin/provisioning-apps/{app_id}` | `get_app` | Admin RBAC |
| PUT | `/api/v1/admin/provisioning-apps/{app_id}` | `update_app` | Admin RBAC + step-up |
| DELETE | `/api/v1/admin/provisioning-apps/{app_id}` | `delete_app` | Admin RBAC + step-up |
| POST | `/api/v1/admin/provisioning-apps/{app_id}/test` | `test_app` | Admin RBAC |
| POST | `/api/v1/admin/provisioning-apps/{app_id}/sync` | `sync_app` | Admin RBAC |
| POST | `/api/v1/admin/provisioning-apps/{app_id}/deprovision-all` | `deprovision_all` | Admin RBAC |
| GET | `/api/v1/admin/provisioning-apps/{app_id}/preview` | `preview` | Admin RBAC |
| GET | `/api/v1/admin/provisioning-apps/{app_id}/assignments` | `list_assignments` | Admin RBAC |
| POST | `/api/v1/admin/provisioning-apps/{app_id}/assignments` | `add_assignment` | Admin RBAC |
| DELETE | `/api/v1/admin/provisioning-apps/{app_id}/assignments/{assignment_id}` | `remove_assignment` | Admin RBAC |
| GET | `/api/v1/admin/provisioning-apps/{app_id}/links` | `list_links` | Admin RBAC |
| GET | `/api/v1/admin/provisioning-apps/{app_id}/tasks` | `list_tasks` | Admin RBAC |
| POST | `/api/v1/admin/provisioning-apps/{app_id}/tasks/{task_id}/retry` | `retry_task` | Admin RBAC |

## access_requests

[Route source](../../backend/app/access_requests/routes.py) · [Existing test suite](../../backend/tests/test_access_requests.py)

| Method | Route template | Handler | Declared entry gate |
| --- | --- | --- | --- |
| GET | `/api/v1/me/access/catalog` | `catalog` | Authenticated caller scope |
| GET | `/api/v1/me/access/catalog/{app_id}/icon` | `catalog_icon` | Authenticated caller scope |
| POST | `/api/v1/me/access/requests` | `create_request` | Authenticated caller scope |
| GET | `/api/v1/me/access/requests` | `my_requests` | Authenticated caller scope |
| POST | `/api/v1/me/access/requests/{request_id}/cancel` | `cancel_request` | Authenticated caller scope |
| GET | `/api/v1/admin/access-requests` | `list_requests` | Admin RBAC |
| POST | `/api/v1/admin/access-requests/{request_id}/approve` | `approve` | Admin RBAC |
| POST | `/api/v1/admin/access-requests/{request_id}/deny` | `deny` | Admin RBAC |
| GET | `/api/v1/me/approvals` | `inbox` | Authenticated caller scope |
| POST | `/api/v1/me/approvals/{request_id}/approve` | `approver_approve` | Authenticated caller scope |
| POST | `/api/v1/me/approvals/{request_id}/deny` | `approver_deny` | Authenticated caller scope |
| GET | `/api/v1/admin/applications/{app_id}/self-service` | `get_self_service` | Admin RBAC |
| PUT | `/api/v1/admin/applications/{app_id}/self-service` | `put_self_service` | Admin RBAC |
| GET | `/api/v1/admin/applications/{app_id}/approval-policy` | `get_policy` | Admin RBAC |
| PUT | `/api/v1/admin/applications/{app_id}/approval-policy` | `put_policy` | Admin RBAC |
| GET | `/api/v1/admin/access-requests/sod-rules` | `list_sod` | Admin RBAC |
| POST | `/api/v1/admin/access-requests/sod-rules` | `add_sod` | Admin RBAC |
| DELETE | `/api/v1/admin/access-requests/sod-rules/{rule_id}` | `delete_sod` | Admin RBAC |

## Evidence snapshot (2026-12-17)

The route declarations were reread at `15f07111c08dde4822d35a61fa51a8d4116a43d0`. The earlier role-contract run is recorded in [PR #178](https://github.com/chanderinguva/ifora/pull/178) and the personal-request follow-up in [PR #199](https://github.com/chanderinguva/ifora/pull/199). This snapshot did not rerun tests. These named cases are evidence for specific contracts, not for every method in their module.

| Area | Existing cases in the linked suite above |
| --- | --- |
| Shared admin entry gate | [Role contract](../../backend/tests/test_ifora70_role_contract.py): `test_declared_admin_route_respects_role_area` |
| Groups | `test_read_only_group_admin_can_read_but_not_change_existing_group` |
| Applications | `test_my_apps_shows_only_entitled_active_visible`, `test_icon_is_served_only_to_entitled_users` |
| SWA | `test_credentials_are_per_user`, `test_admin_can_list_and_reset_but_never_read` |
| Provisioning | `test_provisioning_follows_the_applications_area_like_okta`, `test_members_cannot_reach_the_api` |
| Access requests | `test_personal_list_shows_each_requester_their_own_request`, `test_cancel_own_only`, `test_role_scoping_app_admin_can_decide_group_admin_cannot` |

Closure still requires mapping each applicable route to its exact object-level check and test evidence, and recording an owner and closure gate for any confirmed finding. Neither a missing test reference nor a role-contract pass establishes whether an object-level protection is present. Do not change intentional tenant-wide roles as part of evidence collection.
