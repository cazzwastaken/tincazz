import type { ChatInputCommandInteraction } from 'discord.js';
import { logConfig } from '../logs/index.js';
import type { SettingsDeps } from '../settings/deps.js';
import {
  type ModerationDmDefaults,
  moderationDmDefaults,
  setModerationDmDefaults,
} from '../settings/store.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';

/** How the DM defaults read in replies, `/settings show` and the config log. */
export function dmDefaultsText({ notify, includeReason }: ModerationDmDefaults): string {
  if (!notify) return 'off';
  return includeReason ? 'on, with the reason' : 'on, without the reason';
}

/** `/settings moderation dm`: whether the moderation commands DM members, and with the reason, unless told otherwise. */
export async function moderationDmCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const guildId = interaction.guildId as string;
  const notify = interaction.options.getBoolean('notify') ?? undefined;
  const includeReason = interaction.options.getBoolean('include-reason') ?? undefined;
  const current = moderationDmDefaults(db, guildId);
  if (notify === undefined && includeReason === undefined) {
    return interaction.reply(
      errorReply(
        `DMs to punished members are **${dmDefaultsText(current)}**. Set \`notify\` or \`include-reason\` to change that.`,
      ),
    );
  }
  const to = {
    notify: notify ?? current.notify,
    includeReason: includeReason ?? current.includeReason,
  };
  if (to.notify === current.notify && to.includeReason === current.includeReason) {
    return interaction.reply(
      errorReply(`DMs to punished members are already **${dmDefaultsText(current)}**.`),
    );
  }
  const now = Date.now();
  const from = setModerationDmDefaults(db, guildId, to, now);
  void logConfig(
    guildId,
    { type: 'moderation_dm_changed', actorId: interaction.user.id, from, to },
    now,
  );
  return interaction.reply(
    cardReply(
      card(
        accents.brand,
        `DMs to warned, timed out, kicked or banned members are now **${dmDefaultsText(to)}**. Staff can still choose per action with \`notify\` and \`include-reason\`. Notes never send a DM.`,
      ),
      { ephemeral: true },
    ),
  );
}
