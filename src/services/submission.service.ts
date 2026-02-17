import type { DocumentTypeHint } from "../config";
import {
  SubmissionsRepo,
  type SubmissionDetail,
} from "../repos/submissions.repo";

export interface CreateSubmissionInput {
  idempotencyKey: string;
  submitterId: string;
  documentTypeHint?: DocumentTypeHint;
  callbackUrl?: string;
  content?: string;
  contentUrl?: string;
}

export class SubmissionService {
  constructor(private readonly submissionsRepo: SubmissionsRepo) {}

  async createSubmission(input: CreateSubmissionInput) {
    return this.submissionsRepo.createOrGetSubmission({
      idempotencyKey: input.idempotencyKey,
      submitterId: input.submitterId,
      documentTypeHint: input.documentTypeHint,
      callbackUrl: input.callbackUrl,
      content: input.content,
      contentUrl: input.contentUrl,
    });
  }

  async getSubmission(submissionId: string): Promise<SubmissionDetail | null> {
    return this.submissionsRepo.getByIdWithWebhookSummary(submissionId);
  }
}
