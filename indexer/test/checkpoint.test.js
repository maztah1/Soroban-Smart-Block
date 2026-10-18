import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { updateIndexerStatus, getHealthStatus } from "../src/health.js";
import { db } from "../src/db.js";

describe("Ledger Ingestion Checkpoints (#1100)", () => {
  it("records lastCommittedLedger separately from latestFetchedLedger in health status", async () => {
    updateIndexerStatus(1000, 10, 5, 1005);
    const health = await getHealthStatus();

    assert.equal(health.dependencies.indexer.lastLedger, 1000); // backward-compatible
    assert.equal(health.dependencies.indexer.lastCommittedLedger, 1000);
    assert.equal(health.dependencies.indexer.latestFetchedLedger, 1005);
    assert.equal(health.dependencies.indexer.ledgerLag, 5);
  });

  it("calculates latestFetchedLedger from ledgerLag if not explicitly provided", async () => {
    updateIndexerStatus(2000, 5, 8);
    const health = await getHealthStatus();

    assert.equal(health.dependencies.indexer.lastCommittedLedger, 2000);
    assert.equal(health.dependencies.indexer.latestFetchedLedger, 2008);
    assert.equal(health.dependencies.indexer.ledgerLag, 8);
  });

  it("handles null/undefined and boundary values gracefully", async () => {
    updateIndexerStatus(null, undefined, 0, null);
    const health = await getHealthStatus();

    assert.equal(health.dependencies.indexer.lastCommittedLedger, null);
    assert.equal(health.dependencies.indexer.latestFetchedLedger, null);
    assert.equal(health.dependencies.indexer.ledgerLag, 0);
  });

  it("validates inputs to db.saveIngestionCheckpoint", async () => {
    await assert.rejects(
      () => db.saveIngestionCheckpoint({ lastCommittedLedger: -5 }),
      /must be a non-negative integer/,
    );
    await assert.rejects(
      () => db.saveIngestionCheckpoint({ latestFetchedLedger: "not-a-number" }),
      /must be a non-negative integer/,
    );
  });
});
