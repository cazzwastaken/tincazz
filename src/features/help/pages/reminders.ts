import { durationText } from '../../duration/index.js';
import { reminderLimits } from '../../reminders/config.js';
import type { HelpPageContent, HelpTopic } from '../page.js';

export const topic: HelpTopic = {
  emoji: '⏰',
  label: 'Reminders',
  description: 'Set, repeat, snooze and cancel personal reminders',
  summary: () => 'Get a reminder in a channel or by DM, once or repeating',
  aliases: ['remind', 'reminder'],
  page,
};

function page(prefix: string): HelpPageContent {
  const snoozes = reminderLimits.snoozesMs.map((ms) => durationText(ms)).join(', ');
  return {
    title: '# ⏰ Reminders',
    body: [
      [
        '`/remind set in:2h text:stretch` sets a reminder. Times can combine units (`1h30m`, `2d 4h`) from 1 minute to ' +
          `${durationText(reminderLimits.maxDelayMs)}. The text can be up to ${reminderLimits.maxTextLength} characters.`,
        `\`${prefix}remind 2h stretch\` does the same (glue the time: \`2h\`, not \`2 h\`). Add \`dm\` or \`here\` first to choose where: \`${prefix}remind dm 1h read\`.`,
        `\`/remind list\` shows your pending reminders privately. \`/remind cancel\` (or \`${prefix}remind cancel <number>\`) removes one.`,
      ].join('\n'),
      [
        '**Where it arrives:** `where:channel` or `where:dm`. Set in a server with the bot it posts in that channel by default, anywhere else it comes by DM. Only you are pinged.',
        'If you left, are timed out, or you or the bot can no longer post there, it comes by DM instead.',
      ].join('\n'),
      [
        '**Repeating:** add `every:1d` to `/remind set` (slash only). It repeats at least every ' +
          `${durationText(reminderLimits.minIntervalMs)}. If a repeating reminder has to fall back to a DM, it stops.`,
        `**Snooze:** a one-off reminder has Snooze buttons (${snoozes}), a repeating one a Stop button. Only you can press them. Delivered reminders stay snoozable for ${durationText(reminderLimits.keepDeliveredMs)}.`,
      ].join('\n'),
      '**Remind me:** right-click a message, Apps, **Remind me**. It asks when and for an optional note, and links back to the message.',
      `-# You can have ${reminderLimits.maxPendingPerUser} pending reminders. A reminder posted in a channel is recorded in the server's mod log (text, channel and time).`,
    ],
  };
}
