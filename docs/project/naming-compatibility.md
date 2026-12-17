# Ifora naming and upgrade compatibility

Use **Ifora** for current product copy and `ifora` for new project identifiers. Do not globally replace the previous name, IdentityForge, in existing protocol values, data formats, or deployment settings. Some strings below are still valid identifiers, not branding copy.

## Existing contracts to preserve during a copy cleanup

| Area | Existing use | Before a future rename |
| --- | --- | --- |
| Session and bootstrap defaults | `.env.example` and `backend/app/config.py` include an existing session-cookie name and bootstrap email fallback. | Rehearse an upgrade from existing settings across login, logout, CSRF, and bootstrap. Changing the cookie name can sign users out. |
| Federation and provisioning | OIDC ACR URNs in `backend/app/auth/authn.py` and `backend/app/oidc/token_routes.py`; SCIM profile schema in `backend/app/scim/mapping.py` and `backend/app/scim/discovery.py`; generated SAML certificate name in `backend/app/saml/keys.py`. | Verify discovery metadata, issued claims, and registered client/provider behavior. Do not rewrite existing certificates or SCIM schema identifiers. |
| API and OAuth credentials | Existing token and secret prefixes are emitted by API token, OIDC and SCIM modules. The Developer UI, SDK and fixtures reflect the currently accepted values. | Check old and new credentials through issue, authenticate, inspect, rotate and revoke. Keep current values valid until a documented migration and retirement plan is approved. |
| Portable exports | Recipe and group-rule format IDs in `backend/app/recipes/portable.py` and `backend/app/groups/rule_routes.py`. | Verify that previously exported files remain importable and choose an explicit format/version policy before emitting different IDs. |
| Webhooks, mail and browser preferences | Incoming recipe webhook aliases, the outgoing recipe job mail header, the sidebar preference fallback, and the saved audit-filter key. | Verify both webhook spellings and existing saved preferences. Inventory integrations and mail rules before removing aliases. |
| SWA encrypted data | `backend/app/swa/vault.py` uses a legacy derivation label as cryptographic input, not display text. | Existing ciphertext must remain readable. A rotation would need its own design and a tested rollback. |
| Observability | `backend/app/metrics.py` exposes legacy-named series. The exact error-counter name in README is operational documentation. | Add and verify replacement metrics alongside existing series before changing dashboard or alert queries. |

The IFORA-58 baseline is Git commit `a19d622f788d1caf855b7f48ad9abc867a1589ce`. A case-insensitive scan of tracked text found 79 occurrences on 71 lines before this cleanup, plus a matching IDE module filename. The scan found no matches in tracked database migrations, Docker configuration/build files, or package manifests. That statement describes the repository, not names or configuration on a live host.

## Review and rollout

- For copy-only changes, check the diff and grep results. Preserve operator commands, configuration values, and protocol/format fixtures.
- Treat a removal of any existing identifier above as a separate compatibility change. Inventory its consumers, exercise upgrade and rollback on disposable data, then validate the same candidate on Demo before Dev. Do not use a global zero-match scan as the release gate for compatibility identifiers.
