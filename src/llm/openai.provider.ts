import OpenAI from "openai";
import { config } from "../config";
import type { LlmProvider } from "./llm.types";

export class OpenAiProvider implements LlmProvider {
  private readonly client: OpenAI;
  private readonly model: string;

  constructor() {
    this.model = config.openAiModel;
    this.client = new OpenAI({ apiKey: config.openAiApiKey });
  }

  async generate(prompt: string, timeoutMs: number): Promise<string> {
    if (!config.openAiApiKey) {
      throw new Error("OPENAI_API_KEY is not configured");
    }

    console.log(`[openai] sending request model=${this.model} timeoutMs=${timeoutMs}`);

    const timeoutPromise = new Promise<never>((_, reject) => {
      const id = setTimeout(() => {
        clearTimeout(id);
        reject(new Error(`LLM request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const requestPromise = this.client.chat.completions
      .create({
        model: this.model,
        messages: [{ role: "user", content: prompt }]
      })
      .then((response) => {
        const text = response.choices[0]?.message?.content?.trim();
        if (!text) {
          throw new Error("OpenAI returned an empty response");
        }
        console.log(`[openai] response received model=${this.model} chars=${text.length}`);
        return text;
      });

    return Promise.race([requestPromise, timeoutPromise]);
  }
}
