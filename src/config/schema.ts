import { z } from "zod";

const durationString = z
  .string()
  .regex(/^\d+(\.\d+)?\s*(ms|s|m|h)?$/, "Expected a duration like 500ms, 10s, or 2m.")
  .describe("Duration string such as 500ms, 10s, or 2m.");

const stepSchema = z.object({
  command: z.string().min(1, "Step command must be a non-empty string."),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  stdin: z.array(z.string()).optional(),
  timeout: durationString.optional()
});

const streamAssertionSchema = z.object({
  contains: z.union([z.string(), z.array(z.string())]).optional(),
  notContains: z.union([z.string(), z.array(z.string())]).optional(),
  matches: z.union([z.string(), z.array(z.string())]).optional()
});

const strictStreamAssertionSchema = streamAssertionSchema.strict();

const verifyCommandSchema = stepSchema.extend({
  stdout: strictStreamAssertionSchema.optional(),
  stderr: strictStreamAssertionSchema.optional()
}).strict();

const failureSchema = z.object({
  exitCode: z.union([z.number().int(), z.literal("nonzero"), z.literal("zero")]).optional(),
  stdout: streamAssertionSchema.optional(),
  stderr: streamAssertionSchema.optional()
});

const structuredErrorSchema = z
  .object({
    nextField: z.string().min(1).optional().describe("Dot-path field containing the next recovery command."),
    retryableField: z.string().min(1).optional().describe("Dot-path field containing a boolean retryable flag."),
    userActionRequiredField: z
      .string()
      .min(1)
      .optional()
      .describe("Dot-path field containing a boolean userActionRequired flag."),
    expectRetryable: z.boolean().optional().describe("Assert that the error reports retryable and retrying succeeds."),
    stdoutClean: z
      .boolean()
      .optional()
      .describe("Assert stdout stays empty for stderr JSON errors, or strictly valid JSON for stdout JSON errors.")
  })
  .strict();

const agentHygieneSchema = z
  .object({
    copyPasteSafe: z.boolean().optional().describe("Check commands under deterministic COLUMNS width for wrapping/chrome."),
    closedStdinFailFast: z.boolean().optional().describe("Verify the CLI exits promptly non-zero when stdin is closed."),
    stderrOnlyErrors: z.boolean().optional().describe("Assert failing commands write error output to stderr, not stdout."),
    noColorClean: z.boolean().optional().describe("Verify NO_COLOR=1 emits zero ANSI escape sequences."),
    columns: z.number().int().min(20).max(400).optional().describe("Terminal column width used for copyPasteSafe (default: 80).")
  })
  .strict();

const recoverySchema = z.object({
  source: z.enum(["output", "structured", "explicit"]).optional(),
  format: z.enum(["json", "text"]).optional(),
  structured: structuredErrorSchema.optional().describe("Structured JSON error contract field mappings and assertions."),
  extract: z
    .object({
      mode: z.enum(["command", "all"]).optional(),
      pattern: z
        .string()
        .min(1, "recovery.extract.pattern must be a non-empty regular expression.")
        .refine((value) => {
          try {
            new RegExp(value);
            return true;
          } catch {
            return false;
          }
        }, "recovery.extract.pattern must be a valid regular expression.")
        .optional()
        .describe("Custom deterministic regex pattern used to extract a single recovery command."),
      group: z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "recovery.extract.group must be a valid named capture group identifier.")
        .optional()
        .describe("Named capture group inside recovery.extract.pattern containing the command.")
    })
    .superRefine((extract, ctx) => {
      if (extract.group !== undefined && extract.pattern === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["group"],
          message: "recovery.extract.group requires recovery.extract.pattern to be set."
        });
      }
    })
    .optional()
    .describe("Recovery command extraction options."),
  placeholders: z
    .record(z.string().min(1), z.string())
    .optional()
    .describe("Explicit literal placeholder substitutions applied before safety checks (e.g. \"<branch>\": \"main\")."),
  onUnboundPlaceholder: z
    .enum(["fail", "ignore"])
    .optional()
    .describe("Behavior when <token> or {token} placeholders remain unbound after substitution (default: fail)."),
  steps: z.array(stepSchema).optional(),
  prefer: z.array(z.enum(["stderr", "stdout"])).optional(),
  allowCommands: z.array(z.string()).optional(),
  denyCommands: z.array(z.string()).optional(),
  maxHops: z.number().int().min(1).max(10).optional()
});

const jsonAssertionSchema = z.object({
  path: z.string().min(1),
  assertions: z.record(z.string(), z.unknown())
});

