import { logger } from "./logger.js";
import { withSpan } from "./tracing.js";

export const RPC_ERROR_CLASSIFICATION = Object.freeze({
  TRANSIENT: "transient",
  PERMANENT: "permanent",
});

/**
 * Classifies an RPC error as transient (retryable) or permanent (non-retryable).
 *
 * Transient: network timeouts, rate-limiting (429), gateway/service unavailable (502, 503, 504),
 * connection resets. These are retried with exponential backoff up to a capped limit.
 *
 * Permanent: bad requests (400), authentication failures (401, 403), resource not found (404),
 * unprocessable entity (422), JSON-RPC protocol/param errors (-32600, -32601, -32602, -32700),
 * invalid arguments, or schema mismatches. These immediately fail (retries capped to 0) and are
 * routed to operator workflows (DLQ / alerting).
 */
export function classifyRpcError(err) {
  if (!err) {
    return {
      classification: RPC_ERROR_CLASSIFICATION.PERMANENT,
      isRetryable: false,
      reason: "empty_error",
      status: null,
      code: null,
    };
  }

  const rawStatus = err?.response?.status ?? err?.status ?? err?.statusCode;
  const status = Number.isFinite(Number(rawStatus)) ? Number(rawStatus) : null;
  const code = String(err?.code ?? err?.error?.code ?? "");
  const message = String(err?.message ?? err?.error?.message ?? "");

  // 1. Transient classifications
  if (status === 429) {
    return { classification: RPC_ERROR_CLASSIFICATION.TRANSIENT, isRetryable: true, reason: "rate_limit", status, code };
  }
  if (status === 502 || status === 503 || status === 504) {
    return { classification: RPC_ERROR_CLASSIFICATION.TRANSIENT, isRetryable: true, reason: "service_unavailable", status, code };
  }
  if (["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(code)) {
    return { classification: RPC_ERROR_CLASSIFICATION.TRANSIENT, isRetryable: true, reason: "network_transient", status, code };
  }
  if (/timeout|rate\s*limit|too\s*many\s*requests|service\s*unavailable|econnrefused|econnreset|etimedout|socket\s*hang\s*up/i.test(message)) {
    return { classification: RPC_ERROR_CLASSIFICATION.TRANSIENT, isRetryable: true, reason: "transient_pattern", status, code };
  }

  // 2. Permanent classifications
  if (status !== null && status >= 400 && status < 500) {
    return { classification: RPC_ERROR_CLASSIFICATION.PERMANENT, isRetryable: false, reason: `http_${status}`, status, code };
  }
  const rpcCode = Number(err?.error?.code ?? err?.jsonRpcCode);
  if ([-32700, -32600, -32601, -32602].includes(rpcCode)) {
    return { classification: RPC_ERROR_CLASSIFICATION.PERMANENT, isRetryable: false, reason: "jsonrpc_invalid", status, code: String(rpcCode) };
  }
  if (/invalid\s*param|unknown\s*method|not\s*found|unauthorized|forbidden|unsupported|malformed|schema\s*error|bad\s*request/i.test(message)) {
    return { classification: RPC_ERROR_CLASSIFICATION.PERMANENT, isRetryable: false, reason: "permanent_pattern", status, code };
  }

  // Default: unclassified errors are classified as permanent so retries are capped
  return { classification: RPC_ERROR_CLASSIFICATION.PERMANENT, isRetryable: false, reason: "unclassified_permanent", status, code: code || null };
}

export function isRetryableError(err) {
  return classifyRpcError(err).isRetryable;
}

export async function withRetry(
  fn,
  {
    maxAttempts = 5,
    baseDelayMs = 100,
    onPermanentFailure = null,
    onTransientExhausted = null,
  } = {},
) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withSpan("rpc.call", fn, { "rpc.attempt": attempt });
    } catch (err) {
      lastError = err;
      const classification = classifyRpcError(err);
      err.rpcClassification = classification;

      if (!classification.isRetryable) {
        // PERMANENT failure: cap retries immediately (0 retries)
        logger.error(`[rpc-permanent] ${classification.reason}: ${err.message} — retries capped to 0`);
        if (typeof onPermanentFailure === "function") {
          try {
            await onPermanentFailure(err, classification);
          } catch (handlerErr) {
            logger.error(`[rpc-operator] onPermanentFailure handler failed: ${handlerErr.message}`);
          }
        }
        throw err;
      }

      if (attempt === maxAttempts) {
        logger.error(`[rpc-retry-exhausted] transient retries exhausted after ${maxAttempts} attempts: ${err.message}`);
        if (typeof onTransientExhausted === "function") {
          try {
            await onTransientExhausted(err, classification);
          } catch (handlerErr) {
            logger.error(`[rpc-operator] onTransientExhausted handler failed: ${handlerErr.message}`);
          }
        }
        throw err;
      }

      const delay = Math.pow(2, attempt) * baseDelayMs;
      logger.warn(`[rpc-retry] attempt ${attempt}/${maxAttempts} failed (${err.message}), retrying in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError;
}
