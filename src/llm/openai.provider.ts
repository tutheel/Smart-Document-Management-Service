import OpenAI from "openai";
import { config } from "../config";
import type { LlmProvider } from "./llm.types";

export class OpenAiProvider implements LlmProvider {
  private readonly client: OpenAI;
  private readonly apiKey?: string;
  private readonly model: string;

  constructor() {
    this.apiKey = config.openAiApiKey;
    this.model = config.openAiModel;
    this.client = new OpenAI({
      apiKey: this.apiKey
    });
  }

  async generate(prompt: string, timeoutMs: number): Promise<string> {
    if (!this.apiKey) {
      throw new Error("OPENAI_API_KEY is not configured");
    }

    const timeoutPromise = new Promise<never>((_, reject) => {
      const id = setTimeout(() => {
        clearTimeout(id);
        reject(new Error(`LLM request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const requestPromise = this.client.responses
      .create({
        model: this.model,
        input: prompt
      })
      .then((response) => {
        const responseAny = response as {
          output_text?: string;
          output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
        };

        const directText = responseAny.output_text;
        if (directText && directText.trim().length > 0) {
          return directText.trim();
        }

        const fallbackText = (responseAny.output ?? [])
          .flatMap((item) => item.content)
          .filter((content) => content?.type === "output_text")
          .map((content) => content?.text ?? "")
          .join("")
          .trim();

        if (!fallbackText) {
          throw new Error("OpenAI returned an empty response");
        }

        return fallbackText;
      });

    return Promise.race([requestPromise, timeoutPromise]);
  }
}
