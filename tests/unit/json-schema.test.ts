import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import fg from "fast-glob";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { configSchema } from "../../src/config/schema.js";
import { candidatesToYaml } from "../../src/discovery/discover.js";
import { initCommand } from "../../src/cli/commands/init.js";
import { repoRoot } from "../helpers/acme.js";

const execFileAsync = promisify(execFile);
const SCHEMA_URL = "https://raw.githubusercontent.com/chrisriv10/RecurSpec/main/schema/recurspec.schema.json";
const EXPECTED_MODELINE = "# yaml-language-server: $schema=" + SCHEMA_URL;

type JsonSchema = Record<string, unknown>;

const SUPPORTED_KEYWORDS = new Set([
  "$schema",
  "$id",
  "title",
  "description",
  "type",
  "const",
  "enum",
  "properties",
  "propertyNames",
  "required",
  "additionalProperties",
  "items",
  "minItems",
  "minLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "pattern",
  "anyOf"
]);

function validateAgainstSchema(schema: JsonSchema, value: unknown, jsonPath = "$"): string[] {
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(key)) {
      throw new Error("Unsupported JSON Schema keyword encountered at " + jsonPath + ": " + key);
    }
  }
  const errors: string[] = [];

  if (Array.isArray(schema["anyOf"])) {
    const branches = schema["anyOf"] as JsonSchema[];
    if (!branches.some((branch) => validateAgainstSchema(branch, value, jsonPath).length === 0)) {
      errors.push(jsonPath + ": did not match anyOf");
    }
  }
  if ("const" in schema && value !== schema["const"]) {
    errors.push(jsonPath + ": expected const " + JSON.stringify(schema["const"]));
    return errors;
  }
  if (Array.isArray(schema["enum"]) && !(schema["enum"] as unknown[]).includes(value)) {
    errors.push(jsonPath + ": expected one of " + JSON.stringify(schema["enum"]));
    return errors;
  }

  const expectedType = schema["type"];
  if (expectedType !== undefined) {
    const ok =
      (expectedType === "string" && typeof value === "string") ||
      (expectedType === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (expectedType === "integer" && typeof value === "number" && Number.isInteger(value)) ||
      (expectedType === "boolean" && typeof value === "boolean") ||
      (expectedType === "array" && Array.isArray(value)) ||
      (expectedType === "object" && typeof value === "object" && value !== null && !Array.isArray(value));
    if (!ok) {
      errors.push(jsonPath + ": expected type " + String(expectedType));
      return errors;
    }
  }

  if (typeof value === "string") {
    if (typeof schema["minLength"] === "number" && value.length < schema["minLength"]) {
      errors.push(jsonPath + ": length < minLength");
    }
    if (typeof schema["pattern"] === "string" && !new RegExp(schema["pattern"]).test(value)) {
      errors.push(jsonPath + ": did not match pattern " + schema["pattern"]);
    }
  }

  if (typeof value === "number") {
    if (typeof schema["minimum"] === "number" && value < schema["minimum"]) {
      errors.push(jsonPath + ": < minimum");
    }
    if (typeof schema["exclusiveMinimum"] === "number" && value <= schema["exclusiveMinimum"]) {
      errors.push(jsonPath + ": <= exclusiveMinimum");
    }
    if (typeof schema["maximum"] === "number" && value > schema["maximum"]) {
      errors.push(jsonPath + ": > maximum");
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) {
      errors.push(jsonPath + ": length < minItems");
    }
    if (schema["items"] && typeof schema["items"] === "object") {
      value.forEach((item, idx) => {
        errors.push(...validateAgainstSchema(schema["items"] as JsonSchema, item, jsonPath + "[" + idx + "]"));
      });
    }
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const required = Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [];
    for (const key of required) {
      if (!(key in obj)) errors.push(jsonPath + ": missing required property " + key);
    }
    const properties = (schema["properties"] ?? {}) as Record<string, JsonSchema>;
    const propertyNames = schema["propertyNames"] as JsonSchema | undefined;
    const additional = schema["additionalProperties"];
    for (const [key, entry] of Object.entries(obj)) {
      if (propertyNames) {
        errors.push(...validateAgainstSchema(propertyNames, key, jsonPath + ".<key:" + key + ">"));
      }
      if (key in properties) {
        errors.push(...validateAgainstSchema(properties[key] as JsonSchema, entry, jsonPath + "." + key));
      } else if (additional === false) {
        errors.push(jsonPath + ": unexpected additional property " + key);
      } else if (additional && typeof additional === "object") {
        errors.push(...validateAgainstSchema(additional as JsonSchema, entry, jsonPath + "." + key));
      }
    }
  }

  return errors;
}

