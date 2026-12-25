# Configuration

RecurSpec reads `recurspec.yml` (or `recurspec.yaml`) from the current directory.
Validate without running: `recurspec validate`. Scaffold a starter file: `recurspec init`.

## Top-level shape

```yaml
version: 1

defaults:
  timeout: 10s
  env:
    CI: "1"

safety:
  shell: false
  network: warn

backend:
  runtime: local          # local (default) | docker | podman
  # image: node:22-alpine # required when runtime is docker or podman
  # limits:
  #   cpus: "1"
  #   memory: "512m"
  #   pids: 128

beforeAll: []   # steps run once before all cases
afterAll: []    # steps run once after all cases
beforeEach: []  # steps run before every case
afterEach: []   # steps run after every case (even on failure)

cases:
  - name: missing-project-config
    # ... see below
```

## Case reference

| Key | Purpose |
|---|---|
| `name` | Unique identifier (letters, numbers, `-_:.`). |
| `description`, `tags` | Human text; tags enable `--tag` filtering. |
| `workspace` | `copy` / `remove` / `write` / `mkdir` / `root` / `preserve` / `preserveOnFailure`. |
| `mutate` | `delete`, `envRemove`, `envSet`, `emptyFile`, `invalidJson`, `invalidYaml`, `readOnly`, `createDirs`, `write`. |
| `setup` / `teardown` | Steps run before / after the case. Teardown always runs. |
| `env` / `inheritEnv` / `secrets` | Case environment; explicit inheritance; values masked as `***`. |
| `timeout` | e.g. `500ms`, `10s`, `2m`. Kills the process tree on expiry. |
| `run` | The original command: `command`, `args`, `cwd`, `env`, `stdin`, `timeout`. |
| `failure` | Expected failure: `exitCode` (`0`, `2`, `nonzero`, `zero`) plus `stdout`/`stderr` `contains` / `notContains` / `matches` (string or list). |
| `recovery` | `source: output | structured | explicit`, `steps`, `prefer`, `allowCommands`, `denyCommands`, `maxHops` (1-10, default 3), `format`, `extract.mode`. |
| `verify` | `mode` (`retry` default, `goal`, `custom`), `rerunOriginal`, `exitCode`, `stdout`/`stderr`, `commands` (optional per-command `stdout`/`stderr` assertions), `files.exists` / `files.notExists`, `json` assertions. |
| `safety` | Per-case override: `shell`, `network`, `allowedCommands`, `deniedCommands`, `allowPipes`, `allowRedirection`. |

## Durations

Accept `500ms`, `10s`, `2m`, `1h`, or a bare number (seconds).

## Working directories

A relative `cwd` on `run`, `setup`, `teardown`, `verify.commands`, or an
explicit `recovery.steps` entry is resolved against the case cwd (the isolated
workspace, or `workspace.root` when set). It is never resolved against the
directory RecurSpec itself was launched from. Relative paths that traverse
outside the case cwd, or that resolve through a symlink/junction to an outside
directory, are refused. Absolute paths are unchanged for documented hook and
case compatibility.

Recovery advice extracted from output runs in the case cwd. RecurSpec does not
infer a target directory that the diagnostic omitted.

## Environment handling

Only `PATH` (plus Windows system vars) passes through by default.
Inherit more explicitly with `inheritEnv: [NODE_OPTIONS]`, set values with `env`,
and list names in `secrets` to mask them in output.

## Verification modes

- `retry` (default): rerun the original command and verify it succeeds. Use when the
  recovery removes a blocker so the same command should now pass (for example,
  configuring missing credentials before retrying `git commit`).
- `goal`: do not rerun; verify the intended end state instead. Use for one-shot or
  state-transition operations where retrying the original command would fail or make
  no sense (for example, deleting a branch or initializing a directory with `cargo init`).
  Requires at least one assertion (`files`, `stdout`, `stderr`, `json`, or `commands`).
- `custom`: maintainer-defined proof without a rerun; same assertion requirement. Use
  when confirming recovery requires a combination of domain-specific checks (such as
  running a status command, asserting its `stdout`/`stderr` output, and checking
  generated files).

Legacy configs without `mode` keep working: `rerunOriginal: false` behaves as
`custom`, everything else as `retry`. Contradictory combinations (e.g. `mode: goal`
with `rerunOriginal: true`) are rejected by `recurspec validate`.

### `custom` completion example

Each entry in `verify.commands` requires exit code `0` and accepts optional strict
`stdout` and `stderr` assertion blocks (`contains`, `notContains`, `matches` — string
or array). Unknown assertion or step keys on `verify.commands` are rejected by
`recurspec validate`.

