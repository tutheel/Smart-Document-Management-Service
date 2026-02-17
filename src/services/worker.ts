import { config } from "../config";
import { runMigrations } from "../db/migrate";
import { pool } from "../db/pool";
import { OpenAiProvider } from "../llm/openai.provider";
import { CacheRepo } from "../repos/cache.repo";
import { LogsRepo } from "../repos/logs.repo";
import { SubmissionsRepo } from "../repos/submissions.repo";
import { WebhookRepo } from "../repos/webhook.repo";
import { sleep } from "../utils/backoff";
import { FetchService } from "./fetch.service";
import { Processor } from "./processor";
import { WebhookService } from "./webhook.service";

class Worker {
  private readonly submissionsRepo = new SubmissionsRepo();
  private readonly cacheRepo = new CacheRepo();
  private readonly logsRepo = new LogsRepo();
  private readonly webhookRepo = new WebhookRepo();
  private readonly fetchService = new FetchService();
  private readonly openAiProvider = new OpenAiProvider();
  private readonly webhookService = new WebhookService(this.webhookRepo, this.logsRepo);
  private readonly processor = new Processor(
    this.submissionsRepo,
    this.cacheRepo,
    this.logsRepo,
    this.fetchService,
    this.openAiProvider,
    this.webhookService
  );

  private stopRequested = false;

  async start(): Promise<void> {
    console.log("Worker started");

    while (!this.stopRequested) {
      try {
        const submission = await this.submissionsRepo.claimNextQueuedSubmission();
        if (!submission) {
          await sleep(config.workerPollIntervalMs);
          continue;
        }

        await this.logsRepo.add(submission.submissionId, "info", "claimed job");
        console.log(`Claimed submission ${submission.submissionId}`);
        await this.processor.processSubmission(submission);
      } catch (error: unknown) {
        console.error("Worker loop error", error);
        await sleep(config.workerPollIntervalMs);
      }
    }
  }

  stop(): void {
    this.stopRequested = true;
  }
}

async function main(): Promise<void> {
  await runMigrations();

  const worker = new Worker();
  process.on("SIGINT", async () => {
    console.log("SIGINT received, stopping worker");
    worker.stop();
    await pool.end();
    process.exit(0);
  });

  process.on("SIGTERM", async () => {
    console.log("SIGTERM received, stopping worker");
    worker.stop();
    await pool.end();
    process.exit(0);
  });

  await worker.start();
}

if (require.main === module) {
  main().catch(async (error: unknown) => {
    console.error("Worker crashed", error);
    await pool.end();
    process.exit(1);
  });
}
