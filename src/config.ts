import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),
  CONTENT_MIN_LENGTH: z.coerce.number().int().positive().default(20),
  CONTENT_MAX_LENGTH: z.coerce.number().int().positive().default(50_000),
  LLM_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  URL_FETCH_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  URL_FETCH_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  WEBHOOK_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  BACKOFF_BASE_MS: z.coerce.number().int().positive().default(200),
  BACKOFF_MAX_MS: z.coerce.number().int().positive().default(5_000),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1_000)
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((issue) => issue.message).join("; ");
  throw new Error(`Invalid environment configuration: ${issues}`);
}

const env = parsed.data;

export const config = {
  nodeEnv: env.NODE_ENV,
  port: env.PORT,
  databaseUrl: env.DATABASE_URL,
  openAiApiKey: env.OPENAI_API_KEY,
  openAiModel: env.OPENAI_MODEL,
  contentMinLength: env.CONTENT_MIN_LENGTH,
  contentMaxLength: env.CONTENT_MAX_LENGTH,
  llmMaxAttempts: env.LLM_MAX_ATTEMPTS,
  llmTimeoutMs: env.LLM_TIMEOUT_MS,
  urlFetchTimeoutMs: env.URL_FETCH_TIMEOUT_MS,
  urlFetchMaxAttempts: env.URL_FETCH_MAX_ATTEMPTS,
  webhookMaxAttempts: env.WEBHOOK_MAX_ATTEMPTS,
  webhookTimeoutMs: env.WEBHOOK_TIMEOUT_MS,
  backoffBaseMs: env.BACKOFF_BASE_MS,
  backoffMaxMs: env.BACKOFF_MAX_MS,
  workerPollIntervalMs: env.WORKER_POLL_INTERVAL_MS
};

export const allowedDocumentTypeHints = ["policy", "id", "report", "other"] as const;
export type DocumentTypeHint = (typeof allowedDocumentTypeHints)[number];
