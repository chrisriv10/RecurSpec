import { access, readFile, realpath } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LineCounter, isMap, isPair, isScalar, isSeq, parseDocument } from "yaml";
import { checkDuplicateCaseNames, validateConfigObject, type ParsedConfig } from "./schema.js";
import type { CaseSourceLocation } from "../types/result.js";

export const CONFIG_FILENAMES = [
  "recurspec.yml",
  "recurspec.yaml",
  "recurspec.config.ts",
  "recurspec.config.mjs",
  "recurspec.config.js"
];

const MODULE_EXTENSIONS = new Set([".ts", ".mjs", ".js"]);

export interface LoadedConfig {
  config: ParsedConfig;
  configPath: string;
  configDir: string;
  caseLocations?: Record<string, CaseSourceLocation>;
}

export function toPosixRelativePath(filePath: string, baseDir: string): string {
  const normalizedFile = filePath.replace(/\\/g, "/");
  if (!path.isAbsolute(filePath) && !/^[A-Za-z]:\//.test(normalizedFile)) {
    return normalizedFile;
  }
  const rel = path.relative(baseDir, filePath);
  return rel.split(path.sep).join("/").replace(/\\/g, "/");
}

function extractCaseLocations(doc: ReturnType<typeof parseDocument>, lineCounter: LineCounter, resolvedPath: string): Record<string, CaseSourceLocation> {
  const locations: Record<string, CaseSourceLocation> = {};
  if (!isMap(doc.contents)) return locations;
  const casesNode = doc.get("cases", true);
  if (!isSeq(casesNode)) return locations;
  for (const item of casesNode.items) {
    if (!isMap(item)) continue;
    const namePair = item.items.find(
      (entry) => isPair(entry) && isScalar(entry.key) && entry.key.value === "name"
    );
    if (!namePair || !isPair(namePair) || !isScalar(namePair.value) || typeof namePair.value.value !== "string") {
      continue;
    }
    const keyRange = isScalar(namePair.key) ? namePair.key.range : undefined;
    const offset = keyRange?.[0] ?? item.range?.[0] ?? 0;
    const line = lineCounter.linePos(offset).line;
    locations[namePair.value.value] = { file: resolvedPath, line };
  }
  return locations;
}

export interface ConfigError extends Error {
  hint?: string;
  file?: string;
}

export function configNotFoundError(searchDir: string): ConfigError {
  const err = new Error(
    "RecurSpec could not find a configuration file.\n\nLooked for:\n  " +
      CONFIG_FILENAMES.join("\n  ") +
      "\n\nSearched in:\n  " +
      searchDir +
      "\n\nCreate one with:\n\n  Run `recurspec init` to scaffold a starter config."
  ) as ConfigError;
  err.name = "ConfigNotFoundError";
  return err;
}

export function toConfigError(message: string, hint?: string, file?: string): ConfigError {
  const err = new Error(message) as ConfigError;
  err.name = "ConfigError";
  if (hint) err.hint = hint;
  if (file) err.file = file;
  return err;
}

