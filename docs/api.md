# Programmatic API

The minimum useful API is one function plus result and config types:

```ts
import { runRecurSpec } from "recurspec";
import type { RunResult } from "recurspec";

const result: RunResult = await runRecurSpec({
  configPath: "recurspec.yml", // optional; auto-discovered by default
  cwd: process.cwd(),          // optional
  filterCases: ["my-case"],    // optional
  filterTags: ["auth"],        // optional
  failFast: false,             // optional
  seed: undefined,             // optional, recorded in the summary
  verbose: false,              // optional
  backend: undefined           // optional BackendSpec override ({ runtime, image, limits })
});

if (result.summary.failed > 0) process.exit(1);
```

`defineConfig` is a typed identity helper for `recurspec.config.{ts,mjs,js}` files:

```ts
import { defineConfig } from "recurspec";

export default defineConfig({
  version: 1,
  cases: [{ name: "my-case", run: { command: "acme", args: ["deploy"] } }]
});
```

`selectCases` lists and filters contracts without running them, and
`resolveCompletionMode` reports whether a contract verifies by `retry`,
`goal`, or `custom` proof. Everything else (`CaseResult`, `CaseSourceLocation`,
`BaselineDiff`, `BaselineCaseChange`, `RunResult`, `RecurSpecConfig`,
`VerifyCommandSpec`, `ExtractSpec`, `StructuredErrorSpec`, `AgentHygieneSpec`,
`BackendRuntime`, `BackendLimits`, `BackendSpec`, `ExecutionBackend`,
`ResolvedBackendConfig`, `SafetyEvaluation`, ...) is exported as types only;
internal parser and runner helpers are deliberately not public.

## Test runner adapters (`recurspec/vitest`, `recurspec/jest`)

Optional peer-dependency subpaths register `toRecover`, `toBlockRecovery`, and
`toHaveRecoveryStatus` (all delegating to `runRecurSpec` and redacting failure
diffs via `maskSecrets`):

```ts
import "recurspec/vitest";
import { expect, it } from "vitest";

it("recovers from missing config", async () => {
  await expect("./recurspec.config.ts").toRecover({ maxHops: 2 });
});
```

For Jest, import `recurspec/jest` (or call `registerRecurSpecMatchers(expect)`
when using `@jest/globals`).

The Draft-07 JSON Schema is also exported at `recurspec/schema.json`.

`CaseResult.decision` is an optional, additive diagnostic (`RecoveryDecision`):
`kind`, optional `evidence`, optional `ambiguity_reason` (present only on
ambiguous selections), and ranked `CandidateExplanation[]` entries with both
`reason` and deterministic `rank_reason`. `ExtractedAdvice.group` is also
optional. Code written against earlier result shapes keeps compiling and
running.