```yaml
version: 1

cases:
  - name: custom-status-verification
    description: Confirm recovery with a status command, output assertions, and a marker file
    workspace:
      write:
        "deploy.mjs": |
          import { existsSync } from "node:fs";
          if (!existsSync(".ready")) {
            console.error("Not ready. Run `node fix.mjs`.");
            process.exit(2);
          }
          console.log("Deployed.");
        "fix.mjs": |
          import { writeFileSync } from "node:fs";
          writeFileSync(".ready", "ok\n");
          console.log("Fixed.");
        "status.mjs": |
          import { existsSync } from "node:fs";
          if (!existsSync(".ready")) {
            console.error("state=broken");
            process.exit(1);
          }
          console.log("state=ready");
    run:
      command: node
      args: [deploy.mjs]
    failure:
      exitCode: 2
      stderr:
        contains: "Not ready"
    recovery:
      source: output
    verify:
      mode: custom
      files:
        exists:
          - .ready
      commands:
        - command: node
          args: [status.mjs]
          stdout:
            contains: "state=ready"
            notContains: "broken"
            matches: "^state=ready\\r?\\n?$"
          stderr:
            matches: "^\\s*$"
```

See the real-world suites for complete examples of `goal` and `retry` verification:
- [`examples/real-world/cargo/`](../examples/real-world/cargo/) — `goal` verification for `cargo new` / `cargo init`
- [`examples/real-world/git/`](../examples/real-world/git/) — `retry` sequence recovery (`git commit`) and `goal` verification using `verify.commands` `stdout.matches` (`git branch -D`)

## Execution backends

See [backends.md](backends.md) for `backend.runtime` (`local`, `docker`, `podman`),
`backend.image`, resource limits (`cpus`, `memory`, `pids`), CLI/Action overrides,
`safety.network: deny` enforcement, and the threat model.

## Dry-run planning (`--dry-run`)

Run `recurspec test --dry-run` before executing a real suite whenever you want to:
- validate YAML syntax, schema rules, and `--case`/`--tag` filters without running anything,
- verify which recovery source, hop limit, safety rules, and verification mode each contract resolves to, or
- confirm container backend overrides (`--backend`, `--image`, `--cpus`, `--memory`, `--pids`) and whether `safety.network: deny` is `enforced` or `advisory` without spawning a container runtime.

`--dry-run` supports `--format human` (default) and `--format json` only (`junit` and `markdown` exit `2`). It validates the resolved `backend` config (including requiring `--image` for `docker`/`podman`) without running runtime `preflight()`.

### Sample human output

Generated directly from `recurspec test --dry-run` on the starter config produced by `recurspec init`:

```text
missing-project-config
  Placeholder example. Replace node with the CLI you want to test.

1. Create isolated workspace (write: deploy.mjs, write: init.mjs)
   Backend: local
2. Run: node deploy.mjs
3. Expect failure: nonzero exit; stderr contains "Project not initialized"
4. Extract recovery advice from stderr then stdout
5. Allow any executable unless denied (shell disabled)
6. Maximum recovery hops: 3
7. Retry original command
   Expect: exit code 0
   Expect: stdout contains "Deployed successfully"
Dry run: nothing was executed.
```

### JSON plan format (`--dry-run --format json`)

`{ "version": 1, "plans": CasePlan[] }`, where each `CasePlan` contains:

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Contract identifier. |
| `description` | `string` (optional) | Human description when configured. |
| `tags` | `string[]` (optional) | Tags used by `--tag` filtering. |
| `workspace` | `string[]` | Planned workspace operations (or `["fresh empty directory"]`). |
| `setup` | `string[]` | Combined `beforeEach` and case `setup` commands. |
| `teardown` | `string[]` | Combined case `teardown` and `afterEach` commands. |
| `originalCommand` | `string` | Command and args to run initially. |
| `expectedFailure` | `string[]` | Expected failure exit code and stream assertions. |
| `recovery` | `{ kind, steps, prefer, maxHops }` | `kind` is `"explicit"`, `"output"`, or `"structured"`; `steps` lists explicit commands; `prefer` orders streams; `maxHops` defaults to `3`. |
| `safety` | `{ shell, network, allowPipes, allowRedirection, allowedCommands?, deniedCommands? }` | Effective safety settings for the case. |
| `completion` | `{ mode, rerun, expectations }` | `mode` is `"retry"`, `"goal"`, or `"custom"`; `rerun` is `true` only for `"retry"`; `expectations` lists exit, file, JSON, stream, and `verify.commands` output assertions (e.g. `<cmd> must succeed`, `<cmd> stdout contains ...`). |
| `backend` | `{ runtime, image?, limits?, networkEnforcement }` | Resolved execution backend (`runtime`: `"local" \| "docker" \| "podman"`; `networkEnforcement`: `"enforced" \| "advisory" \| "not-denied"`). |