const verifySchema = z.object({
  mode: z.enum(["retry", "goal", "custom"]).optional(),
  rerunOriginal: z.boolean().optional(),
  exitCode: z.union([z.number().int(), z.literal("nonzero"), z.literal("zero")]).optional(),
  stdout: streamAssertionSchema.optional(),
  stderr: streamAssertionSchema.optional(),
  commands: z.array(verifyCommandSchema).optional(),
  files: z
    .object({
      exists: z.array(z.string()).optional(),
      notExists: z.array(z.string()).optional()
    })
    .optional(),
  json: z.union([jsonAssertionSchema, z.array(jsonAssertionSchema)]).optional()
}).superRefine((verify, ctx) => {
  const mode = verify.mode;
  // Legacy configs without an explicit mode keep their historical meaning and
  // are not subject to the rules below.
  if (mode === undefined) return;
  const fail = (path: Array<string>, message: string): void => {
    ctx.addIssue({ code: "custom", path, message });
  };
  const hasPostconditions =
    (verify.commands?.length ?? 0) > 0 ||
    verify.stdout !== undefined ||
    verify.stderr !== undefined ||
    (verify.files?.exists?.length ?? 0) > 0 ||
    (verify.files?.notExists?.length ?? 0) > 0 ||
    (Array.isArray(verify.json) ? verify.json.length > 0 : verify.json !== undefined);
  if ((mode === "goal" || mode === "custom") && verify.rerunOriginal === true) {
    fail(
      ["rerunOriginal"],
      "verify.mode is \"" + mode + "\", but rerunOriginal is true.\n" +
        "Goal recovery verifies the resulting state without retrying the original command. " +
        "Remove rerunOriginal or use mode: \"retry\"."
    );
  }
  if (mode === "retry" && verify.rerunOriginal === false) {
    fail(
      ["rerunOriginal"],
      "verify.mode is \"retry\", but rerunOriginal is false.\n" +
        "Retry recovery reruns the original command. Remove the flag or use a state-based mode."
    );
  }
  if ((mode === "goal" || mode === "custom") && verify.exitCode !== undefined) {
    fail(
      ["exitCode"],
      "verify.exitCode only applies when the original command is retried. " +
        "Remove it or use mode: \"retry\"."
    );
  }
  if ((mode === "goal" || mode === "custom") && !hasPostconditions) {
    fail(
      ["mode"],
      "verify.mode \"" + mode + "\" requires at least one goal assertion " +
        "(files, stdout, stderr, json, or commands). " +
        "Recovery-command success alone is not evidence of recovery."
    );
  }
});

const workspaceSchema = z.object({
  root: z.string().optional(),
  copy: z.array(z.string()).optional(),
  remove: z.array(z.string()).optional(),
  write: z.record(z.string(), z.string()).optional(),
  mkdir: z.array(z.string()).optional(),
  preserveOnFailure: z.boolean().optional(),
  preserve: z.boolean().optional()
});

const mutateSchema = z.object({
  delete: z.array(z.string()).optional(),
  envRemove: z.array(z.string()).optional(),
  envSet: z.record(z.string(), z.string()).optional(),
  emptyFile: z.array(z.string()).optional(),
  invalidJson: z.array(z.string()).optional(),
  invalidYaml: z.array(z.string()).optional(),
  readOnly: z.array(z.string()).optional(),
  createDirs: z.array(z.string()).optional(),
  write: z.record(z.string(), z.string()).optional()
});

const safetySchema = z.object({
  shell: z.boolean().optional(),
  network: z.enum(["allow", "deny", "warn"]).optional(),
  allowedCommands: z.array(z.string()).optional(),
  deniedCommands: z.array(z.string()).optional(),
  allowPipes: z.boolean().optional(),
  allowRedirection: z.boolean().optional()
});

const caseSchema = z.object({
  name: z
    .string()
    .min(1, "Case name must be a non-empty string.")
    .regex(/^[A-Za-z0-9][A-Za-z0-9-_:.]*$/, "Case name must be unique and use letters, numbers, -, _, : or ..")
    .describe("Unique case identifier (letters, numbers, -, _, :, or .)."),
  description: z.string().optional().describe("Short human-readable summary of the contract."),
  tags: z.array(z.string()).optional().describe("Tags for `--tag` filtering."),
  workspace: workspaceSchema.optional().describe("Isolated temporary workspace setup."),
  mutate: mutateSchema.optional().describe("Mutations applied inside the isolated workspace before running."),
  setup: z.array(stepSchema).optional().describe("Setup steps run before the target command."),
  teardown: z.array(stepSchema).optional().describe("Teardown steps always run after the case finishes."),
  env: z.record(z.string(), z.string()).optional().describe("Environment variables set for this case."),
  inheritEnv: z.array(z.string()).optional().describe("Host environment variable names inherited by this case."),
  secrets: z.array(z.string()).optional().describe("Environment variable names whose values are masked as ***."),
  timeout: durationString.optional().describe("Per-case command timeout."),
  run: stepSchema.describe("Original command expected to fail."),
  failure: failureSchema.optional().describe("Expected initial failure assertions."),
  recovery: recoverySchema.optional().describe("How to obtain and constrain recovery commands."),
  verify: verifySchema.optional().describe("Post-recovery verification rules (retry, goal, or custom)."),
  safety: safetySchema.optional().describe("Per-case safety policy overrides."),
  hygiene: agentHygieneSchema.optional().describe("Opt-in non-TTY and copy-paste agent-readiness hygiene checks."),
  knownBroken: z.boolean().optional().describe("Mark a known failing contract so CI tracks it without failing the exit code."),
  knownBrokenReason: z.string().min(1).optional().describe("Optional reason or issue reference for knownBroken: true.")
});

