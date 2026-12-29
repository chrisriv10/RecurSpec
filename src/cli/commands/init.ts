import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const STARTER = `# yaml-language-server: $schema=https://raw.githubusercontent.com/chrisriv10/RecurSpec/main/schema/recurspec.schema.json
# RecurSpec starter configuration.
# This example runs as-is with only Node.js: it fails on purpose, follows
# the printed advice, and verifies recovery. Replace the \`node\` commands
# with your own CLI to test a real recovery contract.
# Run: recurspec test
# Docs: https://github.com/chrisriv10/RecurSpec

version: 1

defaults:
  timeout: 10s

# Recommended for CI and untrusted CLIs: restrict which commands recovery can run.
# safety:
#   allowedCommands: [node]
#   network: deny  # enforced via --network=none on --backend docker|podman

cases:
  - name: missing-project-config
    description: Placeholder example. Replace node with the CLI you want to test.

    # Each case runs in a fresh temporary directory. These files are created there.
    workspace:
      write:
        "deploy.mjs": |
          import { existsSync } from "node:fs";
          if (!existsSync(".initialized")) {
            console.error("Project not initialized. Run \`node init.mjs\` to create it.");
            process.exit(2);
          }
          console.log("Deployed successfully.");
        "init.mjs": |
          import { writeFileSync } from "node:fs";
          writeFileSync(".initialized", "yes\\n");
          console.log("Initialized.");

    # 1. This command intentionally fails.
    run:
      command: node
      args: [deploy.mjs]

    # 2. RecurSpec checks the failure looks as expected.
    failure:
      exitCode: nonzero
      stderr:
        contains: "Project not initialized"

    # 3. RecurSpec extracts the advice the tool itself printed...
    recovery:
      source: output

    # 4. ...runs it, retries the original command, and verifies recovery.
    verify:
      rerunOriginal: true
      exitCode: 0
      stdout:
        contains: "Deployed successfully"
`;

const AGENT_SKILL = `# RecurSpec Recovery Contracts (Local Skill)

Use this skill when adding or modifying CLI error messages and recovery contracts in this repository.

## Workflow

1. Edit \`recurspec.yml\` (keep the \`yaml-language-server\` schema modeline at line 1).
2. Run \`recurspec validate\` to check schema and \`verify.mode\` rules.
3. Run \`recurspec test --dry-run\` to inspect the plan before execution.
4. Run \`recurspec explain <case> --graph\` to view the Mermaid recovery flow.
5. Run \`recurspec test\` (exit \`0\` pass, \`1\` contract failed, \`2\` config/usage error).

## Contract tips

- Use \`verify.mode: retry\` when the fix removes a blocker; use \`goal\` or \`custom\` when retrying would still fail.
- Bind template tokens with \`recovery.placeholders\` (e.g. \`"<branch>": "main"\`) so safety checks evaluate real values.
- Add \`hygiene:\` (\`copyPasteSafe\`, \`closedStdinFailFast\`, \`stderrOnlyErrors\`, \`noColorClean\`) for agent-facing commands.
- Track legacy failures with \`knownBroken: true\` and \`knownBrokenReason\` rather than skipping them.
- Keep \`safety.shell: false\`, do not weaken deny-lists, and report ambiguous or missing advice honestly.
`;

export async function initCommand(cwd: string, force: boolean, options: { agentSkill?: boolean } = {}): Promise<number> {
  if (options.agentSkill) {
    const skillTarget = path.join(cwd, "SKILL.md");
    if (existsSync(skillTarget) && !force) {
      process.stderr.write(
        "SKILL.md already exists in " + cwd + ".\nRefusing to overwrite. Re-run with --force to replace it.\n"
      );
      return 2;
    }
    await writeFile(skillTarget, AGENT_SKILL, "utf8");
    process.stdout.write("Created " + skillTarget + ".\n");
    return 0;
  }
  const target = path.join(cwd, "recurspec.yml");
  if (existsSync(target) && !force) {
    process.stderr.write(
      "recurspec.yml already exists in " + cwd + ".\nRefusing to overwrite. Re-run with --force to replace it.\n"
    );
    return 2;
  }
  await writeFile(target, STARTER, "utf8");
  process.stdout.write("Created " + target + ".\nRun `recurspec test` to try the example, then edit it for your own CLI.\n");
  return 0;
}
