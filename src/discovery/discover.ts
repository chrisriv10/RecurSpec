import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { stringify as stringifyYaml } from "yaml";
import { extractFromStreams } from "../recovery/extractor.js";
import { buildHostEnv } from "../runner/env.js";
import { runStep } from "../runner/process.js";
import { SAFE_DISCOVERY_MUTATIONS } from "./mutations.js";

export interface DiscoverOptions {
  command: string;
  args: string[];
  write?: boolean;
  cwd?: string;
}

export interface DiscoveredCandidate {
  mutation: string;
  exitCode: number | null;
  stderr: string;
  advice: Array<{ command: string; args: string[]; raw: string }>;
}

export async function discoverCandidates(options: DiscoverOptions): Promise<DiscoveredCandidate[]> {
  const found: DiscoveredCandidate[] = [];
  for (const mutation of SAFE_DISCOVERY_MUTATIONS) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "recurspec-discover-"));
    try {
      for (const [rel, content] of Object.entries(mutation.apply)) {
        await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
        await writeFile(path.join(dir, rel), content, "utf8");
      }
      // Only the minimal host allowlist reaches the probed tool, never the whole
      // parent environment with its tokens and API keys.
      const env: Record<string, string> = buildHostEnv();
      for (const name of mutation.removeEnv ?? []) delete env[name];
      const result = await runStep(
        { command: options.command, args: options.args },
        { cwd: options.cwd ?? dir, env, defaultTimeoutMs: 10000 },
      );
      if (result.exitCode !== 0) {
        const advice = extractFromStreams(result.stdout, result.stderr);
        if (advice.length > 0) {
          found.push({ mutation: mutation.name, exitCode: result.exitCode, stderr: result.stderr, advice });
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return found;
}

export function candidatesToYaml(candidates: DiscoveredCandidate[]): string {
  return stringifyYaml({
    version: 1,
    cases: candidates.map((c, i) => ({
      name: `discovered-${i + 1}-${c.mutation}`,
      trigger: { command: "TODO", args: [] },
      expect: {
        exitCode: c.exitCode,
        stderrIncludes: c.stderr.split("\n").find((l) => l.trim())?.trim() ?? "",
        advice: c.advice.map((a) => ({ command: a.command, args: a.args })),
      },
    })),
  });
}