const backendLimitsSchema = z
  .object({
    cpus: z
      .union([
        z.number().finite().positive("backend.limits.cpus must be greater than 0."),
        z
          .string()
          .regex(/^\d+(\.\d+)?$/, "backend.limits.cpus must be a positive number like \"1\" or \"0.5\".")
          .refine((value) => Number(value) > 0, "backend.limits.cpus must be greater than 0.")
      ])
      .optional(),
    memory: z
      .string()
      .regex(/^\d+(\.\d+)?[bkmgBKMG]?$/, "backend.limits.memory must look like 256m, 512m, or 1g.")
      .optional(),
    pids: z.number().int().positive("backend.limits.pids must be a positive integer.").optional()
  })
  .strict();

const backendSchema = z
  .object({
    runtime: z.enum(["local", "docker", "podman"]).optional(),
    image: z.string().min(1, "backend.image must be a non-empty string.").optional(),
    limits: backendLimitsSchema.optional()
  })
  .strict();

export const configSchema = z.object({
  version: z.literal(1, { error: "Only version: 1 is supported." }).describe("Schema version (must be 1)."),
  defaults: z
    .object({
      timeout: durationString.optional(),
      cwd: z.string().optional().describe("Default working directory for steps."),
      shell: z.boolean().optional().describe("Enable shell execution by default (not recommended)."),
      env: z.record(z.string(), z.string()).optional().describe("Default environment variables for cases.")
    })
    .optional()
    .describe("Suite-wide defaults inherited by all cases."),
  backend: backendSchema.optional().describe("Execution backend configuration (local, docker, or podman)."),
  safety: safetySchema.optional().describe("Suite-wide command and network safety policy."),
  beforeAll: z.array(stepSchema).optional().describe("Host-side steps executed once before all cases."),
  afterAll: z.array(stepSchema).optional().describe("Host-side steps executed once after all cases."),
  beforeEach: z.array(stepSchema).optional().describe("Steps executed before each case inside its backend."),
  afterEach: z.array(stepSchema).optional().describe("Steps executed after each case inside its backend."),
  discover: z
    .object({
      command: z.string().min(1).describe("Command to probe during experimental discovery."),
      args: z.array(z.string()).optional().describe("Arguments passed to the discovery command.")
    })
    .optional()
    .describe("Experimental discovery target for `recurspec discover`."),
  cases: z.array(caseSchema).min(1, "Config must define at least one case.").describe("Recovery contract cases to run.")
});

export type ParsedConfig = z.infer<typeof configSchema>;

export interface ValidationIssue {
  path: string;
  message: string;
  received?: unknown;
}

export function validateConfigObject(data: unknown): { ok: true; config: ParsedConfig } | { ok: false; issues: ValidationIssue[] } {
  const parsed = configSchema.safeParse(data);
  if (parsed.success) {
    return { ok: true, config: parsed.data };
  }
  const issues: ValidationIssue[] = parsed.error.issues.map((issue) => ({
    path: issue.path.length > 0 ? formatPath(issue.path) : "(root)",
    message: issue.message,
    received: redactReceived(issue)
  }));
  return { ok: false, issues };
}

function formatPath(path: PropertyKey[]): string {
  let out = "";
  for (const part of path) {
    if (typeof part === "number") {
      out += "[" + part + "]";
    } else {
      const key = String(part);
      out = out === "" ? key : out + "." + key;
    }
  }
  return out;
}

function redactReceived(issue: unknown): unknown {
  if (typeof issue === "object" && issue !== null && "received" in issue) {
    const value = (issue as { received?: unknown }).received;
    if (typeof value === "string" && value.length > 120) return value.slice(0, 120) + "...";
    return value;
  }
  return undefined;
}

export function checkDuplicateCaseNames(config: ParsedConfig): string[] {
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const c of config.cases) {
    if (seen.has(c.name)) dupes.push(c.name);
    seen.add(c.name);
  }
  return [...new Set(dupes)];
}

