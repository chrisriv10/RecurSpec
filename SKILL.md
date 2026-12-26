# RecurSpec Agent Skill

Use RecurSpec to test whether a CLI's error messages actually help humans and AI agents recover.

## When to use

- Adding or editing CLI error messages, `hint:`/`help:` text, or structured JSON errors.
- Verifying non-TTY agent readiness (`NO_COLOR=1`, `stderr`-only errors, closed-`stdin` fail-fast, `COLUMNS=80` copy-paste safety).
- Checking recovery contracts in CI (with baseline diffing, `knownBroken`, or container isolation).

## Authoring a contract (`recurspec.yml`)

Always start with the Draft-07 JSON Schema modeline for autocomplete and validation:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/chrisriv10/RecurSpec/main/schema/recurspec.schema.json
version: 1
cases:
  - name: missing-init
    workspace:
      write: { "app.mjs": "..." }
    run: { command: node, args: [app.mjs] }
    failure:
      exitCode: nonzero
      stderr: { contains: "not initialized" }
    recovery:
      source: output
      # placeholders: { "<branch>": "main" }   # bound before safety checks
      # onUnboundPlaceholder: fail             # default; emits UNBOUND_PLACEHOLDER
      # extract: { pattern: "Run: (?<cmd>.+)", group: cmd }
      # structured: { nextField: next, retryableField: retryable, userActionRequiredField: userActionRequired, stdoutClean: true }
    verify:
      mode: retry # retry (default) | goal | custom (commands support stdout/stderr assertions)
    hygiene:
      copyPasteSafe: true
      closedStdinFailFast: true
      stderrOnlyErrors: true
      noColorClean: true
```

- Use `mode: goal` or `mode: custom` when retrying the original command fails even after recovery (e.g., `cargo init`, `git branch -D`).
- Prefer `defineConfig` in `recurspec.config.ts` or `recurspec/vitest` (`toRecover`, `toBlockRecovery`, `toHaveRecoveryStatus`) in JS/TS repos.
- Mark legacy known-broken contracts with `knownBroken: true` and `knownBrokenReason` instead of deleting them.

## Workflow (always run in order)

1. `recurspec validate` — check YAML syntax, schema rules, and cross-field `verify.mode` constraints.
2. `recurspec test --dry-run` — confirm recovery source, hop limit, safety rules, and backend before executing.
3. `recurspec explain <case> --graph` — inspect the planned recovery flow as Mermaid.
4. `recurspec test` (or `--format json`, `--baseline prev.json --fail-on-regression`).

## Safety rules

- Never set `shell: true`, `allowPipes: true`, or weaken `deniedCommands` unless explicitly requested.
- Bound placeholders must contain safe literal values; RecurSpec rejects hostile substitutions via `BLOCKED_RECOVERY`.
- Never recommend `pull_request_target` for running PR-edited `recurspec.yml` files.
- Never fabricate passing expectations; keep `AMBIGUOUS_RECOVERY`, `NO_RECOVERY_ADVICE`, `UNBOUND_PLACEHOLDER`, and `USER_ACTION_REQUIRED` honest.
