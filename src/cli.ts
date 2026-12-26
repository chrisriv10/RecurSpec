#!/usr/bin/env node
import { Command } from "commander";
import { testCommand } from "./cli/commands/test.js";
import { validateCommand } from "./cli/commands/validate.js";
import { initCommand } from "./cli/commands/init.js";
import { explainCommand } from "./cli/commands/explain.js";
import { discoverCommand } from "./cli/commands/discover.js";
import { version } from "./cli/version.js";

const program = new Command();
program.name("recurspec").description("Test whether your error messages actually get users unstuck.").version(version);

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

program
  .command("test")
  .description("Run recovery contracts")
  .argument("[config]", "Path to the config file")
  .option("--case <name>", "Only run cases with this name (repeatable)", collect, [])
  .option("--tag <tag>", "Only run cases with this tag (repeatable)", collect, [])
  .option("--format <format>", "Output format: human, json, junit, markdown", "human")
  .option("--verbose", "Show recovery traces and extra detail")
  .option("--fail-fast", "Stop after the first failing case")
  .option("--seed <seed>", "Record a seed in the run summary")
  .option("--debug", "Print internal diagnostics to stderr")
  .option("--dry-run", "Show the execution plan without running anything")
  .option("--backend <runtime>", "Execution backend: local, docker, or podman")
  .option("--image <image>", "Container image for docker/podman backend")
  .option("--cpus <cpus>", "Container CPU limit (e.g. 1 or 0.5)")
  .option("--memory <memory>", "Container memory limit (e.g. 256m or 1g)")
  .option("--pids <limit>", "Container PID limit (positive integer)")
  .option("--baseline <file>", "Compare results against a previous JSON report")
  .option("--fail-on-regression", "Exit 1 only on regressions relative to --baseline")
  .option("--min-recovery-rate <percent>", "Exit 1 if recovery rate falls below this 0-100 threshold")
  .action(
    async (
      config: string | undefined,
      options: { case: string[]; tag: string[]; format: string; verbose?: boolean; failFast?: boolean; seed?: string; debug?: boolean; dryRun?: boolean; backend?: string; image?: string; cpus?: string; memory?: string; pids?: string; baseline?: string; failOnRegression?: boolean; minRecoveryRate?: string }
    ) => {
      process.exitCode = await testCommand(process.cwd(), {
        config,
        cases: options.case.length > 0 ? options.case : undefined,
        tags: options.tag.length > 0 ? options.tag : undefined,
        format: options.format,
        verbose: options.verbose,
        failFast: options.failFast,
        seed: options.seed === undefined ? undefined : Number(options.seed),
        debug: options.debug,
        dryRun: options.dryRun,
        backend: options.backend,
        image: options.image,
        cpus: options.cpus,
        memory: options.memory,
        pids: options.pids,
        baseline: options.baseline,
        failOnRegression: options.failOnRegression,
        minRecoveryRate: options.minRecoveryRate
      });
    }
  );

program
  .command("validate")
  .description("Validate the configuration without running anything")
  .argument("[config]", "Path to the config file")
  .action(async (config: string | undefined) => {
    process.exitCode = await validateCommand(process.cwd(), config);
  });

program
  .command("init")
  .description("Create a starter recurspec.yml")
  .option("--force", "Overwrite an existing config file")
  .option("--agent-skill", "Scaffold a local SKILL.md for coding agents")
  .action(async (options: { force?: boolean; agentSkill?: boolean }) => {
    process.exitCode = await initCommand(process.cwd(), Boolean(options.force), { agentSkill: Boolean(options.agentSkill) });
  });

program
  .command("explain")
  .description("Explain a recovery contract without running it")
  .argument("<case>", "Name of the case to explain")
  .option("--config <path>", "Path to the config file")
  .option("--graph", "Render the planned recovery flow as a Mermaid flowchart")
  .action(async (caseName: string, options: { config?: string; graph?: boolean }) => {
    process.exitCode = await explainCommand(process.cwd(), caseName, options.config, { graph: options.graph });
  });

program
  .command("discover")
  .description("Experimentally discover candidate recovery contracts")
  .option("--config <path>", "Path to the config file")
  .option("--write", "Write draft cases to recurspec.discovered.yml")
  .action(async (options: { config?: string; write?: boolean }) => {
    process.exitCode = await discoverCommand(process.cwd(), { config: options.config, write: options.write });
  });

await program.parseAsync(process.argv);
