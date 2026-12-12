/** Custom ID of the modal `/settings aichat prompt` opens. */
export const promptModalId = 'aichat:prompt';

/** Custom ID of the modal's one text input. */
export const promptInputId = 'text';

/**
 * What the buttons under an answer do: ask again, ask for a shorter version of this answer, or
 * open a thread on it.
 */
export type AnswerAction = 'redo' | 'short' | 'thread';

const answerActionIds: Record<AnswerAction, string> = {
  redo: 'aichat:redo',
  short: 'aichat:short',
  thread: 'aichat:thread',
};

export const answerActionId = (action: AnswerAction): string => answerActionIds[action];

/** The action of a button's custom ID, or undefined for any other ID. */
export function decodeAnswerAction(customId: string): AnswerAction | undefined {
  for (const action of Object.keys(answerActionIds) as AnswerAction[]) {
    if (answerActionIds[action] === customId) return action;
  }
  return undefined;
}
