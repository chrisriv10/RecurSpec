# Execution Backends

RecurSpec separates recovery contract orchestration from command execution through the
`ExecutionBackend` interface. Existing configs default to the `local` backend with no
behavioral changes. Opt in to `docker` or `podman` when you want container-level
isolation and enforced `--network=none` sandboxing.

## Configuration

```yaml
version: 1

backend:
  runtime: docker         # local (default) | docker | podman
  image: node:22-alpine   # required when runtime is docker or podman
  limits:
    cpus: "1"             # optional positive number or decimal string
    memory: "512m"        # optional size like 256m, 512m, or 1g
    pids: 128             # optional positive integer

safety:
  network: deny           # enforced via --network=none on container backends

cases:
  # ...
```

CLI flags on `recurspec test` override config values (for both execution and `--dry-run`):

```bash
recurspec test --backend docker --image node:22-alpine --cpus 1 --memory 512m --pids 128
recurspec test --backend podman --image node:22-alpine --dry-run
```

GitHub Action workflows can pass the same optional inputs: `backend`, `image`, `cpus`,
`memory`, and `pids`.

## The `ExecutionBackend` Interface

Defined in `src/runner/backend.ts` and exported as a type from `recurspec`:

- `name`: `"local" | "docker" | "podman"`
- `enforcesNetworkIsolation`: `false` for `local`, `true` for container backends
- `includeHostEnv`: `true` for `local`, `false` for container backends
- `preflight?()`: verifies runtime availability and daemon reachability before any case runs
- `checkExecutable?(command, env)`: host `PATH` lookup (present on `LocalBackend`, omitted on `ContainerBackend`)
- `runStep(step, options)`: executes a single command step and returns `ExecutedCommand`
- `dispose?()`: best-effort cleanup of any active resources

Implementations live in separate modules:

- `src/runner/local-backend.ts` (`LocalBackend` wrapping `src/runner/process.ts` and `src/runner/resolve-exe.ts`)
- `src/runner/container-backend.ts` (`ContainerBackend` for Docker and Podman)

## Missing Runtime & Validation Policy

RecurSpec **never silently downgrades** from `docker` or `podman` to `local`.

- If the resolved runtime is `docker` or `podman` and no `image` is configured (after CLI/Action overrides), RecurSpec exits with code `2` without running anything.
- If the `docker`/`podman` binary is missing from `PATH`, or `<runtime> info` fails or times out, `preflight()` fails loudly with exit code `2` and instructs you to install/start the runtime or explicitly set `backend.runtime: local`.
- Invalid `cpus`, `memory`, `pids`, or `runtime` values also fail cleanly with exit code `2`.

## Portability: Local vs. Docker vs. Podman

| Aspect | `local` | `docker` | `podman` |
| --- | --- | --- | --- |
| Isolation | Temp workspace directory only | Container + single bind mount at `/workspace` | Container + single bind mount at `/workspace` |
| `safety.network: deny` | Advisory warning only | Enforced (`--network=none`) | Enforced (`--network=none`) |
| `safety.shell: true` | Supported (opt-in) | Explicitly rejected | Explicitly rejected |
| Host env passthrough | `PATH` (+ Windows system vars) | Excluded (`includeHostEnv: false`) | Excluded (`includeHostEnv: false`) |
| Resource limits | Not enforced | `--cpus`, `--memory`, `--pids-limit` | `--cpus`, `--memory`, `--pids-limit` |
| Executable lookup | Host `PATH` | Inside container image | Inside container image |

### Mount paths & SELinux caveats

- Container backends resolve the isolated workspace via `realpath` (handling macOS `/var` → `/private/var` symlinks) and mount **only** that directory at `/workspace` using `--mount type=bind,src=<dir>,dst=/workspace`.
- Using `--mount` avoids Windows drive-letter colon ambiguity in `-v` syntax. Windows drive paths are normalized to forward slashes (`C:/...`). Host paths containing commas, line breaks, or null bytes are rejected cleanly.
- On SELinux-enforcing Linux hosts (commonly Fedora/RHEL with Podman or Docker), bind mounts may require relabeling (`:Z` / `relabel=private`) if the container lacks permission to read/write `/workspace`. RecurSpec intentionally does **not** hardcode `:Z` because relabeling can be undesirable on shared or non-SELinux mounts and can interact with host security policy. Configure SELinux policy, rootless mappings, or mount options at the host/runtime level if required.
- On Linux hosts running rootless Podman or custom Docker configs, note that overriding `HOME` in a case's `env` is forwarded via `-e HOME` to the container and also placed in the runtime client environment; avoid setting `HOME` to a non-existent path when the host client relies on `$HOME` to locate sockets or credentials.

## Threat Model & Security Considerations

1. **Suite-level hooks run on the host.** `beforeAll` and `afterAll` operate on the repository directory (`configDir`) and have no isolated case workspace, so they always execute on the **host** via the local runner—even when `backend.runtime` is `docker` or `podman`. Only case-scoped steps (`beforeEach`, `setup`, `run`, recovery steps, `verify.commands`, `teardown`, `afterEach`) run inside the container backend. Treat `beforeAll`/`afterAll` as fully trusted maintainer code.
2. **Pre-execution safety policy still applies.** `src/safety/command-check.ts` and `src/safety/policy.ts` run **before** any container command is invoked. Blocked commands (`sudo`, chaining, substitution, deny lists) still produce `BLOCKED_RECOVERY` without launching a container.
3. **No shell inside containers.** Container steps use `--entrypoint <command> <image> <args...>` for direct argv execution. `safety.shell: true` is explicitly refused rather than passing a shell string to `--entrypoint`.
4. **Mount and `cwd` containment.** Only the isolated temp workspace is mounted at `/workspace`. Relative `step.cwd` values are verified through `src/safety/paths.ts` (`resolveInWorkspace` + `realpath` symlink containment) and mapped to `-w /workspace[/<rel>]`. Host absolute `step.cwd` values outside `/workspace` are rejected.
5. **Environment hygiene and secrets.** Host OS variables (`PATH`, `SystemRoot`, `WINDIR`, `TEMP`, `TMP`, `PATHEXT`, `COMSPEC`) are excluded from container forwarding. Forwarded variables are passed as `-e KEY` with values stored in the runtime client process environment so secret values never appear on the host command line. Secrets listed in `kase.secrets` are masked in stored results and reports.
6. **Container lifecycle & orphan prevention.** Every container runs with `--rm` and a unique `--name recurspec-<hex>`. RecurSpec tracks active container names and runs best-effort `<runtime> rm -f <name>` on step timeouts, spawn errors, `dispose()`, and `SIGINT`/`SIGTERM`, uninstalling signal listeners once no containers are active.
7. **Residual container risks.** Containers share the host kernel and are not a substitute for full VM isolation against hostile kernel exploits. When running contracts from untrusted pull requests, pin trusted images, set `--network=none` (`safety.network: deny`), apply CPU/memory/PID limits, keep `allowedCommands`/`deniedCommands` tight, and never mount or pass host secrets or Docker sockets into the container.
