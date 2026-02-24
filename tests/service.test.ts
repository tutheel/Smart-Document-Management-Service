process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/smart_docs";
process.env.BACKOFF_BASE_MS = process.env.BACKOFF_BASE_MS ?? "1";
process.env.BACKOFF_MAX_MS = process.env.BACKOFF_MAX_MS ?? "5";
process.env.URL_FETCH_TIMEOUT_MS = process.env.URL_FETCH_TIMEOUT_MS ?? "1500";
process.env.WEBHOOK_TIMEOUT_MS = process.env.WEBHOOK_TIMEOUT_MS ?? "1500";

import fetch from "node-fetch";
import nock from "nock";
import request from "supertest";
import { createApp } from "../src/app";
import { runMigrations } from "../src/db/migrate";
import { pool } from "../src/db/pool";
import type { LlmProvider } from "../src/llm/llm.types";
import { CacheRepo } from "../src/repos/cache.repo";
import { LogsRepo } from "../src/repos/logs.repo";
import { SubmissionsRepo } from "../src/repos/submissions.repo";
import { WebhookRepo } from "../src/repos/webhook.repo";
import { FetchService } from "../src/services/fetch.service";
import { Processor } from "../src/services/processor";
import { WebhookService } from "../src/services/webhook.service";
import { isStrictIsoDate } from "../src/utils/date";

(global as unknown as { fetch: typeof fetch }).fetch = fetch;

class MockLlmProvider implements LlmProvider {
  private index = 0;

  constructor(private readonly outputs: string[]) {}

  async generate(_prompt: string): Promise<string> {
    const value = this.outputs[this.index] ?? this.outputs[this.outputs.length - 1];
    this.index += 1;
    return value;
  }
}

const app = createApp();
const submissionsRepo = new SubmissionsRepo();
const cacheRepo = new CacheRepo();
const logsRepo = new LogsRepo();
const webhookRepo = new WebhookRepo();

