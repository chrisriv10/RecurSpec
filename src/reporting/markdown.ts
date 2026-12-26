import type { CaseResult, RunResult } from "../types/result.js";
import { renderBaselineMarkdown } from "./baseline.js";
import { renderMermaidBlock, renderTraceMermaid } from "./mermaid.js";

export function renderMarkdown(result: RunResult): string {
  const lines: string[] = [];
  lines.push("## RecurSpec");
  lines.push("");
  const rate = result.summary.recoveryRate === null ? "n/a" : result.summary.recoveryRate.toFixed(1) + "%";
  lines.push(result.summary.passed + " / " + result.summary.total + " recovery contracts passed (recovery rate " + rate + ").");
  lines.push("");
  lines.push("| Result | Case | Recovery |");
  lines.push("|---|---|---|");
  for (const c of result.cases) {
    const icon = c.status === "PASS" ? "✅" : "❌";
    const parts = [c.originalCommand, ...c.recoverySteps.map((s) => displayShort(s.command, s.args))];
    // Only retry recovery reruns the original command.
    if (c.status === "PASS" && c.completion.mode === "retry") parts.push(c.originalCommand);
    const chain = parts.join(" → ");
    let recovery: string;
    if (c.status === "PASS") {
      recovery = "`" + chain + "`";
    } else if (c.status === "AMBIGUOUS_RECOVERY" && c.extractedAdvice.length > 0) {
      const shown = c.extractedAdvice.slice(0, 5);
      const candidates = shown.map((a) => {
        const cmd = a.command + (a.args.length > 0 ? " " + a.args.join(" ") : "");
        return "`" + cmd + "`";
      });
      const extra = c.extractedAdvice.length > 5 ? " (+" + (c.extractedAdvice.length - 5) + " more)" : "";
      const rationale = c.decision?.ambiguity_reason ?? c.decision?.evidence;
      const evidence = rationale ? " - " + rationale : "";
      recovery = c.status + " after `" + chain + "`: " + candidates.join(", ") + extra + evidence;
    } else if (c.status === "UNBOUND_PLACEHOLDER" && c.unboundPlaceholders && c.unboundPlaceholders.length > 0) {
      recovery = c.status + " after `" + chain + "`: " + c.unboundPlaceholders.join(", ");
    } else if (c.status === "USER_ACTION_REQUIRED" && c.failureDetail) {
      recovery = c.status + " after `" + chain + "`: " + c.failureDetail;
    } else {
      recovery = c.status + " after `" + chain + "`";
    }
    lines.push("| " + icon + " | " + escCell(c.name) + " | " + escCell(recovery) + " |");
  }
  const traceCases = result.cases.filter(
    (c) => (c.status !== "PASS" || c.hops > 1) && (c.trace.edges.length > 0 || c.trace.nodes.length > 0)
  );
  if (traceCases.length > 0) {
    lines.push("");
    for (const c of traceCases) {
      lines.push(...renderTraceDetails(c));
    }
  }
  if (result.baseline) {
    lines.push("");
    lines.push(renderBaselineMarkdown(result.baseline));
  }
  return lines.join("\n") + "\n";
}

function renderTraceDetails(c: CaseResult): string[] {
  const escHtml = (text: string): string =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const fenceSafe = (text: string): string => text.replace(/```/g, "'''").trimEnd();
  const out: string[] = [];
  const label = escHtml(c.name + " (" + c.status + ")");
  out.push("<details>");
  out.push("<summary>Trace: " + label + "</summary>");
  out.push("");
  out.push(renderMermaidBlock(renderTraceMermaid(c.trace)));
  if (c.initialFailure?.stderr && c.initialFailure.stderr.trim().length > 0) {
    out.push("");
    out.push("<details>");
    out.push("<summary>Initial stderr</summary>");
    out.push("");
    out.push("```text");
    out.push(fenceSafe(c.initialFailure.stderr.slice(0, 4000)));
    out.push("```");
    out.push("</details>");
  }
  if (c.trace.path.length > 0) {
    out.push("");
    out.push("<details>");
    out.push("<summary>Execution path</summary>");
    out.push("");
    out.push("```text");
    out.push(fenceSafe(c.trace.path.join("\n").slice(0, 4000)));
    out.push("```");
    out.push("</details>");
  }
  out.push("</details>");
  return out;
}

function escCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/`/g, "'").replace(/\r?\n/g, "<br/>");
}

function displayShort(command: string, args: string[]): string {
  const base = command.split("/").pop()?.split("\\").pop() ?? command;
  const interesting = args.filter((a) => !a.startsWith("-")).slice(0, 2);
  return ([base, ...interesting].join(" "));
}

