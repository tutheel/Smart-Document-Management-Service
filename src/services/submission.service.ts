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
    console.log(`[submission-service] createSubmission idempotencyKey=${input.idempotencyKey} submitterId=${input.submitterId}`);
    const result = await this.submissionsRepo.createOrGetSubmission({
      idempotencyKey: input.idempotencyKey,
      submitterId: input.submitterId,
      documentTypeHint: input.documentTypeHint,
      callbackUrl: input.callbackUrl,
      content: input.content,
      contentUrl: input.contentUrl,
    });
    console.log(`[submission-service] submission id=${result.submissionId} status=${result.status}`);
    return result;
  }

  async getSubmission(submissionId: string): Promise<SubmissionDetail | null> {
    console.log(`[submission-service] getSubmission id=${submissionId}`);
    return this.submissionsRepo.getByIdWithWebhookSummary(submissionId);
  }
}
