import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineConfig } from "../../src/index.js";
import {
  CONFIG_FILENAMES,
  configNotFoundError,
  findConfigFile,
  formatModuleLoadError,
  loadConfigFile,
  resolveConfig
} from "../../src/config/loader.js";

const MINIMAL_CASE = `{
  name: "smoke",
  run: { command: "node", args: ["-e", "process.exit(0)"] }
}`;

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "rs-cfg-ts-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("defineConfig and JS/TS config loading", () => {
  it("defineConfig returns the config unchanged", () => {
    const raw = {
      version: 1 as const,
      cases: [{ name: "c1", run: { command: "node", args: ["-v"] } }]
    };
    expect(defineConfig(raw)).toBe(raw);
  });

  it("loads recurspec.config.ts default export with erasable TypeScript syntax", async () => {
    await withTempDir(async (dir) => {
      const file = path.join(dir, "recurspec.config.ts");
      await writeFile(
        file,
        `type Config = { version: 1; cases: Array<{ name: string; run: { command: string; args?: string[] } }> };
const cfg: Config = {
  version: 1,
  cases: [${MINIMAL_CASE}]
};
export default cfg;
`,
        "utf8"
      );
      const loaded = await resolveConfig(dir);
      expect(loaded.configPath).toBe(path.resolve(file));
      expect(loaded.config.version).toBe(1);
      expect(loaded.config.cases[0]?.name).toBe("smoke");
    });
  });

  it("loads recurspec.config.mjs default and named config exports", async () => {
    await withTempDir(async (dir) => {
      const defFile = path.join(dir, "recurspec.config.mjs");
      await writeFile(defFile, `export default { version: 1, cases: [${MINIMAL_CASE}] };\n`, "utf8");
      const loadedDef = await loadConfigFile(defFile);
      expect(loadedDef.config.cases[0]?.name).toBe("smoke");

      const namedFile = path.join(dir, "named.config.mjs");
      await writeFile(
        namedFile,
        `export const config = { version: 1, cases: [{ name: "named-case", run: { command: "node" } }] };\n`,
        "utf8"
      );
      const loadedNamed = await loadConfigFile(namedFile);
      expect(loadedNamed.config.cases[0]?.name).toBe("named-case");
    });
  });

  it("loads recurspec.config.js in both ESM and CommonJS packages", async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
      const file = path.join(dir, "recurspec.config.js");
      await writeFile(file, `export default { version: 1, cases: [${MINIMAL_CASE}] };\n`, "utf8");
      const loaded = await resolveConfig(dir);
      expect(loaded.config.cases[0]?.name).toBe("smoke");
    });

    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ type: "commonjs" }), "utf8");
      const file = path.join(dir, "recurspec.config.js");
      await writeFile(file, `module.exports = { version: 1, cases: [{ name: "cjs-case", run: { command: "node" } }] };\n`, "utf8");
      const loaded = await resolveConfig(dir);
      expect(loaded.config.cases[0]?.name).toBe("cjs-case");
    });
  });

  it("preserves discovery precedence: yml > yaml > ts > mjs > js", async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, "recurspec.config.js"), `export default { version: 1, cases: [${MINIMAL_CASE}] };\n`, "utf8");
      expect(path.basename((await findConfigFile(dir)) ?? "")).toBe("recurspec.config.js");

      await writeFile(path.join(dir, "recurspec.config.mjs"), `export default { version: 1, cases: [${MINIMAL_CASE}] };\n`, "utf8");
      expect(path.basename((await findConfigFile(dir)) ?? "")).toBe("recurspec.config.mjs");

      await writeFile(path.join(dir, "recurspec.config.ts"), `export default { version: 1, cases: [${MINIMAL_CASE}] };\n`, "utf8");
      expect(path.basename((await findConfigFile(dir)) ?? "")).toBe("recurspec.config.ts");

      await writeFile(path.join(dir, "recurspec.yaml"), "version: 1\ncases:\n  - name: y\n    run:\n      command: node\n", "utf8");
      expect(path.basename((await findConfigFile(dir)) ?? "")).toBe("recurspec.yaml");

      await writeFile(path.join(dir, "recurspec.yml"), "version: 1\ncases:\n  - name: y\n    run:\n      command: node\n", "utf8");
      expect(path.basename((await findConfigFile(dir)) ?? "")).toBe("recurspec.yml");
    });
  });

  it("validates schema and duplicate names for JS/TS configs", async () => {
    await withTempDir(async (dir) => {
      const invalidFile = path.join(dir, "invalid.config.mjs");
      await writeFile(invalidFile, `export default { version: 1, cases: [{ name: "bad", run: { command: "node" }, recovery: { maxHops: 99 } }] };\n`, "utf8");
      await expect(loadConfigFile(invalidFile)).rejects.toThrow(/maxHops/);

      const dupeFile = path.join(dir, "dupe.config.mjs");
      await writeFile(
        dupeFile,
        `export default { version: 1, cases: [${MINIMAL_CASE}, ${MINIMAL_CASE}] };\n`,
        "utf8"
      );
      await expect(loadConfigFile(dupeFile)).rejects.toThrow(/Duplicate case name/i);

      const emptyExport = path.join(dir, "empty.config.mjs");
      await writeFile(emptyExport, `export const notConfig = 123;\n`, "utf8");
      await expect(loadConfigFile(emptyExport)).rejects.toThrow(/default.*config/i);
    });
  });

  it("formats helpful errors for Node <22.18 .ts imports and non-erasable TS syntax", () => {
    const unknownExt = Object.assign(new Error('Unknown file extension ".ts" for recurspec.config.ts'), {
      code: "ERR_UNKNOWN_FILE_EXTENSION"
    });
    const formatted = formatModuleLoadError("recurspec.config.ts", unknownExt);
    expect(formatted.name).toBe("ConfigError");
    expect(formatted.message).toMatch(/Node\.js.*does not support native \.ts imports/i);
    expect(formatted.hint).toMatch(/>=22\.18/);
    expect(formatted.hint).toMatch(/--experimental-strip-types/);
    expect(formatted.hint).toMatch(/recurspec\.config\.mjs/);

    const syntaxErr = Object.assign(new Error("TypeScript enum is not supported in strip-only mode"), {
      code: "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX"
    });
    const formattedSyntax = formatModuleLoadError("recurspec.config.ts", syntaxErr);
    expect(formattedSyntax.message).toMatch(/non-erasable TypeScript syntax/i);
    expect(formattedSyntax.hint).toMatch(/erasable TypeScript syntax/i);
  });

  it("lists all supported config filenames in configNotFoundError", () => {
    expect(CONFIG_FILENAMES).toEqual([
      "recurspec.yml",
      "recurspec.yaml",
      "recurspec.config.ts",
      "recurspec.config.mjs",
      "recurspec.config.js"
    ]);
    const err = configNotFoundError("/tmp/nope");
    for (const name of CONFIG_FILENAMES) {
      expect(err.message).toContain(name);
    }
  });
});
