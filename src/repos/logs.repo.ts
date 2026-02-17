import { pool } from "../db/pool";

export type LogLevel = "info" | "warn" | "error";

export class LogsRepo {
  async add(submissionId: string, level: LogLevel, message: string): Promise<void> {
    await pool.query(
      `
        INSERT INTO submission_logs (submission_id, level, message)
        VALUES ($1, $2, $3)
      `,
      [submissionId, level, message]
    );
  }
}
