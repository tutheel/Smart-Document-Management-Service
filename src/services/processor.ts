import { config } from "../config";
import { buildExtractionPrompt, buildRepairPrompt } from "../llm/prompts";
import { validateExtractedDocument } from "../llm/schema";
import type { ExtractedDocument, LlmProvider } from "../llm/llm.types";
import { CacheRepo } from "../repos/cache.repo";
import { LogsRepo } from "../repos/logs.repo";
import { SubmissionsRepo, type SubmissionRecord } from "../repos/submissions.repo";
import { FetchService } from "./fetch.service";
import { WebhookService } from "./webhook.service";
import { computeBackoffMs, sleep } from "../utils/backoff";
import { sha256 } from "../utils/hash";

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export class Processor {
  constructor(
    private readonly submissionsRepo: SubmissionsRepo,
    private readonly cacheRepo: CacheRepo,
    private readonly logsRepo: LogsRepo,
    private readonly fetchService: FetchService,
    private readonly llmProvider: LlmProvider,
    private readonly webhookService: WebhookService
  ) {}

  async processSubmission(submission: SubmissionRecord): Promise<void> {
    console.log(`[processor] starting submission=${submission.submissionId}`);
    try {
      const content = await this.loadContent(submission);
      this.ensureContentLength(content);

      const fingerprint = sha256(content);
      await this.submissionsRepo.updateFingerprint(submission.submissionId, fingerprint);
      await this.logsRepo.add(
        submission.submissionId,
        "info",
        `fingerprint computed ${fingerprint.slice(0, 16)}...`
      );

      const cached = await this.cacheRepo.getByFingerprint(fingerprint);
      if (cached) {
        console.log(`[processor] cache hit submission=${submission.submissionId}`);
        await this.logsRepo.add(submission.submissionId, "info", "cache hit");
        await this.submissionsRepo.markCompleted(submission.submissionId, cached.extractedJson);
      } else {
        console.log(`[processor] cache miss submission=${submission.submissionId}`);
        await this.logsRepo.add(submission.submissionId, "info", "cache miss");
        const extracted = await this.extractWithRetries(submission, content);
        await this.submissionsRepo.markCompleted(submission.submissionId, extracted);
        await this.cacheRepo.upsert(fingerprint, extracted);
      }

      console.log(`[processor] completed submission=${submission.submissionId}`);
    } catch (error: unknown) {
      const message = toErrorMessage(error);
      console.error(`[processor] failed submission=${submission.submissionId} error=${message}`);
      await this.submissionsRepo.markFailed(submission.submissionId, message);
      await this.logsRepo.add(submission.submissionId, "error", `processing failed: ${message}`);
    }

    const latest = await this.submissionsRepo.getById(submission.submissionId);
    if (latest?.callbackUrl) {
      try {
        await this.webhookService.deliverFinalResult(latest);
      } catch (error: unknown) {
        const message = toErrorMessage(error);
        await this.logsRepo.add(
          submission.submissionId,
          "error",
          `webhook delivery crashed: ${message}`
        );
      }
    }
  }

  private async loadContent(submission: SubmissionRecord): Promise<string> {
    if (submission.content) {
      console.log(`[processor] using inline content submission=${submission.submissionId}`);
      return submission.content;
    }

    if (!submission.contentUrl) {
      throw new Error("Submission has neither content nor content_url");
    }

    console.log(`[processor] fetching content url=${submission.contentUrl} submission=${submission.submissionId}`);
    const content = await this.fetchService.fetchText(submission.contentUrl);
    await this.logsRepo.add(submission.submissionId, "info", "fetched url content");
    return content;
  }

  private ensureContentLength(content: string): void {
    const normalized = content.trim();
    if (normalized.length < config.contentMinLength) {
      throw new Error(
        `Content is too short. Minimum length is ${config.contentMinLength} characters`
      );
    }
    if (normalized.length > config.contentMaxLength) {
      throw new Error(
        `Content is too long. Maximum length is ${config.contentMaxLength} characters`
      );
    }
  }

  private parseAndValidate(raw: string):
    | { ok: true; data: ExtractedDocument }
    | { ok: false; errors: string[] } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error: unknown) {
      return {
        ok: false,
        errors: [`Output was not valid JSON: ${toErrorMessage(error)}`]
      };
    }

    const validation = validateExtractedDocument(parsed);
    if (!validation.valid) {
      return { ok: false, errors: validation.errors };
    }

    return { ok: true, data: validation.data as ExtractedDocument };
  }

  private async extractWithRetries(
    submission: SubmissionRecord,
    content: string
  ): Promise<ExtractedDocument> {
    const errors: string[] = [];
    let repairUsed = false;

    for (let attempt = 1; attempt <= config.llmMaxAttempts; attempt += 1) {
      await this.submissionsRepo.incrementProcessingAttempts(submission.submissionId);
      await this.logsRepo.add(
        submission.submissionId,
        "info",
        `llm extraction attempt ${attempt}`
      );

      let rawOutput: string;
      try {
        console.log(`[processor] llm extraction attempt=${attempt} submission=${submission.submissionId}`);
        rawOutput = await this.llmProvider.generate(
          buildExtractionPrompt({
            content,
            documentTypeHint: submission.documentTypeHint,
            tightenJsonOnly: attempt > 1
          }),
          config.llmTimeoutMs
        );
      } catch (error: unknown) {
        const message = `LLM request failed: ${toErrorMessage(error)}`;
        console.warn(`[processor] llm attempt=${attempt} failed submission=${submission.submissionId} error=${message}`);
        errors.push(`attempt ${attempt}: ${message}`);
        await this.logsRepo.add(submission.submissionId, "warn", message);
        if (attempt < config.llmMaxAttempts) {
          const waitMs = computeBackoffMs(attempt, config.backoffBaseMs, config.backoffMaxMs);
          await sleep(waitMs);
          continue;
        }
        break;
      }

      const parsed = this.parseAndValidate(rawOutput);
      if (parsed.ok) {
        await this.logsRepo.add(submission.submissionId, "info", "llm output validated");
        return parsed.data;
      }

      const invalidMessage = `llm output invalid: ${parsed.errors.join("; ")}`;
      await this.logsRepo.add(submission.submissionId, "warn", invalidMessage);
      errors.push(`attempt ${attempt}: ${parsed.errors.join("; ")}`);

      if (!repairUsed) {
        repairUsed = true;
        await this.submissionsRepo.incrementProcessingAttempts(submission.submissionId);
        await this.logsRepo.add(submission.submissionId, "info", "llm repair attempt");

        try {
          const repairedOutput = await this.llmProvider.generate(
            buildRepairPrompt(rawOutput, parsed.errors),
            config.llmTimeoutMs
          );
          const repaired = this.parseAndValidate(repairedOutput);
          if (repaired.ok) {
            await this.logsRepo.add(submission.submissionId, "info", "llm repair succeeded");
            return repaired.data;
          }
          const repairError = `llm repair invalid: ${repaired.errors.join("; ")}`;
          await this.logsRepo.add(submission.submissionId, "warn", repairError);
          errors.push(`repair: ${repaired.errors.join("; ")}`);
        } catch (error: unknown) {
          const message = `llm repair failed: ${toErrorMessage(error)}`;
          await this.logsRepo.add(submission.submissionId, "warn", message);
          errors.push(message);
        }
      }

      if (attempt < config.llmMaxAttempts) {
        const waitMs = computeBackoffMs(attempt, config.backoffBaseMs, config.backoffMaxMs);
        await sleep(waitMs);
      }
    }

    throw new Error(
      `LLM extraction failed after ${config.llmMaxAttempts} attempts. ${errors.join(" | ")}`
    );
  }
}
