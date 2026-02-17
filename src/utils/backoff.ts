export function computeBackoffMs(
  attempt: number,
  baseMs: number,
  maxMs: number
): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(Math.random() * baseMs);
  return Math.min(maxMs, exponential + jitter);
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
