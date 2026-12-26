import type { CasePlan } from "../planning/plan.js";
import type { RecoveryTrace } from "../types/recovery.js";
import { maskSecrets } from "../util/secrets.js";

// Safely below GitHub's 500-edge Mermaid diagram limit.
export const MAX_MERMAID_EDGES = 450;
const MAX_LABEL_LENGTH = 80;

export interface MermaidOptions {
  maxEdges?: number;
  secrets?: string[];
  env?: Record<string, string>;
}

export interface MermaidRenderResult {
  chart: string;
  truncated: boolean;
  edgeCount: number;
  totalEdges: number;
  truncatedMessage?: string;
}

function clampEdgeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return MAX_MERMAID_EDGES;
  const floored = Math.floor(limit);
  if (floored < 1) return 1;
  return Math.min(floored, 499);
}

export function escapeMermaidLabel(text: string, options?: MermaidOptions): string {
  const secrets = options?.secrets ?? [];
  const masked =
    secrets.length > 0
      ? maskSecrets(text, secrets, (options?.env ?? process.env) as Record<string, string>)
      : text;
  const flattened = masked
    .replace(/\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .replace(/%%/g, "% %")
    .trim();
  const clipped =
    flattened.length > MAX_LABEL_LENGTH ? flattened.slice(0, MAX_LABEL_LENGTH - 3) + "..." : flattened;
  const entities: Record<string, string> = {
    "&": "&amp;",
    '"': "#quot;",
    "<": "&lt;",
    ">": "&gt;",
    "[": "&#91;",
    "]": "&#93;",
    ";": "&#59;",
    "|": "&#124;"
  };
  return clipped.replace(/[&"<>[\];|]/g, (ch) => entities[ch] ?? ch);
}

function buildResult(
  lines: string[],
  edgeCount: number,
  totalEdges: number,
  limit: number
): MermaidRenderResult {
  const truncated = totalEdges > limit;
  let truncatedMessage: string | undefined;
  if (truncated) {
    truncatedMessage =
      "Graph truncated: showing " + edgeCount + " of " + totalEdges + " edges (limit: " + limit + ").";
    lines.push("  %% " + truncatedMessage + " %%");
  }
  return {
    chart: lines.join("\n"),
    truncated,
    edgeCount,
    totalEdges,
    ...(truncatedMessage !== undefined ? { truncatedMessage } : {})
  };
}

export function renderTraceMermaid(trace: RecoveryTrace, options?: MermaidOptions): MermaidRenderResult {
  const limit = clampEdgeLimit(options?.maxEdges);
  const lines: string[] = ["flowchart LR"];
  const idMap = new Map<string, string>();
  let nextId = 0;

  const safeId = (raw: string): string => {
    const existing = idMap.get(raw);
    if (existing) return existing;
    const assigned = "n" + String(nextId);
    nextId += 1;
    idMap.set(raw, assigned);
    return assigned;
  };

  if (trace.nodes.length === 0 && trace.edges.length === 0) {
    lines.push('  n0["No trace recorded"]');
    return buildResult(lines, 0, 0, limit);
  }

  const nodeLabels = new Map<string, string>();
  for (const node of trace.nodes) {
    nodeLabels.set(node.id, escapeMermaidLabel(node.label, options));
  }

  const declared = new Set<string>();
  const ensureNode = (rawId: string): string => {
    const id = safeId(rawId);
    if (!declared.has(id)) {
      const label = nodeLabels.get(rawId) ?? escapeMermaidLabel(rawId, options);
      lines.push("  " + id + '["' + label + '"]');
      declared.add(id);
    }
    return id;
  };

  if (trace.edges.length === 0) {
    for (const node of trace.nodes) {
      ensureNode(node.id);
    }
    return buildResult(lines, 0, 0, limit);
  }

  let edgeCount = 0;
  for (const edge of trace.edges) {
    if (edgeCount >= limit) break;
    const from = ensureNode(edge.from);
    const to = ensureNode(edge.to);
    if (edge.label && edge.label.trim().length > 0) {
      lines.push("  " + from + ' -->|"' + escapeMermaidLabel(edge.label, options) + '"| ' + to);
    } else {
      lines.push("  " + from + " --> " + to);
    }
    edgeCount += 1;
  }

  return buildResult(lines, edgeCount, trace.edges.length, limit);
}

export function renderPlanMermaid(plan: CasePlan, options?: MermaidOptions): MermaidRenderResult {
  const limit = clampEdgeLimit(options?.maxEdges);
  const nodes: Array<{ id: string; label: string }> = [];
  const edges: Array<{ from: string; to: string; label?: string }> = [];

  nodes.push({ id: "run", label: "Run: " + plan.originalCommand });
  nodes.push({ id: "fail", label: "Expect failure: " + plan.expectedFailure.join("; ") });
  edges.push({ from: "run", to: "fail" });

  let prev = "fail";
  if (plan.recovery.kind === "explicit" && plan.recovery.steps.length > 0) {
    plan.recovery.steps.forEach((step, idx) => {
      const id = "step" + String(idx);
      nodes.push({ id, label: "Step " + (idx + 1) + ": " + step });
      edges.push({ from: prev, to: id });
      prev = id;
    });
  } else if (plan.recovery.kind === "structured") {
    nodes.push({ id: "recover", label: "Structured hints (max " + plan.recovery.maxHops + " hops)" });
    edges.push({ from: prev, to: "recover" });
    prev = "recover";
  } else {
    nodes.push({
      id: "recover",
      label: "Extract advice (" + plan.recovery.prefer.join(" > ") + ", max " + plan.recovery.maxHops + " hops)"
    });
    edges.push({ from: prev, to: "recover" });
    prev = "recover";
  }

  if (plan.completion.mode === "retry") {
    nodes.push({ id: "verify", label: "Retry original command" });
  } else if (plan.completion.mode === "goal") {
    nodes.push({ id: "verify", label: "Verify goal state" });
  } else {
    nodes.push({ id: "verify", label: "Verify custom proof" });
  }
  edges.push({ from: prev, to: "verify" });

  nodes.push({ id: "outcome", label: "PASS" });
  edges.push({ from: "verify", to: "outcome" });

  return renderTraceMermaid(
    {
      nodes: nodes.map((n) => ({ id: n.id, kind: "command", label: n.label })),
      edges,
      path: nodes.map((n) => n.label)
    },
    { ...options, maxEdges: limit }
  );
}

export function renderMermaidBlock(result: MermaidRenderResult): string {
  const parts = ["```mermaid", result.chart, "```"];
  if (result.truncated && result.truncatedMessage) {
    parts.push("_" + result.truncatedMessage + "_");
  }
  return parts.join("\n");
}
