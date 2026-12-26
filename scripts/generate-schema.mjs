#!/usr/bin/env node
// Generates schema/recurspec.schema.json directly from Zod's configSchema
// using Zod v4's built-in z.toJSONSchema() (zero extra runtime dependencies).
// Usage:
//   node ./scripts/generate-schema.mjs          # write schema/recurspec.schema.json
//   node ./scripts/generate-schema.mjs --check  # fail if committed schema is stale
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

export const SCHEMA_ID = "https://raw.githubusercontent.com/chrisriv10/RecurSpec/main/schema/recurspec.schema.json";

export function buildJsonSchema(configSchema) {
  const generated = z.toJSONSchema(configSchema, { target: "draft-07", io: "input" });
  const { $schema, ...rest } = generated;
  return {
    $schema: $schema ?? "http://json-schema.org/draft-07/schema#",
    $id: SCHEMA_ID,
    title: "RecurSpec Configuration",
    description: "Configuration schema for RecurSpec recovery contract tests (recurspec.yml).",
    ...rest
  };
}

export function serializeJsonSchema(schema) {
  return JSON.stringify(schema, null, 2) + "\n";
}

async function main() {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const schemaModulePath = path.join(root, "dist", "config", "schema.js");
  if (!existsSync(schemaModulePath)) {
    console.error("dist/config/schema.js not found. Run `pnpm build` first.");
    process.exit(2);
  }
  const { configSchema } = await import(pathToFileURL(schemaModulePath).href);
  const content = serializeJsonSchema(buildJsonSchema(configSchema));
  const outPath = path.join(root, "schema", "recurspec.schema.json");
  const checkOnly = process.argv.includes("--check");

  if (checkOnly) {
    if (!existsSync(outPath)) {
      console.error("schema/recurspec.schema.json is missing. Run `pnpm build:schema`.");
      process.exit(1);
    }
    const existing = (await readFile(outPath, "utf8")).replace(/\r\n/g, "\n");
    if (existing !== content) {
      console.error("schema/recurspec.schema.json is out of date. Run `pnpm build && pnpm build:schema`.");
      process.exit(1);
    }
    console.log("schema/recurspec.schema.json is up to date.");
    return;
  }

  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, content, "utf8");
  console.log("Wrote " + path.relative(root, outPath));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
