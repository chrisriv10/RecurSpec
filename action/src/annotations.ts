import { toPosixRelativePath } from "../../src/config/loader.js";
import type { CaseResult, RunResult } from "../../src/types/result.js";
import { maskSecrets } from "../../src/util/secrets.js";
import { sanitizeForLog } from "./sanitize.js";

export const MAX_ERROR_ANNOTATIONS = 10;

export interface AnnotationProperties {
  title?: string;
  file?: string;
  startLine?: number;
}

export interface AnnotationCoreApi {
  error(message: string, properties?: AnnotationProperties): void;
  warning(message: string, properties?: AnnotationProperties): void;
  notice(message: string, properties?: AnnotationProperties): void;
}

export interface EmitAnnotationsOptions {
  cwd?: string;
  secrets?: string[];
  env?: Record<string, string>;
  maxErrors?: number;
}

function buildProperties(c: CaseResult, title: string, cwd: string): AnnotationProperties {
  const props: AnnotationProperties = { title };
  if (c.source) {
    const file = toPosixRelativePath(c.source.file, cwd);
    if (file.length > 0 && !file.startsWith("../")) {
      props.file = file;
      props.startLine = c.source.line;
    } else if (!c.source.file.includes(":\\") && !c.source.file.startsWith("/")) {
      props.file = c.source.file.replace(/\\/g, "/");
      props.startLine = c.source.line;
    }
  }
  return props;
}

function cleanMessage(raw: string, options?: EmitAnnotationsOptions): string {
  const secrets = options?.secrets ?? [];
  const masked =
    secrets.length > 0
      ? maskSecrets(raw, secrets, (options?.env ?? process.env) as Record<string, string>)
      : raw;
  return sanitizeForLog(masked);
}

function formatFailureSummary(c: CaseResult): string {
  const detail =
    c.decision?.ambiguity_reason ??
    c.blockedReason ??
    c.failureDetail ??
    c.error ??
    (c.unboundPlaceholders && c.unboundPlaceholders.length > 0
      ? "Unbound placeholder(s): " + c.unboundPlaceholders.join(", ")
      : undefined);
  const head = c.name + " [" + c.status + "]";
  return detail ? head + ": " + detail.replace(/\r?\n/g, " ").slice(0, 400) : head;
}

export function emitAnnotations(
  result: RunResult,
  coreApi: AnnotationCoreApi,
  options?: EmitAnnotationsOptions
): { errorsEmitted: number; errorsOmitted: number; warningsEmitted: number } {
  const cwd = options?.cwd ?? process.cwd();
  const limit = Math.max(0, options?.maxErrors ?? MAX_ERROR_ANNOTATIONS);

  const actionableFailures = result.cases.filter((c) => c.status !== "PASS" && !c.knownBroken);
  const unexpectedPasses = result.cases.filter((c) => c.status === "PASS" && c.knownBroken);

  let errorsEmitted = 0;
  for (const c of actionableFailures.slice(0, limit)) {
    coreApi.error(
      cleanMessage(formatFailureSummary(c), options),
      buildProperties(c, "RecurSpec: " + c.status, cwd)
    );
    errorsEmitted += 1;
  }

  const errorsOmitted = Math.max(0, actionableFailures.length - errorsEmitted);
  if (errorsOmitted > 0) {
    coreApi.notice(
      cleanMessage(
        errorsOmitted +
          " additional RecurSpec failure(s) omitted (annotation limit " +
          limit +
          " reached). See the Job Summary for full details.",
        options
      )
    );
  }

  let warningsEmitted = 0;
  for (const c of unexpectedPasses) {
    coreApi.warning(
      cleanMessage(
        c.name + " is marked knownBroken but passed unexpectedly. Consider removing knownBroken.",
        options
      ),
      buildProperties(c, "RecurSpec: unexpected pass", cwd)
    );
    warningsEmitted += 1;
  }

  return { errorsEmitted, errorsOmitted, warningsEmitted };
}