async function loadCommittedSchema(): Promise<{ raw: string; parsed: JsonSchema }> {
  const schemaPath = path.join(repoRoot, "schema", "recurspec.schema.json");
  const raw = (await readFile(schemaPath, "utf8")).replace(/\r\n/g, "\n");
  return { raw, parsed: JSON.parse(raw) as JsonSchema };
}

describe("JSON Schema generation and validation", () => {
  it("matches schema/recurspec.schema.json freshly generated from configSchema", async () => {
    const { raw, parsed } = await loadCommittedSchema();
    const { $schema, ...rest } = z.toJSONSchema(configSchema, { target: "draft-07", io: "input" });
    const expected = JSON.stringify(
      {
        $schema: $schema ?? "http://json-schema.org/draft-07/schema#",
        $id: SCHEMA_URL,
        title: "RecurSpec Configuration",
        description: "Configuration schema for RecurSpec recovery contract tests (recurspec.yml).",
        ...rest
      },
      null,
      2
    ) + "\n";

    expect(parsed["$schema"]).toBe("http://json-schema.org/draft-07/schema#");
    expect(parsed["$id"]).toBe(SCHEMA_URL);
    expect(raw).toBe(expected);

    const check = await execFileAsync(process.execPath, [path.join(repoRoot, "scripts", "generate-schema.mjs"), "--check"], {
      cwd: repoRoot
    });
    expect(check.stdout).toContain("up to date");
  });

  it("validates ci/recurspec.ci.yml, root recurspec.yml, and all examples/**/*.yml", async () => {
    const { parsed: schema } = await loadCommittedSchema();
    const files = await fg(["ci/recurspec.ci.yml", "recurspec.yml", "examples/**/*.yml"], { cwd: repoRoot });
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const rel of files) {
      const content = await readFile(path.join(repoRoot, rel), "utf8");
      const data = parseYaml(content);
      const errors = validateAgainstSchema(schema, data);
      expect(errors, rel + " failed JSON Schema validation").toEqual([]);
    }
  });

  it("rejects invalid configs against the generated JSON Schema", async () => {
    const { parsed: schema } = await loadCommittedSchema();
    const invalidConfigs: Array<[string, unknown]> = [
      ["missing version", { cases: [{ name: "a", run: { command: "node" } }] }],
      ["wrong version", { version: 2, cases: [{ name: "a", run: { command: "node" } }] }],
      ["empty cases", { version: 1, cases: [] }],
      ["bad maxHops", { version: 1, cases: [{ name: "a", run: { command: "node" }, recovery: { maxHops: 20 } }] }],
      ["unknown backend runtime", { version: 1, backend: { runtime: "lxc" }, cases: [{ name: "a", run: { command: "node" } }] }],
      ["unknown backend key", { version: 1, backend: { runtime: "docker", extra: true }, cases: [{ name: "a", run: { command: "node" } }] }],
      ["bad backend memory", { version: 1, backend: { limits: { memory: "huge" } }, cases: [{ name: "a", run: { command: "node" } }] }],
      ["zero backend cpus", { version: 1, backend: { limits: { cpus: 0 } }, cases: [{ name: "a", run: { command: "node" } }] }],
      ["unknown verify.commands key", { version: 1, cases: [{ name: "a", run: { command: "node" }, verify: { commands: [{ command: "node", exitCode: 0 }] } }] }],
      ["unknown verify.commands stdout key", { version: 1, cases: [{ name: "a", run: { command: "node" }, verify: { commands: [{ command: "node", stdout: { contain: "ok" } }] } }] }],
      ["invalid duration", { version: 1, defaults: { timeout: "forever" }, cases: [{ name: "a", run: { command: "node" } }] }]
    ];

    for (const [label, cfg] of invalidConfigs) {
      const errors = validateAgainstSchema(schema, cfg);
      expect(errors.length, label + " should have failed JSON Schema validation").toBeGreaterThan(0);
    }
  });

  it("emits yaml-language-server modeline in init and discover --write output", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "rs-schema-init-"));
    try {
      const code = await initCommand(dir, false);
      expect(code).toBe(0);
      const starter = await readFile(path.join(dir, "recurspec.yml"), "utf8");
      expect(starter.startsWith(EXPECTED_MODELINE + "\n")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    const discovered = candidatesToYaml(
      [{ mutation: "empty-workspace", exitCode: 2, stderr: "err", advice: [{ command: "node", args: ["fix.mjs"], raw: "node fix.mjs" }] }],
      "node",
      ["app.mjs"]
    );
    expect(discovered.startsWith(EXPECTED_MODELINE + "\n")).toBe(true);
  });
});
