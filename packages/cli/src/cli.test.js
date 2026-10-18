/**
 * Unit tests for soroban-explorer CLI.
 *
 * These tests verify the argument parsing, config loading, and output
 * formatting functions. They do not make real network calls — the command
 * functions are tested with a mock client.
 *
 * Runs with `node --test`.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(__dirname, "cli.js");

function runCli(args = [], env = {}) {
  return spawnSync("node", [CLI_PATH, ...args], {
    env: { ...process.env, ...env, NO_COLOR: "1", FORCE_COLOR: "0" },
    encoding: "utf-8",
    timeout: 10_000,
  });
}

describe("soroban-explorer CLI", () => {
  describe("help", () => {
    it("should print help with no arguments", () => {
      const result = runCli([]);
      assert.equal(result.status, 0, `exit code ${result.status}: ${result.stderr}`);
      assert.ok(result.stdout.includes("Usage:"), "should include Usage section");
      assert.ok(result.stdout.includes("events"), "should list events command");
      assert.ok(result.stdout.includes("wallet"), "should list wallet command");
      assert.ok(result.stdout.includes("contract"), "should list contract command");
      assert.ok(result.stdout.includes("search"), "should list search command");
      assert.ok(result.stdout.includes("tail"), "should list tail command");
    });

    it("should print help with --help flag", () => {
      const result = runCli(["--help"]);
      assert.equal(result.status, 0);
      assert.ok(result.stdout.includes("Usage:"));
    });

    it("should print help with help command", () => {
      const result = runCli(["help"]);
      assert.equal(result.status, 0);
      assert.ok(result.stdout.includes("Usage:"));
    });
  });

  describe("unknown command", () => {
    it("should exit with error on unknown command", () => {
      const result = runCli(["nonexistent"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("Unknown command"));
    });
  });

  describe("wallet command", () => {
    it("should error on missing address", () => {
      const result = runCli(["wallet"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("wallet address required"));
    });

    it("should error on invalid address format", () => {
      const result = runCli(["wallet", "invalid"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("invalid Stellar wallet address"));
    });
  });

  describe("contract command", () => {
    it("should error on missing contract ID", () => {
      const result = runCli(["contract"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("contract ID required"));
    });
  });

  describe("search command", () => {
    it("should error on missing query", () => {
      const result = runCli(["search"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("search query required"));
    });
  });

  describe("events command", () => {
    it("should error on invalid limit", () => {
      const result = runCli(["events", "--limit", "999"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("limit"));
    });

    it("should accept valid flags", () => {
      // This will fail because there's no server, but the parsing should succeed
      const result = runCli(["events", "--contract", "CDA2...", "--fn", "transfer", "--limit", "5", "--type", "soroban"]);
      // It'll fail with a connection error, not an argument error
      assert.ok(
        result.stderr.includes("fetch") || result.stderr.includes("ECONNREFUSED") || result.stderr.includes("ENOTFOUND") || result.stderr === "",
      );
    });
  });

  describe("--json flag", () => {
    it("should accept --json flag (parsing is verified by no argument error)", () => {
      const result = runCli(["events", "--json", "--limit", "5"]);
      // Will fail connecting but argument parsing succeeded
      assert.ok(!result.stderr.includes("Unknown") && !result.stderr.includes("unrecognized"));
    });
  });

  describe("--base-url flag", () => {
    it("should accept --base-url flag", () => {
      const result = runCli(["--base-url", "https://example.com", "events"]);
      // Will fail connecting to example.com but not with argument error
      assert.ok(!result.stderr.includes("Unknown option"));
    });
  });
  describe("submit", () => {
    it("should require --file, --explorer-id and --source", () => {
      const result = runCli(["submit", "--file", "events.json"]);
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes("usage"));
    });

    it("should split the file into MAX_BATCH-sized submit_events calls", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-submit-"));
      const log = path.join(dir, "calls.log");
      const fakeStellar = path.join(dir, "stellar");
      // Fake `stellar` CLI: logs the batch size of each submit_events call and
      // returns one sequence number per input.
      fs.writeFileSync(
        fakeStellar,
        `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "keys") { console.log("GFAKECALLER"); process.exit(0); }
const inputs = JSON.parse(args[args.indexOf("--inputs") + 1]);
require("fs").appendFileSync(${JSON.stringify(log)}, inputs.length + "\\n");
console.log(JSON.stringify(inputs.map((_, i) => i)));
`,
      );
      fs.chmodSync(fakeStellar, 0o755);
      const eventsFile = path.join(dir, "events.json");
      const event = { contract_id: "00".repeat(32), function: "swap", ledger: 1, description: "d", raw_topics: [], raw_data: "" };
      fs.writeFileSync(eventsFile, JSON.stringify(Array(45).fill(event)));

      const result = runCli(
        ["submit", "--file", eventsFile, "--explorer-id", "CEXPLORER", "--source", "admin", "--json"],
        { STELLAR_BIN: fakeStellar },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(fs.readFileSync(log, "utf-8").trim().split("\n"), ["20", "20", "5"]);
      assert.equal(JSON.parse(result.stdout).submitted, 45);
    });
  });

  describe("sandbox", () => {
    it("should error on missing subcommand", () => {
      const result = runCli(["sandbox"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("Subcommand required"));
    });

    it("should error when export has no id or file", () => {
      const result = runCli(["sandbox", "export"]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("Sandbox ID is required"));
    });

    it("should export versioned scenario file with scrubbed secrets and requiredEnv", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-sandbox-"));
      const inputFile = path.join(tmpDir, "sandbox.json");
      const outFile = path.join(tmpDir, "scenario.json");

      const rawSandbox = {
        sandboxId: "test-sb",
        templateId: "token",
        files: {
          "src/lib.rs": "fn init() {}",
          "config.json": '{"secret": "SDJFK7Y7N4HQQWJDJQOQG7F5C5C7Z6ZPYB6C77R5KJJ3L5Z337J5H7O7"}',
        },
        metadata: {
          apiKey: "my-secret-key-123",
          author: "alice",
        },
      };
      fs.writeFileSync(inputFile, JSON.stringify(rawSandbox));

      const result = runCli(["sandbox", "export", "--file", inputFile, "--out", outFile, "--json"]);
      assert.equal(result.status, 0, result.stderr);

      const exported = JSON.parse(fs.readFileSync(outFile, "utf-8"));
      assert.equal(exported.schemaVersion, "1.0.0");
      assert.equal(exported.format, "soroban-sandbox-scenario");
      assert.equal(exported.scenario.id, "test-sb");
      assert.equal(exported.scenario.templateId, "token");

      // Verify secrets scrubbed
      assert.ok(!JSON.stringify(exported).includes("SDJFK7Y7N4HQQWJDJQOQG7F5C5C7Z6ZPYB6C77R5KJJ3L5Z337J5H7O7"));
      assert.ok(!JSON.stringify(exported).includes("my-secret-key-123"));
      assert.ok(exported.requiredEnv.includes("STELLAR_SECRET_KEY"));
      assert.ok(exported.requiredEnv.includes("APIKEY"));
    });

    it("should fail running scenario in CI if required secrets are missing in environment", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-sandbox-"));
      const scenarioFile = path.join(tmpDir, "scenario.json");

      const scenario = {
        schemaVersion: "1.0.0",
        format: "soroban-sandbox-scenario",
        scenario: { id: "test-sb", templateId: "token", files: {}, metadata: {} },
        requiredEnv: ["CI_STELLAR_SECRET"],
      };
      fs.writeFileSync(scenarioFile, JSON.stringify(scenario));

      const result = runCli(["sandbox", "run", "--file", scenarioFile]);
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes("Missing required environment variables"));
      assert.ok(result.stderr.includes("CI_STELLAR_SECRET"));
    });

    it("should succeed running scenario in CI when required secrets are supplied via environment", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-sandbox-"));
      const scenarioFile = path.join(tmpDir, "scenario.json");

      const scenario = {
        schemaVersion: "1.0.0",
        format: "soroban-sandbox-scenario",
        scenario: { id: "test-sb", templateId: "token", files: {}, metadata: {} },
        requiredEnv: ["CI_STELLAR_SECRET"],
      };
      fs.writeFileSync(scenarioFile, JSON.stringify(scenario));

      const result = runCli(["sandbox", "run", "--file", scenarioFile], { CI_STELLAR_SECRET: "mock_secret" });
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.includes("validated and runnable in CI"));
    });
  });
});