import { config } from "../config";
import { computeBackoffMs, sleep } from "../utils/backoff";

function isRetriableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export class FetchService {
  async fetchText(url: string): Promise<string> {
    let lastError = "unknown fetch error";

    for (let attempt = 1; attempt <= config.urlFetchMaxAttempts; attempt += 1) {
      console.log(`[fetch-service] attempt=${attempt} url=${url}`);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.urlFetchTimeoutMs);

      try {
        const response = await fetch(url, {
          method: "GET",
          signal: controller.signal
        });

        if (!response.ok) {
          if (isRetriableStatus(response.status) && attempt < config.urlFetchMaxAttempts) {
            lastError = `HTTP ${response.status}`;
            console.warn(`[fetch-service] retriable error status=${response.status} attempt=${attempt} url=${url}`);
            const backoffMs = computeBackoffMs(
              attempt,
              config.backoffBaseMs,
              config.backoffMaxMs
            );
            await sleep(backoffMs);
            continue;
          }
          throw new Error(`Failed to fetch content URL (${response.status})`);
        }

        const text = await response.text();
        console.log(`[fetch-service] success attempt=${attempt} url=${url} bytes=${text.length}`);
        return text;
      } catch (error: unknown) {
        lastError = toErrorMessage(error);
        console.warn(`[fetch-service] error attempt=${attempt} url=${url} error=${lastError}`);
        if (attempt >= config.urlFetchMaxAttempts) {
          throw new Error(
            `Failed to fetch content URL after ${config.urlFetchMaxAttempts} attempts: ${lastError}`
          );
        }
        const backoffMs = computeBackoffMs(attempt, config.backoffBaseMs, config.backoffMaxMs);
        await sleep(backoffMs);
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`Failed to fetch content URL: ${lastError}`);
  }
}
