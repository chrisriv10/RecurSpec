import { describe, expect, it } from "vitest";
import { extractFromStreams } from "../../src/recovery/extractor.js";

describe("extractFromStreams", () => {
  it("finds inline backtick commands", () => {
    const found = extractFromStreams("", "Error! Run `acme init` to fix it.");
    expect(found.map((f) => f.command + " " + f.args.join(" "))).toContain("acme init");
    expect(found[0]?.pattern).toBe("run-backticks");
  });

  it("finds shell prompt lines", () => {
    const found = extractFromStreams("$ acme login\n", "");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ command: "acme", args: ["login"], source: "stdout" });
  });

  it("finds Run: / Try: lead lines", () => {
    const found = extractFromStreams("", "Try: acme login --token x");
    expect(found[0]).toMatchObject({ command: "acme", pattern: "try-colon" });
  });

  it("finds fenced code blocks", () => {
    const found = extractFromStreams("```\nacme init --yes\n```", "");
    expect(found.map((f) => f.raw)).toContain("acme init --yes");
  });

  it("finds to-fix-this phrasing", () => {
    const found = extractFromStreams("", "To fix this, run npm install foo to continue.");
    expect(found.length).toBeGreaterThan(0);
  });

  it("never emits prose as commands in command mode", () => {
    const found = extractFromStreams("", "Something went wrong. Please contact support.", { mode: "command" });
    expect(found).toHaveLength(0);
  });

  it("tracks stderr vs stdout sources", () => {
    const found = extractFromStreams("Run `npm start`", "Run `npm test`");
    const sources = new Map(found.map((f) => [f.raw, f.source]));
    expect(sources.get("npm start")).toBe("stdout");
    expect(sources.get("npm test")).toBe("stderr");
  });

  it("ignores negated execute-phrase and English prose stopwords (dotnet biuld, npm ci)", () => {
    const dotnetStderr =
      "An issue was encountered verifying workloads.\nCould not execute because the specified command or file was not found.\n";
    expect(extractFromStreams("", dotnetStderr)).toEqual([]);

    const npmCiStderr = [
      "npm error code EUSAGE",
      "npm error",
      "npm error The `npm ci` command can only install with an existing package-lock.json or",
      "npm error npm-shrinkwrap.json with lockfileVersion >= 1. Run an install with npm@5 or",
      "npm error later to generate a package-lock.json file, then try again.",
      "npm error"
    ].join("\n");
    expect(extractFromStreams("", npmCiStderr)).toEqual([]);
  });

  it("rejects bare filenames and single-word identifiers in inline-backticks", () => {
    expect(
      extractFromStreams("", "error: could not find `Cargo.toml` in `C:\\proj` or any parent directory")
    ).toEqual([]);
    expect(
      extractFromStreams("", "error: No `pyproject.toml` found in current directory or any parent directory")
    ).toEqual([]);
    expect(
      extractFromStreams("", "error: Unable to find lockfile at `uv.lock`, but `--frozen` was provided. To create a lockfile, run `uv lock` or `uv sync` without the flag.")
        .map((c) => [c.command, ...c.args].join(" "))
    ).toEqual(["uv lock", "uv sync"]);
    expect(
      extractFromStreams("F401 [*] `os` imported but unused\nF841 Local variable `x` is assigned to but never used\n", "")
    ).toEqual([]);
    expect(
      extractFromStreams("", "error: no such command: `biuld`\n\n\tDid you mean `build`?\n\n\tView all installed commands with `cargo --list`\n")
        .map((c) => [c.command, ...c.args].join(" "))
    ).toEqual(["cargo --list"]);
    expect(
      extractFromStreams("", "error: destination `C:\\proj` already exists\n\nUse `cargo init` to initialize the directory\n")
        .map((c) => [c.command, ...c.args].join(" "))
    ).toEqual(["cargo init"]);
  });

  it("extracts indented commands after blank-separated use and To ..., run: lead-ins", () => {
    const gitPushStderr = [
      "fatal: The current branch feat has no upstream branch.",
      "To push the current branch and set the remote as upstream, use",
      "",
      "    git push --set-upstream origin feat",
      "",
      "To have this happen automatically for branches without a tracking",
      "upstream, see 'push.autoSetupRemote' in 'git help config'."
    ].join("\n");
    const gitFound = extractFromStreams("", gitPushStderr);
    expect(gitFound.map((c) => [c.command, ...c.args].join(" "))).toEqual(["git push --set-upstream origin feat"]);
    expect(gitFound[0]?.pattern).toBe("to-use-continuation");

    const dotnetNewStderr = [
      "No templates or subcommands found matching: 'bogus-template-xyz'.",
      "",
      "To list installed templates similar to 'bogus-template-xyz', run:",
      "   dotnet new list bogus-template-xyz",
      "To search for the templates on NuGet.org, run:",
      "   dotnet new search bogus-template-xyz"
    ].join("\n");
    const dotnetFound = extractFromStreams("", dotnetNewStderr);
    expect(dotnetFound.map((c) => [c.command, ...c.args].join(" "))).toEqual([
      "dotnet new list bogus-template-xyz",
      "dotnet new search bogus-template-xyz"
    ]);
    expect(dotnetFound.every((c) => c.pattern === "to-run-continuation")).toBe(true);
  });
});