export function isModuleConfigFile(filePath: string): boolean {
  return MODULE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function formatModuleLoadError(filePath: string, err: unknown): ConfigError {
  const ext = path.extname(filePath).toLowerCase();
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const message = err instanceof Error ? err.message : String(err);

  if (ext === ".ts" && code === "ERR_UNKNOWN_FILE_EXTENSION") {
    return toConfigError(
      "RecurSpec could not load TypeScript config " +
        filePath +
        " because this Node.js version (" +
        process.version +
        ") does not support native .ts imports.\n\n" +
        message,
      "Upgrade to Node.js >=22.18, run with --experimental-strip-types, or use recurspec.config.mjs / recurspec.yml.",
      filePath
    );
  }
  if (ext === ".ts" && code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") {
    return toConfigError(
      "RecurSpec could not load TypeScript config " +
        filePath +
        " because it uses non-erasable TypeScript syntax.\n\n" +
        message,
      "Keep recurspec.config.ts to erasable TypeScript syntax (avoid enums, namespaces, and parameter properties), or use recurspec.config.mjs / recurspec.yml.",
      filePath
    );
  }
  return toConfigError(
    "RecurSpec could not load " + filePath + ".\n\n" + message,
    "Ensure the module is valid ESM/CJS and exports the config object as default (or named `config`), then run recurspec validate.",
    filePath
  );
}

function validateLoadedData(
  filePath: string,
  data: unknown,
  caseLocations?: Record<string, CaseSourceLocation>
): LoadedConfig {
  const result = validateConfigObject(data);
  if (!result.ok) {
    const lines = result.issues.map((i) => "  " + i.path + "\n    " + i.message);
    throw toConfigError(
      "Invalid RecurSpec configuration in " + filePath + ":\n\n" + lines.join("\n"),
      "Run recurspec validate for details.",
      filePath
    );
  }
  const dupes = checkDuplicateCaseNames(result.config);
  if (dupes.length > 0) {
    throw toConfigError(
      "Invalid RecurSpec configuration in " + filePath + ":\n\n  Duplicate case name(s): " + dupes.join(", "),
      "Case names must be unique. Rename the duplicated cases.",
      filePath
    );
  }
  const resolved = path.resolve(filePath);
  return {
    config: result.config,
    configPath: resolved,
    configDir: path.dirname(resolved),
    ...(caseLocations && Object.keys(caseLocations).length > 0 ? { caseLocations } : {})
  };
}

async function loadModuleConfig(filePath: string): Promise<LoadedConfig> {
  const resolved = path.resolve(filePath);
  try {
    await access(resolved, constants.R_OK);
  } catch {
    throw toConfigError(
      "RecurSpec could not read " + filePath + ".",
      "Check that the file exists and is readable.",
      filePath
    );
  }

  let mod: unknown;
  try {
    const canonical = await realpath(resolved);
    const url = pathToFileURL(canonical).href;
    mod = await import(/* @vite-ignore */ url);
  } catch (err) {
    throw formatModuleLoadError(filePath, err);
  }

  const record = typeof mod === "object" && mod !== null ? (mod as Record<string, unknown>) : {};
  const data =
    "default" in record && record["default"] !== undefined
      ? record["default"]
      : "config" in record && record["config"] !== undefined
        ? record["config"]
        : undefined;

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw toConfigError(
      "RecurSpec config " + filePath + " must export a configuration object as default (or named `config`).",
      "Use `export default defineConfig({ version: 1, cases: [...] })`.",
      filePath
    );
  }

  return validateLoadedData(filePath, data);
}

export async function findConfigFile(startDir: string, explicit?: string): Promise<string | null> {
  if (explicit) {
    const resolved = path.isAbsolute(explicit) ? explicit : path.resolve(startDir, explicit);
    return existsSync(resolved) ? resolved : null;
  }
  for (const name of CONFIG_FILENAMES) {
    const candidate = path.join(startDir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function loadConfigFile(filePath: string): Promise<LoadedConfig> {
  if (isModuleConfigFile(filePath)) {
    return loadModuleConfig(filePath);
  }
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    throw toConfigError(
      "RecurSpec could not read " + filePath + ".",
      "Check that the file exists and is readable.",
      filePath
    );
  }
  let data: unknown;
  let caseLocations: Record<string, CaseSourceLocation> | undefined;
  try {
    const lineCounter = new LineCounter();
    const doc = parseDocument(raw, { lineCounter });
    if (doc.errors.length > 0) {
      throw new Error(doc.errors.map((e) => e.message).join("\n"));
    }
    data = doc.toJS();
    caseLocations = extractCaseLocations(doc, lineCounter, path.resolve(filePath));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw toConfigError(
      "RecurSpec could not parse " + filePath + " as YAML.\n\n" + message,
      "Validate the YAML syntax, e.g. with an online YAML parser, then run recurspec validate.",
      filePath
    );
  }
  if (typeof data !== "object" || data === null) {
    throw toConfigError(
      "RecurSpec config " + filePath + " must be a YAML mapping at the top level.",
      "Start the file with version: 1 and a cases: list. Run recurspec init for an example.",
      filePath
    );
  }
  return validateLoadedData(filePath, data, caseLocations);
}

export async function resolveConfig(cwd: string, explicit?: string): Promise<LoadedConfig> {
  const found = await findConfigFile(cwd, explicit);
  if (!found && explicit) {
    throw toConfigError(
      "RecurSpec could not find the configuration file " + explicit + ".",
      "Check the path and try again, or run recurspec init to create one.",
      explicit
    );
  }
  if (!found) throw configNotFoundError(cwd);
  return loadConfigFile(found);
}

