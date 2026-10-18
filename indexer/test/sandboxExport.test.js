import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sanitizeSecrets, exportScenario } from "../../packages/cli/src/cli.js";

describe("Sandbox Scenario Export & Secrets Sanitization (#1099)", () => {
  it("scrubs Stellar secret keys and sensitive field names from files and metadata", () => {
    const raw = {
      sandboxId: "sb-vault-test",
      templateId: "vault",
      files: {
        "src/contract.rs": "const ADMIN_SECRET = 'SDJFK7Y7N4HQQWJDJQOQG7F5C5C7Z6ZPYB6C77R5KJJ3L5Z337J5H7O7';",
      },
      metadata: {
        api_token: "super-secret-token",
        rpcUrl: "https://soroban-testnet.stellar.org",
      },
    };

    const exported = exportScenario(raw);
    assert.equal(exported.schemaVersion, "1.0.0");
    assert.equal(exported.format, "soroban-sandbox-scenario");
    assert.equal(exported.scenario.id, "sb-vault-test");
    assert.equal(exported.scenario.templateId, "vault");

    assert.ok(!JSON.stringify(exported).includes("SDJFK7Y7N4HQQWJDJQOQG7F5C5C7Z6ZPYB6C77R5KJJ3L5Z337J5H7O7"));
    assert.ok(!JSON.stringify(exported).includes("super-secret-token"));
    assert.ok(exported.requiredEnv.includes("STELLAR_SECRET_KEY"));
    assert.ok(exported.requiredEnv.includes("API_TOKEN"));
    assert.equal(exported.scenario.metadata.rpcUrl, "https://soroban-testnet.stellar.org");
  });

  it("handles empty or missing files and metadata gracefully", () => {
    const raw = {
      sandboxId: "sb-empty",
      templateId: "custom",
    };

    const exported = exportScenario(raw);
    assert.equal(exported.scenario.id, "sb-empty");
    assert.deepEqual(exported.scenario.files, {});
    assert.deepEqual(exported.scenario.metadata, {});
    assert.deepEqual(exported.requiredEnv, []);
  });

  it("throws on invalid sandbox data without sandboxId", () => {
    assert.throws(() => exportScenario(null), /expected an object/);
    assert.throws(() => exportScenario({}), /missing sandboxId/);
  });
});
