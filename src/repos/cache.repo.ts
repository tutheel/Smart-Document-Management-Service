import { pool } from "../db/pool";

export interface CacheRecord {
  fingerprint: string;
  extractedJson: unknown;
  createdAt: Date;
}

function mapCacheRow(row: Record<string, unknown>): CacheRecord {
  return {
    fingerprint: String(row.fingerprint),
    extractedJson: row.extracted_json as unknown,
    createdAt: new Date(String(row.created_at))
  };
}

export class CacheRepo {
  async getByFingerprint(fingerprint: string): Promise<CacheRecord | null> {
    const result = await pool.query("SELECT * FROM llm_cache WHERE fingerprint = $1", [
      fingerprint
    ]);
    if (!result.rows[0]) {
      return null;
    }
    return mapCacheRow(result.rows[0] as Record<string, unknown>);
  }

  async upsert(fingerprint: string, extractedJson: unknown): Promise<void> {
    await pool.query(
      `
        INSERT INTO llm_cache (fingerprint, extracted_json)
        VALUES ($1, $2)
        ON CONFLICT (fingerprint) DO UPDATE
        SET extracted_json = EXCLUDED.extracted_json
      `,
      [fingerprint, extractedJson]
    );
  }
}
