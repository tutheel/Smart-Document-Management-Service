import Ajv from "ajv";
import type { ExtractedDocument } from "./llm.types";
import { isStrictIsoDate } from "../utils/date";

export const extractedDocumentSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "policy_number",
    "claimant_name",
    "date_of_loss",
    "document_type",
    "issues",
    "confidence"
  ],
  properties: {
    policy_number: { type: ["string", "null"] },
    claimant_name: { type: ["string", "null"] },
    date_of_loss: { type: ["string", "null"] },
    document_type: { type: "string", enum: ["policy", "id", "report", "other"] },
    issues: {
      type: "array",
      items: { type: "string" }
    },
    confidence: {
      type: "object",
      additionalProperties: false,
      required: ["policy_number", "claimant_name", "date_of_loss", "document_type"],
      properties: {
        policy_number: { type: "number", minimum: 0, maximum: 1 },
        claimant_name: { type: "number", minimum: 0, maximum: 1 },
        date_of_loss: { type: "number", minimum: 0, maximum: 1 },
        document_type: { type: "number", minimum: 0, maximum: 1 }
      }
    }
  }
} as const;

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  allowUnionTypes: true
});

const validator = ajv.compile(extractedDocumentSchema);

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  data?: ExtractedDocument;
}

export function validateExtractedDocument(payload: unknown): ValidationResult {
  const schemaOk = validator(payload);
  if (!schemaOk) {
    const errors = (validator.errors ?? []).map((error) => `${error.instancePath} ${error.message}`);
    return { valid: false, errors };
  }

  const typed = payload as ExtractedDocument;
  if (typed.date_of_loss !== null && !isStrictIsoDate(typed.date_of_loss)) {
    return {
      valid: false,
      errors: ["date_of_loss must be a real calendar date in YYYY-MM-DD format"]
    };
  }

  return {
    valid: true,
    errors: [],
    data: typed
  };
}
