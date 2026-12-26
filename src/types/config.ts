export interface StepSpec {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string[];
  timeout?: string;
}

export interface WorkspaceSpec {
  root?: string;
  copy?: string[];
  remove?: string[];
  write?: Record<string, string>;
  mkdir?: string[];
  preserveOnFailure?: boolean;
  preserve?: boolean;
}

export interface MutateSpec {
  delete?: string[];
  envRemove?: string[];
  envSet?: Record<string, string>;
  emptyFile?: string[];
  invalidJson?: string[];
  invalidYaml?: string[];
  readOnly?: string[];
  createDirs?: string[];
  write?: Record<string, string>;
}

export interface StreamAssertion {
  contains?: string | string[];
  notContains?: string | string[];
  matches?: string | string[];
}

export interface FailureSpec {
  exitCode?: number | "nonzero" | "zero";
  stdout?: StreamAssertion;
  stderr?: StreamAssertion;
}

export interface ExtractSpec {
  mode?: "command" | "all";
  pattern?: string;
  group?: string;
}

export interface StructuredErrorSpec {
  nextField?: string;
  retryableField?: string;
  userActionRequiredField?: string;
  expectRetryable?: boolean;
  stdoutClean?: boolean;
}

export interface AgentHygieneSpec {
  copyPasteSafe?: boolean;
  closedStdinFailFast?: boolean;
  stderrOnlyErrors?: boolean;
  noColorClean?: boolean;
  columns?: number;
}

export interface RecurSpec {
  source?: "output" | "structured" | "explicit";
  format?: "json" | "text";
  extract?: ExtractSpec;
  structured?: StructuredErrorSpec;
  placeholders?: Record<string, string>;
  onUnboundPlaceholder?: "fail" | "ignore";
  steps?: StepSpec[];
  prefer?: Array<"stderr" | "stdout">;
  allowCommands?: string[];
  denyCommands?: string[];
  maxHops?: number;
}

export interface JsonAssertion {
  path: string;
  assertions: Record<string, unknown>;
}

export type RecoveryCompletion = "retry" | "goal" | "custom";

export interface VerifyCommandSpec extends StepSpec {
  stdout?: StreamAssertion;
  stderr?: StreamAssertion;
}

export interface VerifySpec {
  mode?: RecoveryCompletion;
  rerunOriginal?: boolean;
  exitCode?: number | "nonzero" | "zero";
  stdout?: StreamAssertion;
  stderr?: StreamAssertion;
  commands?: VerifyCommandSpec[];
  files?: {
    exists?: string[];
    notExists?: string[];
  };
  json?: JsonAssertion | JsonAssertion[];
}

export interface SafetySpec {
  shell?: boolean;
  network?: "allow" | "deny" | "warn";
  allowedCommands?: string[];
  deniedCommands?: string[];
  allowPipes?: boolean;
  allowRedirection?: boolean;
}

export interface RecoveryCase {
  name: string;
  description?: string;
  tags?: string[];
  workspace?: WorkspaceSpec;
  mutate?: MutateSpec;
  setup?: StepSpec[];
  teardown?: StepSpec[];
  env?: Record<string, string>;
  inheritEnv?: string[];
  secrets?: string[];
  timeout?: string;
  run: StepSpec;
  failure?: FailureSpec;
  recovery?: RecurSpec;
  verify?: VerifySpec;
  safety?: SafetySpec;
  hygiene?: AgentHygieneSpec;
  knownBroken?: boolean;
  knownBrokenReason?: string;
}

export type BackendRuntime = "local" | "docker" | "podman";

export interface BackendLimits {
  cpus?: string | number;
  memory?: string;
  pids?: number;
}

export interface BackendSpec {
  runtime?: BackendRuntime;
  image?: string;
  limits?: BackendLimits;
}

export interface RecurSpecConfig {
  version: 1;
  defaults?: {
    timeout?: string;
    cwd?: string;
    shell?: boolean;
    env?: Record<string, string>;
  };
  backend?: BackendSpec;
  safety?: SafetySpec;
  beforeAll?: StepSpec[];
  afterAll?: StepSpec[];
  beforeEach?: StepSpec[];
  afterEach?: StepSpec[];
  discover?: {
    command: string;
    args?: string[];
  };
  cases: RecoveryCase[];
}

