import type { DocumentTypeHint } from "../config";

const exampleOutput = {
  policy_number: "PL-102938",
  claimant_name: "Jordan Lee",
  date_of_loss: "2026-01-18",
  document_type: "report",
  issues: ["Missing claimant signature", "Policy number appears handwritten"],
  confidence: {
    policy_number: 0.88,
    claimant_name: 0.92,
    date_of_loss: 0.79,
    document_type: 0.9
  }
};

export function buildExtractionPrompt(args: {
  content: string;
  documentTypeHint?: DocumentTypeHint | null;
  tightenJsonOnly?: boolean;
}): string {
  const strictLine = args.tightenJsonOnly
    ? "CRITICAL: Your previous answer was invalid. Return ONLY strict JSON with no prose."
    : "Return ONLY strict JSON. No markdown. No comments. No extra text.";

  return [
    "You extract structured fields from insurance-related document text.",
    strictLine,
    "Schema requirements:",
    '- policy_number: string or null',
    '- claimant_name: string or null',
    '- date_of_loss: YYYY-MM-DD or null (date only; never timestamp)',
    "- document_type: one of policy|id|report|other",
    "- issues: string[]",
    "- confidence: object with policy_number, claimant_name, date_of_loss, document_type scores in [0,1]",
    "",
    `Optional weak hint for document_type: ${args.documentTypeHint ?? "none"}`,
    "",
    `Example valid output: ${JSON.stringify(exampleOutput)}`,
    "",
    "Document content follows:",
    args.content
  ].join("\n");
}

export function buildRepairPrompt(rawOutput: string, validationErrors: string[]): string {
  return [
    "Fix the following model output so it matches the required JSON schema exactly.",
    "Output ONLY valid JSON, no markdown and no surrounding explanation.",
    "Keep values if possible but correct invalid fields and types.",
    "Validation errors:",
    ...validationErrors.map((error) => `- ${error}`),
    "",
    "Model output to repair:",
    rawOutput
  ].join("\n");
}
