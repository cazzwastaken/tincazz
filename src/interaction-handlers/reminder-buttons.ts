import { InteractionHandler, InteractionHandlerTypes } from '@sapphire/framework';
import { type ButtonInteraction, MessageFlags } from 'discord.js';
import { eq } from 'drizzle-orm';
import { reminders } from '../db/schema.js';
import { durationText } from '../features/duration/index.js';
import {
  cancelReminder,
  decodeReminderButton,
  type ReminderButton,
  reminderLimits,
  snoozeReminder,
} from '../features/reminders/index.js';
import {
  accents,
  card,
  cardReply,
  discordTime,
  errorReply,
  withoutActionRows,
} from '../features/ui/index.js';

/** The snooze and Stop buttons of a delivered reminder. A utility: works in DMs too. */
export class ReminderButtonsHandler extends InteractionHandler {
  public constructor(
    context: InteractionHandler.LoaderContext,
    options: InteractionHandler.Options,
  ) {
    super(context, {
      ...options,
      interactionHandlerType: InteractionHandlerTypes.Button,
    });
  }

  public override parse(interaction: ButtonInteraction) {
    const button = decodeReminderButton(interaction.customId);
    return button ? this.some<ReminderButton>(button) : this.none();
  }

  public override async run(interaction: ButtonInteraction, button: ReminderButton) {
    const { db } = this.container;
    const userId = interaction.user.id;
    const now = Date.now();
    const refuse = (text: string) => interaction.reply(errorReply(text));
    const retire = () => {
      const [view] = interaction.message.components ?? [];
      return interaction.update(
        view && 'toJSON' in view
          ? cardReply(withoutActionRows(view.toJSON() as never))
          : { components: [], flags: MessageFlags.IsComponentsV2 },
      );
    };
    /**
     * Retires the buttons, then says privately what was saved. The change is already saved, so a
     * failed edit still gets that answer instead of the generic error.
     */
    const done = async (text: string) => {
      let acknowledged = true;
      try {
        await retire();
      } catch {
        this.container.logger.warn(`Reminder #${button.id}: could not retire its buttons`);
        acknowledged = interaction.replied || interaction.deferred;
      }
      const answer = cardReply(card(accents.brand, text), { ephemeral: true });
      return acknowledged ? interaction.followUp(answer) : interaction.reply(answer);
    };

    // Ownership comes from the row, never from the custom ID.
    const row = db.select().from(reminders).where(eq(reminders.id, button.id)).get();
    if (!row) return refuse('This reminder is gone.');
    if (row.userId !== userId) return refuse('This reminder is not yours.');

    if (button.kind === 'stop') {
      if (!cancelReminder(db, userId, button.id)) return refuse('This reminder is gone.');
      return done(`Stopped #${button.id}`);
    }

    const ms = reminderLimits.snoozesMs[button.preset];
    const outcome = snoozeReminder(db, userId, button.id, ms, now);
    switch (outcome) {
      case 'ok':
        return done(`Snoozed #${button.id} for ${durationText(ms)}, ${discordTime(now + ms)}`);
      case 'cap':
        return refuse(
          `You already have ${reminderLimits.maxPendingPerUser} pending reminders. Cancel one with /remind cancel first.`,
        );
      case 'not-snoozable':
        return refuse('This reminder cannot be snoozed.');
      case 'not-yours':
        return refuse('This reminder is not yours.');
      default:
        return refuse('This reminder is gone.');
    }
  }
}
