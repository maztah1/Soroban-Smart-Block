import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateReplayRange,
  validateDecoderVersion,
  runBoundedDecoderReplay,
  getReplayJob,
  MAX_REPLAY_WINDOW_LEDGERS,
} from "../src/replay/boundedReplay.js";

describe("Bounded Decoder Replay Window (#1101)", () => {
  describe("Validation", () => {
    it("validates valid ranges within maximum window", () => {
      const res = validateReplayRange(100, 200);
      assert.equal(res.from, 100);
      assert.equal(res.to, 200);
      assert.equal(res.windowSize, 101);
    });

    it("rejects ranges where from > to", () => {
      assert.throws(() => validateReplayRange(200, 100), /cannot be greater than to/);
    });

    it("rejects ranges exceeding MAX_REPLAY_WINDOW_LEDGERS", () => {
      assert.throws(
        () => validateReplayRange(1, 1 + MAX_REPLAY_WINDOW_LEDGERS),
        /exceeds maximum allowed limit/,
      );
    });

    it("rejects non-integer and negative inputs", () => {
      assert.throws(() => validateReplayRange(-1, 10), /non-negative integers/);
      assert.throws(() => validateReplayRange("abc", 10), /non-negative integers/);
      assert.throws(() => validateReplayRange(null, 10), /required/);
    });

    it("validates decoder version format", () => {
      assert.equal(validateDecoderVersion("1.0.0"), "1.0.0");
      assert.equal(validateDecoderVersion("native-sac@1.0.0"), "native-sac@1.0.0");
      assert.throws(() => validateDecoderVersion("invalid_format!"), /Invalid decoder version/);
      assert.throws(() => validateDecoderVersion(""), /is required/);
    });
  });

  describe("Replay Execution & Duplicate Protection", () => {
    it("handles empty range (0 events) cleanly", async () => {
      const mockDb = {
        query: async () => ({ rows: [] }),
      };
      const job = await runBoundedDecoderReplay({
        from: 50,
        to: 60,
        decoderVersion: "1.0.0",
        dbModule: mockDb,
      });

      assert.equal(job.status, "completed");
      assert.equal(job.totalEvents, 0);
      assert.equal(job.processedEvents, 0);
      assert.equal(job.duplicatesPrevented, 0);
      assert.ok(getReplayJob(job.jobId));
    });

    it("reprocesses events and prevents duplicate writes for already-tagged rows", async () => {
      const updates = [];
      const mockDb = {
        query: async (sql, params) => {
          if (sql.includes("SELECT seq, ledger")) {
            return {
              rows: [
                {
                  seq: 1,
                  ledger: 50,
                  tx_hash: "tx1",
                  contract_id: "c1",
                  raw_topics: JSON.stringify(["transfer"]),
                  raw_data: "100",
                  decoder_version: "native-sac@0.9.0",
                  function: "transfer",
                },
                {
                  seq: 2,
                  ledger: 51,
                  tx_hash: "tx2",
                  contract_id: "c2",
                  raw_topics: JSON.stringify(["mint"]),
                  raw_data: "200",
                  decoder_version: "native-sac@1.0.0", // already current!
                  function: "mint",
                },
              ],
            };
          }
          if (sql.includes("UPDATE events")) {
            updates.push(params);
            return { rowCount: 1 };
          }
          return { rows: [] };
        },
      };

      const mockDecoder = async (raw) => ({
        decoder_version: "native-sac@1.0.0",
        function: raw.contractId === "c1" ? "transfer_v2" : "mint",
        description: "decoded",
        topic: raw.topic,
        value: raw.value,
      });

      const job = await runBoundedDecoderReplay({
        from: 50,
        to: 55,
        decoderVersion: "native-sac@1.0.0",
        dbModule: mockDb,
        decodeFn: mockDecoder,
      });

      assert.equal(job.status, "completed");
      assert.equal(job.totalEvents, 2);
      assert.equal(job.processedEvents, 1); // only seq 1 was reprocessed
      assert.equal(job.duplicatesPrevented, 1); // seq 2 was skipped because already tagged
      assert.equal(updates.length, 1);
      assert.equal(updates[0][0], 1); // seq 1 updated in place, no duplicate insert
    });

    it("supports dryRun mode without executing writes", async () => {
      let wroteDb = false;
      const mockDb = {
        query: async (sql) => {
          if (sql.includes("SELECT seq, ledger")) {
            return {
              rows: [
                { seq: 10, ledger: 10, raw_topics: "[]", raw_data: null, decoder_version: "0.1.0" },
              ],
            };
          }
          if (sql.includes("UPDATE") || sql.includes("INSERT")) {
            wroteDb = true;
          }
          return { rows: [] };
        },
      };

      const job = await runBoundedDecoderReplay({
        from: 10,
        to: 10,
        decoderVersion: "1.0.0",
        dryRun: true,
        dbModule: mockDb,
        decodeFn: async () => ({ function: "fn", decoder_version: "1.0.0" }),
      });

      assert.equal(job.status, "completed");
      assert.equal(job.processedEvents, 1);
      assert.equal(wroteDb, false);
    });
  });
});
