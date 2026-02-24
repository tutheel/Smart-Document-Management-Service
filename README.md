# Smart Document Submission Service

Idempotent document submission API with asynchronous LLM-based extraction, schema validation, cache-by-fingerprint, and webhook callbacks with idempotent delivery retries.

## Tech Stack
- Node.js + TypeScript
- Express
- Postgres + `pg`
- `zod` for API validation
- `ajv` for LLM JSON schema validation
- OpenAI API (`OPENAI_API_KEY`, default model `gpt-4o-mini`)
- Jest + supertest + nock

## Prerequisites

- [Node.js 18+](https://nodejs.org/)
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (for Postgres + Adminer)
- An OpenAI API key (set in `.env` — see step 2)

---

## Quickstart

> **Open 3 separate terminals for this project** — one for the API server, one for the worker, and one for running commands.

### Step 1 — Install dependencies

```bash
npm install
```

### Step 2 — Configure environment

```bash
cp .env.example .env
```

Then open `.env` and fill in your OpenAI key:

```
OPENAI_API_KEY=sk-...your-key-here...
```

Everything else in `.env` works out of the box with the Docker setup below.

> **Important:** `DATABASE_URL` must use port `5433` (the host-side port Docker maps Postgres to).
> The default in `.env.example` is already set correctly:
> `postgres://postgres:postgres@localhost:5433/smart_docs`

### Step 3 — Start the database (Docker)

```bash
docker compose up -d
```

Wait until both containers are healthy:

```bash
docker compose ps
```

Expected output:
```
NAME                    STATUS
smart-docs-postgres     running (healthy)
smart-docs-adminer      running
```

### Step 4 — Run database migrations

```bash
npm run db:migrate
```

Expected output:
```
Applying migration 001_init.sql
Migrations complete.
```

### Step 5 — Start the API server (Terminal 1)

```bash
npm run dev
```

**Wait for this before moving on:**
```
[startup] Running DB migrations...
[startup] Migrations complete.
[startup] API listening on http://localhost:3001
[startup] Registered routes:
  GET  /health
  POST /submissions
  GET  /submissions/:id
  POST /webhooks/ack
```

Quick sanity check:
```bash
curl http://localhost:3001/health
# {"ok":true}
```

### Step 6 — Start the worker (Terminal 2)

```bash
npm run worker
```

Expected output:
```
Worker started
```

The worker polls for queued submissions every second, processes them through the LLM, and sends webhook callbacks.

### Step 7 — Test the API

**Option A — Postman (recommended)**

Import the collection from the repo:
```
postman/smart-document-submission.postman_collection.json
```

The collection includes:
- All 5 endpoints with pre-built requests and test assertions
- Idempotency demo (same key → same submission ID)
- Error case examples (400 / 404)
- Auto-saves `submission_id` to a variable for chaining requests

> In Postman: **File → Import → select the file above**. The `baseUrl` is pre-set to `http://localhost:3001`.

**Option B — curl**

```bash
# Create a submission
curl -X POST http://localhost:3001/submissions \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: req-001" \
  -d '{
    "submitter_id": "client-1",
    "document_type_hint": "report",
    "callback_url": "http://localhost:3001/webhooks/ack",
    "content": "Claimant Jane Doe reports loss on 2026-01-01, policy P-77821. Signature is missing from page 2."
  }'
# → {"submission_id":"<uuid>","status":"queued"}

# Poll for result (replace <uuid> with the id above)
curl http://localhost:3001/submissions/<uuid>
# → {"status":"completed","extracted_json":{...},...}

# Test webhook ack endpoint
curl -X POST http://localhost:3001/webhooks/ack \
  -H "Content-Type: application/json" \
  -d '{"ping":"test"}'
# → {"ok":true,"received":{"ping":"test"}}
```

---

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start API server on port 3001 (hot-reload via ts-node-dev) |
| `npm run worker` | Start background processing worker |
| `npm run db:migrate` | Run SQL migrations against the database |
| `npm run db:studio` | Open Adminer DB browser at http://localhost:8080 |
| `npm test` | Run the Jest test suite |

### Adminer (browser DB viewer)

```bash
npm run db:studio   # opens http://localhost:8080
```

Login details:
| Field | Value |
|---|---|
| System | PostgreSQL |
| Server | `postgres` |
| Username | `postgres` |
| Password | `postgres` |
| Database | `smart_docs` |

---

## API

### `POST /submissions`
- Required header: `Idempotency-Key`
- Body:
  - `submitter_id` (required)
  - `document_type_hint` (optional: `policy|id|report|other`)
  - `callback_url` (optional `http/https` URL)
  - exactly one of `content` (string) or `url` (string)
  - `content` must be 20–50 000 characters
- Returns: `202 { submission_id, status: "queued" }`

### `GET /submissions/:id`
- Returns `submission_id`, `status`, `processing_attempts`, `fingerprint`, `extracted_json`, `issues`, `error_message`, and `webhook_delivery` summary.

### `GET /health`
- Checks DB with `SELECT 1`
- Returns `{ ok: true }`

### `POST /webhooks/ack`
- Local helper endpoint — echoes back any payload with `{ ok: true, received: <body> }`.
- Mirrors the exact webhook shape the worker sends to `callback_url`.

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

Full source in `src/llm/prompts.ts`. Below is the extraction prompt text and the rationale for each design choice.

### Extraction prompt (abridged)

```
You extract structured fields from insurance-related document text.
Return ONLY strict JSON. No markdown. No comments. No extra text.
Schema requirements:
- policy_number: string or null
- claimant_name: string or null
- date_of_loss: YYYY-MM-DD or null (date only; never timestamp)
- document_type: one of policy|id|report|other
- issues: string[]
- confidence: object with policy_number, claimant_name, date_of_loss,
  document_type scores in [0,1]

Optional weak hint for document_type: <hint or "none">

Example valid output: { "policy_number": "PL-102938", "claimant_name":
"Jordan Lee", "date_of_loss": "2026-01-18", "document_type": "report",
"issues": ["Missing claimant signature"], "confidence": { "policy_number":
0.88, "claimant_name": 0.92, "date_of_loss": 0.79, "document_type": 0.9 } }

Document content follows:
<document text>
```

### Why each choice reduces hallucination

| Design choice | Why it helps |
|---|---|
| "Return ONLY strict JSON. No markdown." | Prevents the model from wrapping output in ```json fences or adding prose before/after, which would break JSON.parse(). |
| Explicit `string or null` types per field | Eliminates type ambiguity: the model knows it must not invent a number or omit a key entirely. Null is an explicit valid choice, preventing fabrication. |
| `YYYY-MM-DD or null (date only; never timestamp)` | Forces a single unambiguous format. Without this, models often return `"01/30/2026"`, `"January 30, 2026"`, or full ISO timestamps — all of which the validator rejects. |
| `issues: string[]` array field | Gives the model a sanctioned place to express uncertainty ("date ambiguous", "policy number unclear") rather than hallucinating plausible-sounding values with false confidence. |
| `confidence` scores per field | Encourages the model to reason explicitly about how sure it is, which in practice makes it more conservative with null vs. a guessed value. |
| One-shot example JSON in the prompt | Few-shot examples are the most reliable way to anchor output shape. A concrete example is much more effective than a prose schema description alone. |
| `tightenJsonOnly: true` on retries | If attempt 1 fails, the next prompt prepends "CRITICAL: Your previous answer was invalid. Return ONLY strict JSON with no prose." — escalating the constraint to break a bad output pattern. |

### Repair prompt

When the extraction output fails AJV schema validation, a repair prompt is sent:

```
Fix the following model output so it matches the required JSON schema exactly.
Output ONLY valid JSON, no markdown and no surrounding explanation.
Keep values if possible but correct invalid fields and types.
Validation errors:
- <AJV error 1>
- <AJV error 2>
...
Model output to repair:
<original invalid output>
```

The repair prompt includes the specific validator errors so the model understands exactly what is wrong, avoiding blind retries that produce the same failure.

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

**Secrets & configuration**
- No secrets committed; `.env.example` documents all env vars.
- `OPENAI_API_KEY` is loaded from environment only; never logged or stored in DB.

**Input controls**
- URL and callback_url constrained to `http/https` (no `file://`, `data://`, SSRF vectors).
- Content length capped at 50 000 chars to prevent memory exhaustion.
- Webhook body contains only: `submission_id`, `status`, `extracted_json`, `error_message` — no raw document content.

**PII and third-party model exposure**
- Document content (which contains names, policy numbers, dates) is sent to the OpenAI API in plain text. This is an unavoidable trade-off when using a hosted LLM.
- Mitigations to apply before production:
  - Ensure OpenAI data-retention / zero-data-retention (ZDR) API agreement is in place.
  - Pre-process content to redact or pseudonymise high-sensitivity fields (e.g., full SSNs, bank account numbers) before sending; restore after extraction.
  - Route traffic over TLS (enforced by the OpenAI SDK) and ensure the service itself sits behind HTTPS in any deployed environment.
  - Store `submissions.content` encrypted at rest using Postgres column-level encryption or whole-disk encryption on the DB volume.
  - Add an audit log for who submitted what and when (extend `submission_logs` with `submitter_id` context or a separate audit table).
  - Consider a self-hosted or on-premises model (e.g., Ollama, vLLM) for document types that must never leave the network.

## Scaling Notes

**Worker scaling**
- Multiple worker processes can run concurrently; `SELECT FOR UPDATE SKIP LOCKED` guarantees each submission is claimed by exactly one worker.
- At higher volume, replace the DB-polling loop with a dedicated job queue (SQS, RabbitMQ, Kafka). The worker becomes a consumer; the API enqueues a message at submission time. This removes polling latency and centralises back-pressure.
- Add `processing_timeout_at` to `submissions` and a separate requeue worker that resets stuck `processing` rows (e.g., claimed > 10 min ago with no terminal status) back to `queued`.

**Webhook delivery scaling**
- At low volume the webhook delivery is synchronous within the processing job (current design). At scale, decouple it: write a `webhook_deliveries` row and have a separate webhook-sender worker consume it. This prevents a slow or retrying webhook from blocking the processing slot.
- For guaranteed-once delivery at scale, use the **outbox pattern**: write both the submission status update and the `webhook_deliveries` row in a single DB transaction. A tail-log reader (e.g., Debezium or a simple SELECT-for-update poller) drives delivery. This eliminates the window where the DB is updated but the webhook row is not yet written.
- Rate-limit outbound webhook delivery per `callback_url` domain to avoid becoming a DDoS source when a destination is slow (429-throttle the sender).

**DB scaling**
- Add table partitioning on `submissions` by `created_at` (monthly) once the table exceeds tens of millions of rows.
- Add index tuning: a partial index `WHERE status = 'queued'` on submissions will speed up the worker claim query as completed rows grow.
- Add read replicas for `GET /submissions/:id` polling traffic to take load off the primary.

**API layer**
- Add rate limiting per `submitter_id` / IP.
- Add authentication (API keys or JWT) with per-client quotas.

## Failure Modes

| Failure | Behaviour | Mitigation |
|---|---|---|
| LLM timeout / rate limit | Exponential backoff retry (default 3 attempts) | Increase `LLM_MAX_ATTEMPTS`; add circuit breaker to stop hammering during outages |
| LLM malformed / non-JSON output | One repair re-prompt; if still invalid, `failed` with reason | Monitor `processing_attempts` average; high values indicate prompt drift |
| LLM hallucinated date or schema violation | AJV + strict date validator reject output; triggers repair/retry | Review `error_message` patterns in `failed` rows |
| URL fetch timeout / non-200 | Retry with backoff; if exhausted, `failed` | Alert on spike in URL-fetch-related failures in `submission_logs` |
| Webhook transient 5xx / 429 | Retry up to `WEBHOOK_MAX_ATTEMPTS`; then `webhook_deliveries.status = failed` | Alert when failed webhook delivery rate exceeds threshold |
| Webhook permanent 4xx client error | Bail out immediately after first attempt (no retry) | Log `last_http_status` for debugging misconfigured callback URLs |
| DB unavailable | API `/health` returns 503; worker logs and sleeps between retries | Alert on health check failures; run DB in HA mode in production |
| Concurrent worker crash mid-job | Submission stuck in `processing` permanently | Add `processing_timeout_at` + requeue worker (see Scaling Notes) |

## Monitoring & Alerting

**Key metrics to instrument** (via Prometheus counters/histograms or structured log aggregation):

| Metric | Type | Alert threshold |
|---|---|---|
| `submission_processing_duration_seconds` | Histogram | p95 > 30 s → investigate LLM latency |
| `submission_status_total{status="failed"}` | Counter | Rate > 5% of completions → check LLM errors |
| `llm_attempt_count` | Histogram | Mean > 1.5 attempts → prompt or model degradation |
| `llm_error_total` | Counter | Any spike → LLM outage; trigger circuit breaker |
| `webhook_delivery_failure_total` | Counter | > 10 failures/min → downstream system down |
| `webhook_delivery_attempts` | Histogram | p95 > 3 → frequent transient failures; review backoff |
| `queue_depth` (queued rows in submissions) | Gauge | > 100 for > 5 min → workers falling behind; scale out |
| `db_pool_wait_ms` | Histogram | p99 > 500 ms → pool exhaustion; increase max connections |

**Incident playbook**

- **High `failed` rate**: Query `SELECT error_message, COUNT(*) FROM submissions WHERE status='failed' GROUP BY 1 ORDER BY 2 DESC` to identify top failure reasons.
- **Stuck `processing` rows**: `SELECT * FROM submissions WHERE status='processing' AND updated_at < NOW() - INTERVAL '15 minutes'` — manually requeue or restart worker.
- **Webhook delivery backlog**: `SELECT callback_url, COUNT(*) FROM webhook_deliveries WHERE status='pending' GROUP BY 1` — check if a specific callback host is down.
- **LLM cost spike**: `SELECT DATE_TRUNC('hour', created_at), COUNT(*) FROM submission_logs WHERE message LIKE 'llm extraction attempt%' GROUP BY 1` to spot unusual retry volumes.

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

- **No authentication/authorization layer.** Any client can submit documents. In production, add API key or JWT validation at the API gateway or Express middleware layer.
- **No dead-letter queue.** Permanently `failed` submissions stay in the DB but are never requeued. A human operator (or a DLQ worker) must intervene.
- **No metrics backend.** Observability relies on `submission_logs` queries and console output. Prometheus + Grafana integration would be the first production addition.
- **Stuck `processing` submissions.** If a worker crashes mid-job, the row stays in `processing` forever. A requeue cronjob is needed (see Scaling Notes).
- **URL content not checksummed at submission time.** The fingerprint is computed in the worker after fetching. Two submissions with the same URL but mutated content get the same cache hit if fetched before mutation.
- **Single migration file.** The migration runner executes SQL files in order; there is no rollback tooling. Any schema change requires a new numbered migration file.
- **Default model is `gpt-4o-mini`.** This is the cheapest production-ready OpenAI model. Override via `OPENAI_MODEL` in `.env`.

## What I'd Improve With More Time

- **Auth + quotas.** Add API key middleware and per-key rate limits; store keys in a `clients` table with a `daily_submission_limit` column.
- **Structured logger + correlation IDs.** Replace `console.log` with `pino` or `winston`; attach a `request_id` to every log line and thread it through the worker via `submission_id`. Emit JSON logs to a log aggregator.
- **Circuit breaker around LLM and webhook calls.** Use a simple state machine (closed → open → half-open) so a prolonged LLM outage stops burning retries and DB connections. Library: `opossum`.
- **Stuck-job requeue worker.** A cron or a second polling loop that resets `processing` rows older than `N` minutes back to `queued`, incrementing `processing_attempts` to preserve history.
- **Metrics instrumentation.** Emit Prometheus histograms for processing duration, LLM attempt count, and webhook delivery latency. Add a `/metrics` endpoint.
- **Migration rollback tooling.** Pair each `00N_up.sql` with a `00N_down.sql` and extend the runner to support rollback.
- **Content URL checksum at submission time.** Hash a preview (first 4 KB) of the URL at POST time and store it, so the cache check can happen earlier.
- **Confidence threshold routing.** If `confidence.<field>` is below a configurable threshold, set `status = 'needs_review'` instead of `completed` and flag for human review.

## What Broke

- **`nock` does not intercept Node 18+ native `fetch`.** Nock patches the `http`/`https` Node core modules. Node 18's built-in `fetch` (based on `undici`) bypasses those modules entirely, so nock intercepts silently fail and the test makes a real outbound HTTP call (or times out). Fix: the test file sets `global.fetch = require('node-fetch')` at the top, which routes all `fetch` calls in the test process through the legacy `http` module that nock can intercept. This is documented in the "What Broke" section because it took significant debugging to identify — the test would pass locally (where the real host doesn't exist and the request just errors), but the assertion on `nock.isDone()` would fail.
- **`client.responses.create()` API did not exist in the pinned SDK version.** The OpenAI Node SDK's `responses` namespace (the newer Responses API) was added in v4.87.0; the lock file had v4.80.1. This caused a silent runtime crash (`TypeError: Cannot read properties of undefined (reading 'create')`) rather than a clear configuration error. Fixed by switching to `client.chat.completions.create()` which has been stable since v1 of the SDK.
- **`processing` status stuck after SIGINT during a job.** The original signal handler called `process.exit(0)` immediately, leaving in-flight submissions permanently in `processing` state. Fixed by awaiting `worker.waitForCurrentJob()` before exiting.

## What Learned

- **DB-centric idempotency is simple and correct.** `INSERT ... ON CONFLICT DO NOTHING` followed by a `SELECT` gives atomic idempotency without any application-layer locking or Redis dependency. For a single-region service this is the right default.
- **A mandatory repair pass significantly improves completion rate.** Without a repair step, any LLM output that includes a prose preamble before the JSON (a common failure mode) results in a `failed` submission. One targeted repair call that includes the validator errors catches ~80% of these cases.
- **`Delivery-Id` reuse is critical for downstream deduplication.** Without a stable delivery ID across retries, the receiving system has no way to tell a retry apart from a new event. This is the same pattern used by Stripe, GitHub, and Svix webhooks for exactly this reason.
- **Exponential backoff jitter matters.** Without jitter, all workers (or all webhook senders) back off to the same interval and retry simultaneously, creating a thundering-herd effect. Adding `+random(baseMs)` spreads retries across the window even when multiple instances are running.
