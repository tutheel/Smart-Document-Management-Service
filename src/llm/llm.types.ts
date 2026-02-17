export type DocumentType = "policy" | "id" | "report" | "other";

export interface ConfidenceScores {
  policy_number: number;
  claimant_name: number;
  date_of_loss: number;
  document_type: number;
}

export interface ExtractedDocument {
  policy_number: string | null;
  claimant_name: string | null;
  date_of_loss: string | null;
  document_type: DocumentType;
  issues: string[];
  confidence: ConfidenceScores;
}

export interface LlmProvider {
  generate(prompt: string, timeoutMs: number): Promise<string>;
}
