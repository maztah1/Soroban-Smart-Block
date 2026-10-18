import crypto from "crypto";
import { logger } from "../logger.js";
import { db } from "../db.js";
import { decode } from "../decoder.js";
import { parseDecoderTag } from "../decoderVersions.js";

export const MAX_REPLAY_WINDOW_LEDGERS = 1000;

// Active replay jobs cache (jobId -> jobStatus)
const _replayJobs = new Map();

function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function rawEventFromRow(row) {
  const topics = parseJson(row.raw_topics, []);
  const value = parseJson(row.raw_data, null);
  return {
    contractId: row.contract_id,
    topic: Array.isArray(topics) ? topics : [],
    value,
    ledger: Number(row.ledger),
    txHash: row.tx_hash,
  };
}

export function validateReplayRange(from, to) {
  if (from == null || to == null) {
    throw new Error("Invalid ledger range: from and to are required");
  }
  const fromNum = Number(from);
  const toNum = Number(to);
  if (!Number.isInteger(fromNum) || !Number.isInteger(toNum) || fromNum < 0 || toNum < 0) {
    throw new Error("Invalid ledger range: from and to must be non-negative integers");
  }
  if (fromNum > toNum) {
    throw new Error(`Invalid ledger range: from (${fromNum}) cannot be greater than to (${toNum})`);
  }
  const windowSize = toNum - fromNum + 1;
  if (windowSize > MAX_REPLAY_WINDOW_LEDGERS) {
    throw new Error(
      `Replay window of ${windowSize} ledgers exceeds maximum allowed limit of ${MAX_REPLAY_WINDOW_LEDGERS} ledgers`,
    );
  }
  return { from: fromNum, to: toNum, windowSize };
}

export function validateDecoderVersion(version) {
  if (!version || typeof version !== "string") {
    throw new Error("Invalid decoder version: version string is required");
  }
  const trimmed = version.trim();
  // Valid formats: "1.0.0" or "decoder_name@1.0.0"
  const isSemver = /^\d+\.\d+\.\d+$/.test(trimmed);
  const isTagged = parseDecoderTag(trimmed) !== null;
  if (!isSemver && !isTagged) {
    throw new Error(`Invalid decoder version format: '${trimmed}'. Expected semver (e.g. 1.0.0) or tag (e.g. native-sac@1.0.0)`);
  }
  return trimmed;
}

export function getReplayJob(jobId) {
  return _replayJobs.get(jobId) || null;
}

export function listReplayJobs() {
  return Array.from(_replayJobs.values());
}

export async function runBoundedDecoderReplay({
  from,
  to,
  decoderVersion,
  dryRun = false,
  dbModule = db,
  decodeFn = decode,
} = {}) {
  const { from: fromNum, to: toNum, windowSize } = validateReplayRange(from, to);
  const pinnedVersion = validateDecoderVersion(decoderVersion);

  const jobId = crypto.randomUUID();
  const job = {
    jobId,
    status: "running",
    from: fromNum,
    to: toNum,
    windowSize,
    decoderVersion: pinnedVersion,
    dryRun: Boolean(dryRun),
    totalEvents: 0,
    processedEvents: 0,
    duplicatesPrevented: 0,
    currentLedger: fromNum,
    startedAt: new Date().toISOString(),
    completedAt: null,
    error: null,
  };
  _replayJobs.set(jobId, job);

  try {
    const { rows } = await dbModule.query(
      `SELECT seq, ledger, tx_hash, contract_id, raw_topics, raw_data, decoder_version, function, description
       FROM events
       WHERE ledger >= $1 AND ledger <= $2
       ORDER BY seq ASC`,
      [fromNum, toNum],
    );

    job.totalEvents = rows.length;

    for (const row of rows) {
      job.currentLedger = Number(row.ledger);

      // Duplicate protection: if the row is already tagged with this pinned version,
      // skip reprocessing to protect against duplicate writes.
      if (row.decoder_version === pinnedVersion) {
        job.duplicatesPrevented++;
        continue;
      }

      const rawEvent = rawEventFromRow(row);
      const decoded = await decodeFn(rawEvent, { pinnedVersion });
      const newVersion = decoded.decoder_version || pinnedVersion;

      if (!dryRun) {
        // Archive previous decoded output into decoded_history for audit
        // and idempotency check (check if already archived to avoid duplicate history rows).
        const historyCheck = await dbModule.query(
          `SELECT 1 FROM decoded_history WHERE event_seq = $1 AND decoder_version = $2 LIMIT 1`,
          [row.seq, row.decoder_version || "initial"],
        ).catch(() => ({ rows: [] }));

        if (historyCheck.rows.length === 0) {
          await dbModule.query(
            `INSERT INTO decoded_history (event_seq, decoder_version, function, description, raw_topics, raw_data, replaced_at)
             VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
            [
              row.seq,
              row.decoder_version || "initial",
              row.function,
              row.description,
              row.raw_topics ? JSON.stringify(parseJson(row.raw_topics, [])) : null,
              row.raw_data ? String(row.raw_data) : null,
            ],
          ).catch((e) => logger.warn(`[replay] failed to archive decoded_history for seq ${row.seq}: ${e.message}`));
        }

        // In-place update prevents duplicate event rows (unique constraint / seq PK preserved)
        await dbModule.query(
          `UPDATE events
           SET decoder_version = $2,
               function = $3,
               description = $4,
               topic = $5,
               value = $6
           WHERE seq = $1`,
          [
            row.seq,
            newVersion,
            decoded.function || null,
            decoded.description || null,
            JSON.stringify(decoded.topic ?? []),
            decoded.value != null ? JSON.stringify(decoded.value) : null,
          ],
        );
      }

      job.processedEvents++;
    }

    job.status = "completed";
    job.completedAt = new Date().toISOString();
    return job;
  } catch (err) {
    job.status = "failed";
    job.error = err.message;
    job.completedAt = new Date().toISOString();
    throw err;
  }
}
