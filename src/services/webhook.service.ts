import { config } from "../config";
import type { SubmissionRecord } from "../repos/submissions.repo";
import { LogsRepo } from "../repos/logs.repo";
import { WebhookRepo } from "../repos/webhook.repo";
import { computeBackoffMs, sleep } from "../utils/backoff";

// Retry on transient failures only: rate-limited (429) or server errors (5xx).
// Client errors (4xx other than 429) are permanent; retrying won't help.
function isRetriableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export class WebhookService {
  constructor(
    private readonly webhookRepo: WebhookRepo,
    private readonly logsRepo: LogsRepo
  ) {}

  async deliverFinalResult(submission: SubmissionRecord): Promise<void> {
    if (!submission.callbackUrl) {
      return;
    }

    console.log(`[webhook] delivering submission=${submission.submissionId} url=${submission.callbackUrl}`);
    const delivery = await this.webhookRepo.createDelivery(
      submission.submissionId,
      submission.callbackUrl
    );

    const payload = {
      submission_id: submission.submissionId,
      status: submission.status,
      extracted_json: submission.extractedJson,
      error_message: submission.errorMessage
    };

    let lastError = "unknown webhook error";
    let lastStatus: number | null = null;

    for (let attempt = 1; attempt <= config.webhookMaxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.webhookTimeoutMs);
      let responseStatus: number | null = null;

      try {
        const response = await fetch(submission.callbackUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Delivery-Id": delivery.deliveryId
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });

        responseStatus = response.status;
        lastStatus = response.status;

        if (response.ok) {
          console.log(`[webhook] delivered submission=${submission.submissionId} attempt=${attempt} status=${response.status}`);
          await this.webhookRepo.markDelivered(delivery.deliveryId, attempt, response.status);
          await this.logsRepo.add(
            submission.submissionId,
            "info",
            `webhook delivered attempt=${attempt} status=${response.status}`
          );
          return;
        }

        const errorText = `Webhook returned status ${response.status}`;
        lastError = errorText;
        console.warn(`[webhook] attempt=${attempt} failed submission=${submission.submissionId} status=${response.status}`);
        await this.webhookRepo.updateAttempt(
          delivery.deliveryId,
          attempt,
          response.status,
          errorText
        );
        await this.logsRepo.add(
          submission.submissionId,
          "warn",
          `webhook attempt=${attempt} failed status=${response.status}`
        );

        if (!isRetriableStatus(response.status)) {
          await this.webhookRepo.markFailed(
            delivery.deliveryId,
            attempt,
            response.status,
            errorText
          );
          return;
        }
      } catch (error: unknown) {
        lastError = toErrorMessage(error);
        if (responseStatus !== null) {
          lastStatus = responseStatus;
        }
        console.warn(`[webhook] attempt=${attempt} error submission=${submission.submissionId} error=${lastError}`);
        await this.webhookRepo.updateAttempt(delivery.deliveryId, attempt, responseStatus, lastError);
        await this.logsRepo.add(
          submission.submissionId,
          "warn",
          `webhook attempt=${attempt} error=${lastError}`
        );
      } finally {
        clearTimeout(timeout);
      }

      if (attempt < config.webhookMaxAttempts) {
        const backoffMs = computeBackoffMs(attempt, config.backoffBaseMs, config.backoffMaxMs);
        await sleep(backoffMs);
      }
    }

    console.error(`[webhook] delivery failed submission=${submission.submissionId} after ${config.webhookMaxAttempts} attempts: ${lastError}`);
    await this.webhookRepo.markFailed(
      delivery.deliveryId,
      config.webhookMaxAttempts,
      lastStatus,
      lastError
    );
    await this.logsRepo.add(
      submission.submissionId,
      "error",
      `webhook delivery failed after ${config.webhookMaxAttempts} attempts: ${lastError}`
    );
  }
}
