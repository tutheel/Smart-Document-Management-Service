import { Router } from "express";
import { z } from "zod";
import { allowedDocumentTypeHints, config } from "../config";
import { SubmissionsRepo } from "../repos/submissions.repo";
import { SubmissionService } from "../services/submission.service";
import { AppError, asyncHandler } from "../utils/errors";

const submissionsRouter = Router();
const submissionService = new SubmissionService(new SubmissionsRepo());

const postBodySchema = z
  .object({
    submitter_id: z.string().min(1, "submitter_id is required"),
    document_type_hint: z.enum(allowedDocumentTypeHints).optional(),
    callback_url: z.string().url("callback_url must be a valid URL").optional(),
    content: z.string().optional(),
    url: z.string().url("url must be a valid URL").optional()
  })
  .superRefine((value, ctx) => {
    const hasContent = value.content !== undefined;
    const hasUrl = value.url !== undefined;

    if ((hasContent && hasUrl) || (!hasContent && !hasUrl)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Exactly one of content or url must be provided"
      });
    }

    if (value.content !== undefined) {
      const normalized = value.content.trim();
      if (normalized.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "content must not be empty",
          path: ["content"]
        });
      } else if (normalized.length < config.contentMinLength) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `content is too short (minimum ${config.contentMinLength} characters)`,
          path: ["content"]
        });
      } else if (normalized.length > config.contentMaxLength) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `content is too long (maximum ${config.contentMaxLength} characters)`,
          path: ["content"]
        });
      }
    }

    const httpProtocols = ["http:", "https:"];
    if (value.url !== undefined) {
      const protocol = new URL(value.url).protocol;
      if (!httpProtocols.includes(protocol)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "url must use http or https",
          path: ["url"]
        });
      }
    }

    if (value.callback_url !== undefined) {
      const protocol = new URL(value.callback_url).protocol;
      if (!httpProtocols.includes(protocol)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "callback_url must use http or https",
          path: ["callback_url"]
        });
      }
    }
  });

submissionsRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    console.log("[POST /submissions] hit — Idempotency-Key:", req.header("Idempotency-Key") ?? "(missing)");
    const idempotencyKey = req.header("Idempotency-Key")?.trim();
    if (!idempotencyKey) {
      throw new AppError(
        400,
        "MISSING_IDEMPOTENCY_KEY",
        "Idempotency-Key header is required and must not be empty"
      );
    }

    const parsed = postBodySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, "INVALID_REQUEST", "Request validation failed", parsed.error.issues);
    }

    const submission = await submissionService.createSubmission({
      idempotencyKey,
      submitterId: parsed.data.submitter_id,
      documentTypeHint: parsed.data.document_type_hint,
      callbackUrl: parsed.data.callback_url,
      content: parsed.data.content,
      contentUrl: parsed.data.url
    });

    res.status(202).json({
      submission_id: submission.submissionId,
      status: submission.status
    });
  })
);

const getParamsSchema = z.object({
  id: z.string().uuid("submission id must be a UUID")
});

submissionsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    console.log("[GET /submissions/:id] hit — id:", req.params.id);
    const parsed = getParamsSchema.safeParse(req.params);
    if (!parsed.success) {
      throw new AppError(400, "INVALID_SUBMISSION_ID", "Invalid submission id", parsed.error.issues);
    }

    const submission = await submissionService.getSubmission(parsed.data.id);
    if (!submission) {
      throw new AppError(404, "NOT_FOUND", "Submission not found");
    }

    const extracted =
      submission.extractedJson && typeof submission.extractedJson === "object"
        ? (submission.extractedJson as Record<string, unknown>)
        : null;
    const issues = extracted && Array.isArray(extracted.issues) ? extracted.issues : null;

    res.json({
      submission_id: submission.submissionId,
      status: submission.status,
      processing_attempts: submission.processingAttempts,
      fingerprint: submission.fingerprint,
      extracted_json: submission.extractedJson,
      issues,
      error_message: submission.errorMessage,
      webhook_delivery: submission.webhookDelivery
    });
  })
);

export { submissionsRouter };
