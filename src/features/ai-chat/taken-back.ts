/**
 * Questions being answered right now, by message ID. A question deleted before its answer is
 * posted has no stored turn yet, so `forgetDeletedQuestions` marks it here instead, and
 * `respond.ts` deletes the answer as soon as it is posted rather than leaving it behind.
 */
const answering = new Map<string, { gone: boolean }>();

/** A question whose answer is being written; `done` once the answer path has finished. */
export interface AnsweringQuestion {
  /** Whether the question was deleted since answering started. */
  readonly gone: boolean;
  done(): void;
}

/** Starts tracking a member's question while it is answered. */
export function startAnswering(questionId: string): AnsweringQuestion {
  const entry = { gone: false };
  answering.set(questionId, entry);
  return {
    get gone() {
      return entry.gone;
    },
    done() {
      // A later answer to the same question (an edit) may have replaced this entry.
      if (answering.get(questionId) === entry) answering.delete(questionId);
    },
  };
}

/** Marks deleted messages that are being answered, so their answers go once they are posted. */
export function markQuestionsGone(questionIds: readonly string[]): void {
  for (const id of questionIds) {
    const entry = answering.get(id);
    if (entry) entry.gone = true;
  }
}
