import { describe, expect, it } from "vitest";
import { verifyCompletion } from "../../src/verify/verifier.js";
import type { ExecutedCommand } from "../../src/types/result.js";

function cmdResult(overrides: Partial<ExecutedCommand> = {}): ExecutedCommand {
  return {
    command: "tool",
    args: ["status"],
    exitCode: 0,
    stdout: "",
    stderr: "",
    durationMs: 1,
    timedOut: false,
    cwd: "/tmp/ws",
    ...overrides
  };
}

describe("verifyCompletion verify.commands", () => {
  it("keeps exit-code checking unchanged when no output assertions are set", async () => {
    const pass = await verifyCompletion(
      { mode: "goal", commands: [{ command: "tool", args: ["status"] }] },
      {
        runOriginal: async () => cmdResult(),
        runStep: async () => cmdResult({ exitCode: 0, stdout: "anything" }),
        workspaceDir: "/tmp/ws"
      }
    );
    expect(pass.details).toEqual([
      { ok: true, kind: "command", message: "Postcondition command passed: tool status" }
    ]);

    const fail = await verifyCompletion(
      { mode: "goal", commands: [{ command: "tool", args: ["status"] }] },
      {
        runOriginal: async () => cmdResult(),
        runStep: async () => cmdResult({ exitCode: 2 }),
        workspaceDir: "/tmp/ws"
      }
    );
    expect(fail.details).toEqual([
      { ok: false, kind: "command", message: "Postcondition command failed (tool status) with exit 2" }
    ]);
  });

  it("passes when exit code is 0 and stdout/stderr assertions match", async () => {
    const outcome = await verifyCompletion(
      {
        mode: "custom",
        commands: [
          {
            command: "tool",
            args: ["check"],
            stdout: { contains: "ready", notContains: "pending", matches: "^ready\\b" },
            stderr: { matches: "^\\s*$" }
          }
        ]
      },
      {
        runOriginal: async () => cmdResult(),
        runStep: async () => cmdResult({ exitCode: 0, stdout: "ready now\n", stderr: "" }),
        workspaceDir: "/tmp/ws"
      }
    );
    expect(outcome.details).toEqual([
      { ok: true, kind: "command", message: "Postcondition command passed: tool check" }
    ]);
  });

  it("reports specific stdout and stderr assertion failures", async () => {
    const outcome = await verifyCompletion(
      {
        mode: "goal",
        commands: [
          {
            command: "git",
            args: ["branch", "--list", "side"],
            stdout: { notContains: "side", matches: "^\\s*$" },
            stderr: { contains: "ok" }
          }
        ]
      },
      {
        runOriginal: async () => cmdResult(),
        runStep: async () => cmdResult({ exitCode: 0, stdout: "  side\n", stderr: "warn" }),
        workspaceDir: "/tmp/ws"
      }
    );
    expect(outcome.details.every((d) => !d.ok && d.kind === "command")).toBe(true);
    const joined = outcome.details.map((d) => d.message).join("\n");
    expect(joined).toContain('verify command stdout should not contain "side".');
    expect(joined).toContain('verify command stdout should match "^\\\\s*$".');
    expect(joined).toContain('verify command stderr should contain "ok".');
  });

  it("requires exit code 0 alongside output assertions and reports both failures", async () => {
    const outcome = await verifyCompletion(
      {
        mode: "goal",
        commands: [
          {
            command: "tool",
            args: ["check"],
            stdout: { contains: "healthy" }
          }
        ]
      },
      {
        runOriginal: async () => cmdResult(),
        runStep: async () => cmdResult({ exitCode: 3, stdout: "broken" }),
        workspaceDir: "/tmp/ws"
      }
    );
    expect(outcome.details).toEqual([
      { ok: false, kind: "command", message: "Postcondition command failed (tool check) with exit 3" },
      { ok: false, kind: "command", message: 'Postcondition command failed (tool check): verify command stdout should contain "healthy".' }
    ]);
  });

  it("fails cleanly on invalid regex and thrown commands", async () => {
    const badRegex = await verifyCompletion(
      {
        mode: "goal",
        commands: [{ command: "tool", stdout: { matches: "([" } }]
      },
      {
        runOriginal: async () => cmdResult(),
        runStep: async () => cmdResult({ exitCode: 0, stdout: "hello" }),
        workspaceDir: "/tmp/ws"
      }
    );
    expect(badRegex.details[0]?.ok).toBe(false);
    expect(badRegex.details[0]?.message).toContain("invalid regex");

    const thrown = await verifyCompletion(
      {
        mode: "goal",
        commands: [{ command: "tool", stdout: { contains: "ok" } }]
      },
      {
        runOriginal: async () => cmdResult(),
        runStep: async () => {
          throw new Error("spawn ENOENT");
        },
        workspaceDir: "/tmp/ws"
      }
    );
    expect(thrown.details).toEqual([
      { ok: false, kind: "command", message: "Postcondition command threw: spawn ENOENT" }
    ]);
  });
});
