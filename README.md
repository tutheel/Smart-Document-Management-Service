# Smart Document Submission Service

Idempotent document submission API with asynchronous LLM-based extraction, schema validation, cache-by-fingerprint, and webhook callbacks with idempotent delivery retries.

## Tech Stack
- Node.js + TypeScript
- Express
- Postgres + `pg`
- `zod` for API validation
- `ajv` for LLM JSON schema validation
- OpenAI API (`OPENAI_API_KEY`, default model `gpt-5-nano`)
- Jest + supertest + nock

## Quickstart
1. Start Postgres:
```bash
docker compose up -d
```
2. Install dependencies:
```bash
npm install
```
3. Configure environment:
```bash
cp .env.example .env
```
4. Run migrations:
```bash
npm run db:migrate
```
5. Start API:
```bash
npm run dev
```
6. Start worker in another terminal:
```bash
npm run worker
```

## Scripts
- `npm run dev` - start API
- `npm run worker` - start background worker
- `npm run db:migrate` - run SQL migrations
- `npm test` - run tests

## API
### `POST /submissions`
- Required header: `Idempotency-Key`
- Body:
  - `submitter_id` (required)
  - `document_type_hint` (optional: `policy|id|report|other`)
  - `callback_url` (optional `http/https` URL)
  - exactly one of `content` or `url`
- Returns: `202 { submission_id, status }`

### `GET /submissions/:id`
- Returns status, attempts, extracted JSON (when available), issues, error message, fingerprint, and latest webhook delivery summary.

### `GET /health`
- Checks DB with `SELECT 1`
- Returns `{ ok: true }`

### `POST /webhooks/ack`
- Local helper endpoint to receive webhook payload and return `200`.

## Sample curl
```bash
curl -X POST http://localhost:3000/submissions \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-12345" \
  -d '{
    "submitter_id": "client-1",
    "document_type_hint": "report",
    "callback_url": "http://localhost:3000/webhooks/ack",
    "content": "Claimant Jane Doe reports loss on 2026-01-01, policy P-77821."
  }'
```

```bash
curl http://localhost:3000/submissions/<submission_id>
```

```bash
curl http://localhost:3000/health
```

## Architecture (ASCII)
```text
            +------------------+
Client ---> |  Express API     | -- INSERT queued --> submissions
            | /submissions      |
            +------------------+
                      |
                      | poll + claim (FOR UPDATE SKIP LOCKED)
                      v
            +------------------+
            | Worker           |
            | Processor        |
            +------------------+
              |      |      |
              |      |      +--> submission_logs (breadcrumbs)
              |      +--> llm_cache (fingerprint -> extracted_json)
              +--> OpenAI LLM (extract/repair, retries)
                      |
                      +--> update submissions (completed/failed)
                                |
                                +--> webhook_deliveries (Delivery-Id retries)
                                         |
                                         v
                                   callback_url
```

## Prompt(s)
Prompts are in `src/llm/prompts.ts`:
- Extraction prompt:
  - instructs strict JSON-only output
  - includes required field shape and constraints
  - includes one example valid JSON
- Repair prompt:
  - sends invalid output + validator errors
  - asks model to fix into valid schema-compliant JSON

## Idempotency Design
- API requires `Idempotency-Key`.
- DB enforces `UNIQUE (idempotency_key)`.
- Insert path uses:
  - `INSERT ... ON CONFLICT DO NOTHING`
  - then fetch existing row by key.
- Same key returns same `submission_id` and current status.
- This prevents duplicate rows and duplicate LLM processing.

## Worker Concurrency Safety
- Worker claims work using Postgres row locking:
  - `SELECT ... FOR UPDATE SKIP LOCKED` inside a transaction
  - then updates claimed row to `processing`.
- Multiple workers can run concurrently without processing same submission twice.

## Webhook Retry + Delivery-Id
- On final status (`completed` or `failed`) and when `callback_url` exists:
  - create `webhook_deliveries` row with one `delivery_id` UUID.
  - send header `Delivery-Id: <uuid>`.
  - retries reuse the same `delivery_id`.
- Retries on network error, `429`, and `5xx` with exponential backoff + jitter.
- Tracks `attempts`, `last_http_status`, `last_error`, final `status`.

## Schema + Validation Rules
- API validates inputs with `zod`.
- Worker validates model output with `Ajv` JSON Schema (`src/llm/schema.ts`).
- Additional strict date validator enforces real date and date-only format:
  - accepts `YYYY-MM-DD`
  - rejects invalid dates (e.g., `2023-02-29`)
  - rejects timestamps (e.g., `2026-01-01T00:00:00Z`)

## Caching
- Worker computes `sha256(content)` fingerprint.
- If `llm_cache` has fingerprint, it reuses cached `extracted_json` and skips LLM call.

## Observability
- Breadcrumbs in `submission_logs`:
  - job claim
  - URL fetch
  - fingerprint
  - cache hit/miss
  - LLM attempts/repair outcomes
  - validation failures
  - webhook attempts/outcomes
- Console logging for worker lifecycle/errors.

## Security Notes
- No secrets committed.
- `.env.example` documents needed env vars.
- URL and callback URL constrained to `http/https`.
- Input length limits prevent oversized payload abuse.
- Webhook body is JSON with minimal final-result fields.

## Scaling Notes
- Horizontal worker scaling supported via DB row locking.
- Add queueing system (SQS/Rabbit/Kafka) for higher throughput if needed.
- Add partitioning/index tuning for very large `submissions` and `submission_logs`.
- Add rate limits and auth/JWT/API keys on API endpoints.

## Failure Modes
- LLM timeout/invalid JSON/schema mismatch: retries + repair; if exhausted -> `failed`.
- URL fetch timeout/errors: retries; if exhausted -> `failed`.
- Webhook transient failures: retries then mark delivery `failed`.
- DB unavailable: API `/health` fails and worker loop logs errors.

## Running Tests
```bash
npm test
```

Tests include:
- Idempotency duplicate submit behavior.
- LLM invalid JSON then repair success flow.
- Strict date validator boundary cases.
- Webhook retry flow with `nock` (`500`, `429`, then `200`).

## Design Tradeoffs
- Chose raw SQL + lightweight repos over ORM for control and lower overhead.
- Used polling worker for simplicity and local setup speed.
- Used DB-centric idempotency and locking for correctness without external queue infra.

## Known Limitations
- No authentication/authorization layer.
- No dead-letter queue; failed jobs remain in `failed` state only.
- No metrics backend integration (Prometheus/OpenTelemetry) yet.
- API does not checksum URL content before storing; worker computes fingerprint later.

## What I'd Improve With More Time
- Add auth + per-client quotas/rate limiting.
- Add structured logger + request correlation IDs + metrics dashboards.
- Add deterministic retry policies per failure type and circuit breaker around callbacks.
- Add migration rollback tooling and zero-downtime migration strategy docs.

## What Broke
- In test environment, Node native `fetch` and `nock` interception can mismatch; tests use `node-fetch` shim to keep `nock` HTTP mocking reliable.

## What Learned
- Keeping idempotency and async processing state in Postgres gives straightforward correctness guarantees.
- A mandatory repair pass significantly improves completion rate after malformed LLM output.
- Delivery id reuse is critical for downstream webhook deduplication.
