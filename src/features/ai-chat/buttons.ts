import { ButtonStyle, ComponentType } from 'discord.js';
import { type AnswerAction, answerActionId } from './custom-ids.js';

const button = (action: AnswerAction, label: string, emoji: string) => ({
  type: ComponentType.Button,
  style: ButtonStyle.Secondary,
  label,
  emoji: { name: emoji },
  custom_id: answerActionId(action),
});

const redo = button('redo', 'Regenerate', '🔄');
const short = button('short', 'Shorter', '✂️');

/** The row under every answer: ask again, ask for a shorter one, or move it into a thread. */
export const answerButtons = [
  {
    type: ComponentType.ActionRow,
    components: [redo, short, button('thread', 'Thread', '🧵')],
  },
] as const;

/** The row under an answer that is already in a thread: no Thread button. */
export const threadAnswerButtons = [
  { type: ComponentType.ActionRow, components: [redo, short] },
] as const;

export type AnswerButtonRows = typeof answerButtons | typeof threadAnswerButtons;

/** The buttons for an answer posted in this kind of channel. */
export const answerButtonsFor = (inThread: boolean): AnswerButtonRows =>
  inThread ? threadAnswerButtons : answerButtons;
