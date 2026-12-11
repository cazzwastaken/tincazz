import { ButtonStyle, ComponentType } from 'discord.js';
import { type AnswerAction, answerActionId } from './custom-ids.js';

const button = (action: AnswerAction, label: string, emoji: string) => ({
  type: ComponentType.Button,
  style: ButtonStyle.Secondary,
  label,
  emoji: { name: emoji },
  custom_id: answerActionId(action),
});

/** The row under every answer: ask again, or ask for a shorter one. */
export const answerButtons = [
  {
    type: ComponentType.ActionRow,
    components: [button('redo', 'Regenerate', '🔄'), button('short', 'Shorter', '✂️')],
  },
] as const;
