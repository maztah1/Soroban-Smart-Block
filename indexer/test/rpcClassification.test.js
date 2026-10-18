import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
  classifyRpcError,
  RPC_ERROR_CLASSIFICATION,
  withRetry,
} from "../src/rpcRetry.js";

describe("RPC Failure Classification & Operator Routing (#1102)", () => {
  describe("classifyRpcError", () => {
    it("classifies rate limits and service unavailability as transient", () => {
      assert.equal(
        classifyRpcError({ status: 429 }).classification,
        RPC_ERROR_CLASSIFICATION.TRANSIENT,
      );
      assert.equal(
        classifyRpcError({ statusCode: 503 }).classification,
        RPC_ERROR_CLASSIFICATION.TRANSIENT,
      );
      assert.equal(
        classifyRpcError({ status: 502 }).classification,
        RPC_ERROR_CLASSIFICATION.TRANSIENT,
      );
      assert.equal(
        classifyRpcError({ status: 504 }).classification,
        RPC_ERROR_CLASSIFICATION.TRANSIENT,
      );
      assert.equal(classifyRpcError({ status: 429 }).isRetryable, true);
    });

    it("classifies transient network codes and messages as transient", () => {
      assert.equal(
        classifyRpcError({ code: "ECONNRESET" }).classification,
        RPC_ERROR_CLASSIFICATION.TRANSIENT,
      );
      assert.equal(
        classifyRpcError({ code: "ETIMEDOUT" }).classification,
        RPC_ERROR_CLASSIFICATION.TRANSIENT,
      );
      assert.equal(
        classifyRpcError({ message: "socket hang up" }).classification,
        RPC_ERROR_CLASSIFICATION.TRANSIENT,
      );
    });

    it("classifies client errors (400, 401, 403, 404) as permanent", () => {
      const err400 = classifyRpcError({ status: 400 });
      assert.equal(err400.classification, RPC_ERROR_CLASSIFICATION.PERMANENT);
      assert.equal(err400.isRetryable, false);

      assert.equal(
        classifyRpcError({ status: 401 }).classification,
        RPC_ERROR_CLASSIFICATION.PERMANENT,
      );
      assert.equal(
        classifyRpcError({ status: 403 }).classification,
        RPC_ERROR_CLASSIFICATION.PERMANENT,
      );
      assert.equal(
        classifyRpcError({ status: 404 }).classification,
        RPC_ERROR_CLASSIFICATION.PERMANENT,
      );
    });

    it("classifies JSON-RPC protocol error codes as permanent", () => {
      assert.equal(
        classifyRpcError({ jsonRpcCode: -32602 }).classification,
        RPC_ERROR_CLASSIFICATION.PERMANENT,
      );
      assert.equal(
        classifyRpcError({ error: { code: -32601 } }).classification,
        RPC_ERROR_CLASSIFICATION.PERMANENT,
      );
    });

    it("handles null, undefined, or empty errors as permanent", () => {
      assert.equal(classifyRpcError(null).classification, RPC_ERROR_CLASSIFICATION.PERMANENT);
      assert.equal(classifyRpcError({}).classification, RPC_ERROR_CLASSIFICATION.PERMANENT);
    });
  });

  describe("Capped Retries & Operator Routing in withRetry", () => {
    it("caps retries to 0 for permanent failures (immediate failure)", async () => {
      let callCount = 0;
      const fn = () => {
        callCount++;
        return Promise.reject(Object.assign(new Error("invalid params"), { status: 400 }));
      };

      await assert.rejects(() => withRetry(fn, { maxAttempts: 5, baseDelayMs: 10 }), /invalid params/);
      assert.equal(callCount, 1); // 0 retries, immediate failure
    });

    it("routes permanent failures to onPermanentFailure hook", async () => {
      let routedError = null;
      let routedClassification = null;

      const permanentErr = Object.assign(new Error("unauthorized request"), { status: 401 });
      const fn = () => Promise.reject(permanentErr);

      await assert.rejects(
        () =>
          withRetry(fn, {
            maxAttempts: 3,
            baseDelayMs: 10,
            onPermanentFailure: (err, classification) => {
              routedError = err;
              routedClassification = classification;
            },
          }),
        /unauthorized request/,
      );

      assert.equal(routedError, permanentErr);
      assert.equal(routedClassification.classification, RPC_ERROR_CLASSIFICATION.PERMANENT);
      assert.equal(routedClassification.reason, "http_401");
    });

    it("routes exhausted transient failures to onTransientExhausted hook", async () => {
      let routedExhausted = false;
      const transientErr = Object.assign(new Error("rate limit exceeded"), { status: 429 });
      const fn = () => Promise.reject(transientErr);

      await assert.rejects(
        () =>
          withRetry(fn, {
            maxAttempts: 2,
            baseDelayMs: 10,
            onTransientExhausted: () => {
              routedExhausted = true;
            },
          }),
        /rate limit exceeded/,
      );

      assert.equal(routedExhausted, true);
    });
  });
});
