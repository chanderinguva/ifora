# Local public-reference export (IFORA-40)

From the repository root, using Python 3.10+ with the existing SDK generator's
`httpx` dependency already installed and Node 22.18+ with built-in TypeScript
stripping, run:

```sh
python3 -B scripts/devtools/export_public_reference.py --output ./public-reference-export
```

Choose a **new** output directory whose parent already exists. The command
rejects any existing path (including an empty directory or symlink) and never
overwrites files. It builds and validates all artifacts before creating the
destination. On a write failure it attempts to remove only its own partial
files; inspect the destination before retrying.

It reads the checked-in `frontend/public/developer-api/v1/openapi.json` only
(no URL or arbitrary spec argument), and calls the existing pure Postman and
Python generators on canonicalized input. Mapping keys are sorted recursively;
list order is preserved. It rejects changes to the exact eight reviewed GET
operations, OpenAPI 3.0.3 schema version, and existing authorization
definitions. Additional components, callbacks, webhooks, external references,
links, and deployment servers require separate review. It does not grant
API access or change the browser download.

Example output for reference version `1.0.0`:

- `ifora-openapi-1.0.0.json` — canonicalized OpenAPI reference.
- `ifora-postman-1.0.0.json` — Postman collection with blank deployment URL
  and token variables, and SCIM bearer placeholders.
- `ifora-python-source-1.0.0.py` — generated Python source for those operations
  only. It depends on the existing SDK transport; it is **not** a standalone
  installable SDK or a replacement for the checked-in full SDK.
- `ifora-manifest-1.0.0.json` — reference version, repo-relative source path,
  byte lengths and SHA-256 digests of the other three files. No timestamps
  or machine-local paths.

No dependencies are installed, no network requests or live API calls are
made, and no repository source/generated SDK files are overwritten. Nothing
is published or deployed. Keep the resulting bundle local; this is developer
tooling, not a release or publication pipeline.

Run its dedicated manual tests from the repository root with the same local
dependencies. This is intentionally outside existing backend test discovery:

```sh
python3 -B scripts/devtools/test_export_public_reference.py -v
```

Do not confuse this offline artifact build with the existing browser download
or API schema drift/breaking-change checks; those are separate workflows.
