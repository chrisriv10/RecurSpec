# SchemaStore Submission Note

Ready-to-use notes for submitting RecurSpec's JSON Schema to
[`SchemaStore/schemastore`](https://github.com/SchemaStore/schemastore) after `v0.4.0`
is published on GitHub and npm.

## Catalog entry (`src/api/json/catalog.json`)

```json
{
  "name": "RecurSpec",
  "description": "Configuration file for RecurSpec CLI recovery contract tests",
  "fileMatch": [
    "recurspec.yml",
    "recurspec.yaml",
    "recurspec.discovered.yml",
    "*.recurspec.yml",
    "*.recurspec.yaml"
  ],
  "url": "https://raw.githubusercontent.com/chrisriv10/RecurSpec/main/schema/recurspec.schema.json"
}
```

## Pre-submission checklist

1. Confirm `schema/recurspec.schema.json` on `main` is freshly generated via
   `pnpm build && pnpm build:schema` and passes `node ./scripts/generate-schema.mjs --check`.
2. Confirm the URL `https://raw.githubusercontent.com/chrisriv10/RecurSpec/main/schema/recurspec.schema.json`
   is publicly accessible and returns valid Draft-07 JSON Schema (`$schema: http://json-schema.org/draft-07/schema#`).
3. Add positive test fixtures under `src/test/recurspec/` (for example, copies of
   `ci/recurspec.ci.yml` and a minimal goal/container config) and negative tests in the
   SchemaStore PR.
4. Run SchemaStore's schema validation suite locally before opening the PR.