async function truncateTables(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE webhook_deliveries, submission_logs, submissions, llm_cache
    RESTART IDENTITY CASCADE
  `);
}

beforeAll(async () => {
  await runMigrations();
  await truncateTables();
});

beforeEach(async () => {
  await truncateTables();
  nock.cleanAll();
});

afterAll(async () => {
  nock.cleanAll();
  await pool.end();
});

describe("POST /submissions idempotency", () => {
  test("POST twice with the same Idempotency-Key returns same submission id and keeps one row", async () => {
    const payload = {
      submitter_id: "client-123",
      document_type_hint: "policy",
      content: "This document has enough content to pass min length validation."
    };

    const key = "idem-key-abc";

    const first = await request(app).post("/submissions").set("Idempotency-Key", key).send(payload);
    const second = await request(app)
      .post("/submissions")
      .set("Idempotency-Key", key)
      .send(payload);

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(first.body.submission_id).toBe(second.body.submission_id);

    const rowCount = await pool.query(
      "SELECT COUNT(*)::int AS count FROM submissions WHERE idempotency_key = $1",
      [key]
    );
    expect(rowCount.rows[0].count).toBe(1);
  });
});

describe("worker JSON validation + repair flow", () => {
  test("invalid JSON first, repaired valid JSON second, submission completes with attempts tracked", async () => {
    const submission = await submissionsRepo.createOrGetSubmission({
      idempotencyKey: "worker-repair-test-key",
      submitterId: "submitter-1",
      documentTypeHint: "report",
      callbackUrl: undefined,
      content: undefined,
      contentUrl: "http://docs.test/input.txt"
    });

    nock("http://docs.test").get("/input.txt").reply(200, "Claimant John Doe reported loss date 2026-01-01.");

    const invalidJson = "this is not json";
    const validJson = JSON.stringify({
      policy_number: "P-123",
      claimant_name: "John Doe",
      date_of_loss: "2026-01-01",
      document_type: "report",
      issues: ["none"],
      confidence: {
        policy_number: 0.71,
        claimant_name: 0.83,
        date_of_loss: 0.9,
        document_type: 0.88
      }
    });
    const llmProvider = new MockLlmProvider([invalidJson, validJson]);

    const processor = new Processor(
      submissionsRepo,
      cacheRepo,
      logsRepo,
      new FetchService(),
      llmProvider,
      new WebhookService(webhookRepo, logsRepo)
    );

    const claimed = await submissionsRepo.claimNextQueuedSubmission();
    expect(claimed?.submissionId).toBe(submission.submissionId);

    await processor.processSubmission(claimed!);

    const stored = await submissionsRepo.getById(submission.submissionId);
    expect(stored?.status).toBe("completed");
    expect(stored?.processingAttempts).toBe(2);
    expect((stored?.extractedJson as { document_type?: string } | null)?.document_type).toBe(
      "report"
    );
    expect(nock.isDone()).toBe(true);
  });
});

describe("strict date validator", () => {
  test("valid dates: start/end of year, leap year, 30-day month", () => {
    expect(isStrictIsoDate("2026-01-01")).toBe(true);   // start of year
    expect(isStrictIsoDate("2026-12-31")).toBe(true);   // end of year
    expect(isStrictIsoDate("2024-02-29")).toBe(true);   // leap year Feb 29
    expect(isStrictIsoDate("2026-04-30")).toBe(true);   // April has 30 days
    expect(isStrictIsoDate("2026-02-28")).toBe(true);   // Feb 28 on non-leap year
  });

  test("invalid dates: non-leap Feb 29, 31st on 30-day month, out-of-range month", () => {
    expect(isStrictIsoDate("2023-02-29")).toBe(false);  // 2023 not a leap year
    expect(isStrictIsoDate("2026-04-31")).toBe(false);  // April has only 30 days
    expect(isStrictIsoDate("2026-00-01")).toBe(false);  // month 0 does not exist
    expect(isStrictIsoDate("2026-13-01")).toBe(false);  // month 13 does not exist
  });

  test("invalid formats: timestamp, partial date, wrong separator", () => {
    expect(isStrictIsoDate("2026-01-01T00:00:00Z")).toBe(false); // timestamp rejected
    expect(isStrictIsoDate("2026-01")).toBe(false);              // partial date
    expect(isStrictIsoDate("01/01/2026")).toBe(false);           // wrong format
  });
});

describe("webhook retry flow", () => {
  test("retries on 500/429 and succeeds while reusing the same Delivery-Id", async () => {
    const created = await submissionsRepo.createOrGetSubmission({
      idempotencyKey: "webhook-retry-key",
      submitterId: "submitter-2",
      documentTypeHint: "other",
      callbackUrl: "http://callback.test/hook",
      content: "Enough content for worker independent webhook delivery testing.",
      contentUrl: undefined
    });

    await submissionsRepo.markCompleted(created.submissionId, {
      policy_number: null,
      claimant_name: "Jane Doe",
      date_of_loss: "2026-12-31",
      document_type: "other",
      issues: ["manual review"],
      confidence: {
        policy_number: 0.1,
        claimant_name: 0.75,
        date_of_loss: 0.65,
        document_type: 0.91
      }
    });

    const finalSubmission = await submissionsRepo.getById(created.submissionId);
    expect(finalSubmission).not.toBeNull();

    let callCount = 0;
    let firstDeliveryId: string | undefined;

    nock("http://callback.test")
      .post("/hook")
      .times(3)
      .reply(function replyWebhook() {
        const headerValue = this.req.headers["delivery-id"];
        const deliveryId = Array.isArray(headerValue) ? headerValue[0] : headerValue;

        if (!firstDeliveryId) {
          firstDeliveryId = String(deliveryId);
        } else if (firstDeliveryId !== String(deliveryId)) {
          return [500, { error: "delivery id changed across retries" }];
        }

        callCount += 1;
        if (callCount === 1) {
          return [500, { ok: false }];
        }
        if (callCount === 2) {
          return [429, { ok: false }];
        }
        return [200, { ok: true }];
      });

    const webhookService = new WebhookService(webhookRepo, logsRepo);
    await webhookService.deliverFinalResult(finalSubmission!);

    const latest = await webhookRepo.getLatestForSubmission(created.submissionId);
    expect(latest?.status).toBe("delivered");
    expect(latest?.attempts).toBe(3);
    expect(latest?.lastHttpStatus).toBe(200);
    expect(firstDeliveryId).toBeTruthy();
    expect(nock.isDone()).toBe(true);
  });
});
