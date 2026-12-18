# Ifora public API reference v1

[OpenAPI 3.0 document](../../../frontend/public/developer-api/v1/openapi.json)

This version covers OIDC and SAML discovery, SCIM discovery, and read-only SCIM Users and Groups list operations. It is not a complete inventory. The app's Developers page uses the same file for its reference and downloads.

Use the base origin supplied by your Ifora operator. OIDC discovery, JWKS and SAML metadata do not require an Ifora API credential. SCIM requests need a SCIM provisioning bearer token, including SCIM discovery. The Groups list requires a token with Groups access. Admin API tokens and browser cookies are not substitutes. Keep tokens out of shared collections and source control.

Public documentation does not make the API publicly accessible. Your deployment's access rules still apply. This file does not publish administrator, session, or internal endpoints.
