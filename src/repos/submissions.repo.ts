import type { PoolClient } from "pg";
import { pool } from "../db/pool";

export type SubmissionStatus = "queued" | "processing" | "completed" | "failed";

export interface SubmissionRecord {
  submissionId: string;
  idempotencyKey: string;
  submitterId: string;
  documentTypeHint: "policy" | "id" | "report" | "other" | null;
  callbackUrl: string | null;
  content: string | null;
  contentUrl: string | null;
  status: SubmissionStatus;
  extractedJson: unknown | null;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
  processingAttempts: number;
  fingerprint: string | null;
}

export interface SubmissionWebhookSummary {
  status: "pending" | "delivered" | "failed";
  attempts: number;
  lastHttpStatus: number | null;
}

export interface SubmissionDetail extends SubmissionRecord {
  webhookDelivery: SubmissionWebhookSummary | null;
}

export interface CreateSubmissionParams {
  idempotencyKey: string;
  submitterId: string;
  documentTypeHint: "policy" | "id" | "report" | "other" | undefined;
  callbackUrl: string | undefined;
  content: string | undefined;
  contentUrl: string | undefined;
}

function mapSubmissionRow(row: Record<string, unknown>): SubmissionRecord {
  return {
    submissionId: String(row.submission_id),
    idempotencyKey: String(row.idempotency_key),
    submitterId: String(row.submitter_id),
    documentTypeHint: (row.document_type_hint as SubmissionRecord["documentTypeHint"]) ?? null,
    callbackUrl: (row.callback_url as string | null) ?? null,
    content: (row.content as string | null) ?? null,
    contentUrl: (row.content_url as string | null) ?? null,
    status: row.status as SubmissionStatus,
    extractedJson: (row.extracted_json as unknown) ?? null,
    errorMessage: (row.error_message as string | null) ?? null,
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
    processingAttempts: Number(row.processing_attempts),
    fingerprint: (row.fingerprint as string | null) ?? null
  };
}

export class SubmissionsRepo {
  async createOrGetSubmission(params: CreateSubmissionParams): Promise<SubmissionRecord> {
    const result = await pool.query(
      `
        WITH inserted AS (
          INSERT INTO submissions (
            idempotency_key,
            submitter_id,
            document_type_hint,
            callback_url,
            content,
            content_url,
            status
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'queued')
          ON CONFLICT (idempotency_key) DO NOTHING
          RETURNING *
        )
        SELECT * FROM inserted
        UNION ALL
        SELECT * FROM submissions WHERE idempotency_key = $1
        LIMIT 1
      `,
      [
        params.idempotencyKey,
        params.submitterId,
        params.documentTypeHint ?? null,
        params.callbackUrl ?? null,
        params.content ?? null,
        params.contentUrl ?? null
      ]
    );

    if (!result.rows[0]) {
      throw new Error("Failed to insert or fetch submission");
    }

    return mapSubmissionRow(result.rows[0] as Record<string, unknown>);
  }

  async getById(submissionId: string): Promise<SubmissionRecord | null> {
    const result = await pool.query("SELECT * FROM submissions WHERE submission_id = $1", [
      submissionId
    ]);
    if (!result.rows[0]) {
      return null;
    }
    return mapSubmissionRow(result.rows[0] as Record<string, unknown>);
  }

  async getByIdWithWebhookSummary(submissionId: string): Promise<SubmissionDetail | null> {
    const result = await pool.query(
      `
        SELECT
          s.*,
          wd.status AS webhook_status,
          wd.attempts AS webhook_attempts,
          wd.last_http_status AS webhook_last_http_status
        FROM submissions s
        LEFT JOIN LATERAL (
          SELECT status, attempts, last_http_status
          FROM webhook_deliveries
          WHERE submission_id = s.submission_id
          ORDER BY created_at DESC
          LIMIT 1
        ) wd ON true
        WHERE s.submission_id = $1
      `,
      [submissionId]
    );

    if (!result.rows[0]) {
      return null;
    }

    const row = result.rows[0] as Record<string, unknown>;
    const submission = mapSubmissionRow(row);

    const webhookDelivery =
      row.webhook_status === null || row.webhook_status === undefined
        ? null
        : {
            status: row.webhook_status as SubmissionWebhookSummary["status"],
            attempts: Number(row.webhook_attempts),
            lastHttpStatus: (row.webhook_last_http_status as number | null) ?? null
          };

    return {
      ...submission,
      webhookDelivery
    };
  }

  async claimNextQueuedSubmission(): Promise<SubmissionRecord | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `
          WITH next_submission AS (
            SELECT submission_id
            FROM submissions
            WHERE status = 'queued'
            ORDER BY created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
          )
          UPDATE submissions s
          SET status = 'processing'
          FROM next_submission
          WHERE s.submission_id = next_submission.submission_id
          RETURNING s.*
        `
      );
      await client.query("COMMIT");

      if (!result.rows[0]) {
        return null;
      }
      return mapSubmissionRow(result.rows[0] as Record<string, unknown>);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async incrementProcessingAttempts(submissionId: string): Promise<void> {
    await pool.query(
      `
        UPDATE submissions
        SET processing_attempts = processing_attempts + 1
        WHERE submission_id = $1
      `,
      [submissionId]
    );
  }

  async updateFingerprint(submissionId: string, fingerprint: string): Promise<void> {
    await pool.query(
      "UPDATE submissions SET fingerprint = $2 WHERE submission_id = $1",
      [submissionId, fingerprint]
    );
  }

  async markCompleted(submissionId: string, extractedJson: unknown): Promise<void> {
    await pool.query(
      `
        UPDATE submissions
        SET status = 'completed',
            extracted_json = $2,
            error_message = NULL
        WHERE submission_id = $1
      `,
      [submissionId, extractedJson]
    );
  }

  async markFailed(submissionId: string, errorMessage: string): Promise<void> {
    await pool.query(
      `
        UPDATE submissions
        SET status = 'failed',
            error_message = $2
        WHERE submission_id = $1
      `,
      [submissionId, errorMessage]
    );
  }

  async withClient<T>(handler: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      return await handler(client);
    } finally {
      client.release();
    }
  }
}
