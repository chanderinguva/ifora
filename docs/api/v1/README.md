# Ifora public API reference v1

[OpenAPI 3.0 document](../../../frontend/public/developer-api/v1/openapi.json)

This version covers OIDC and SAML discovery, SCIM discovery, and read-only SCIM Users and Groups list operations. It is not a complete inventory. The app's Developers page uses the same file for its reference and downloads.

The `v1` label versions this reference, not the service URLs. Use the base origin supplied by your Ifora operator and append a path exactly as written in the OpenAPI document. For example, the documented SCIM Users list is `GET /scim/v2/Users?startIndex=1&count=25`. Do not add a `/v1` prefix.

OIDC discovery, JWKS and SAML metadata do not require an Ifora API credential. SCIM requests need a SCIM provisioning bearer token, including SCIM discovery. The Groups list requires a token with Groups access. Admin API tokens and browser cookies are not substitutes. Keep tokens out of shared collections and source control.

Before upgrading a client, compare the OpenAPI document from the Ifora revision you use with the document from the target revision. Keep the revision with any generated client or saved copy; the `v1` label alone does not identify an exact document. When reading JSON responses, ignore unknown fields and rely only on fields your client uses from the published contract.

Public documentation does not make the API publicly accessible. Your deployment's access rules still apply. This file does not publish administrator, session, or internal endpoints.
