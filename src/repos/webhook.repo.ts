import { randomUUID } from "crypto";
import { pool } from "../db/pool";

export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

export interface WebhookDeliveryRecord {
  deliveryId: string;
  submissionId: string;
  callbackUrl: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  lastHttpStatus: number | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function mapRow(row: Record<string, unknown>): WebhookDeliveryRecord {
  return {
    deliveryId: String(row.delivery_id),
    submissionId: String(row.submission_id),
    callbackUrl: String(row.callback_url),
    status: row.status as WebhookDeliveryStatus,
    attempts: Number(row.attempts),
    lastHttpStatus: (row.last_http_status as number | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at))
  };
}

export class WebhookRepo {
  async createDelivery(submissionId: string, callbackUrl: string): Promise<WebhookDeliveryRecord> {
    const deliveryId = randomUUID();
    const result = await pool.query(
      `
        INSERT INTO webhook_deliveries (
          delivery_id,
          submission_id,
          callback_url,
          status,
          attempts
        )
        VALUES ($1, $2, $3, 'pending', 0)
        RETURNING *
      `,
      [deliveryId, submissionId, callbackUrl]
    );
    return mapRow(result.rows[0] as Record<string, unknown>);
  }

  async updateAttempt(
    deliveryId: string,
    attempts: number,
    statusCode: number | null,
    errorMessage: string | null
  ): Promise<void> {
    await pool.query(
      `
        UPDATE webhook_deliveries
        SET attempts = $2,
            last_http_status = $3,
            last_error = $4
        WHERE delivery_id = $1
      `,
      [deliveryId, attempts, statusCode, errorMessage]
    );
  }

  async markDelivered(deliveryId: string, attempts: number, statusCode: number): Promise<void> {
    await pool.query(
      `
        UPDATE webhook_deliveries
        SET status = 'delivered',
            attempts = $2,
            last_http_status = $3,
            last_error = NULL
        WHERE delivery_id = $1
      `,
      [deliveryId, attempts, statusCode]
    );
  }

  async markFailed(
    deliveryId: string,
    attempts: number,
    statusCode: number | null,
    errorMessage: string
  ): Promise<void> {
    await pool.query(
      `
        UPDATE webhook_deliveries
        SET status = 'failed',
            attempts = $2,
            last_http_status = $3,
            last_error = $4
        WHERE delivery_id = $1
      `,
      [deliveryId, attempts, statusCode, errorMessage]
    );
  }

  async getLatestForSubmission(submissionId: string): Promise<WebhookDeliveryRecord | null> {
    const result = await pool.query(
      `
        SELECT *
        FROM webhook_deliveries
        WHERE submission_id = $1
        ORDER BY created_at DESC
        LIMIT 1
      `,
      [submissionId]
    );

    if (!result.rows[0]) {
      return null;
    }

    return mapRow(result.rows[0] as Record<string, unknown>);
  }
}
