import type { ChatInputCommandInteraction } from 'discord.js';
import type { Db } from '../../db/index.js';
import { logConfig } from '../logs/send.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import type { SettingsDeps } from './deps.js';
import { defaultPrefix, parsePrefix, setStoredPrefix, storedPrefix } from './prefix.js';

/**
 * `/settings prefix set` and `clear`. Slash only, so a prefix staff can't type (or forgot) never
 * locks them out of changing it back. Manage Server and the quarantine check run in `/settings`.
 */

const done = (interaction: ChatInputCommandInteraction, text: string) =>
  interaction.reply(cardReply(card(accents.brand, text), { ephemeral: true }));

const slashNote = 'Slash commands and `@Tincazz` mentions work as before.';

/** `/settings prefix set prefix:` */
export async function prefixSetCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const guildId = interaction.guildId as string;
  const fallback = defaultPrefix();
  const parsed = parsePrefix(interaction.options.getString('prefix', true), fallback);
  if (!parsed.ok) return interaction.reply(errorReply(parsed.error));
  const current = storedPrefix(db, guildId);
  if (parsed.prefix === null) {
    // Setting the default is a reset: nothing of the server's own is stored.
    if (current === undefined) {
      return interaction.reply(errorReply(`Prefix commands here already use \`${fallback}\`.`));
    }
    return clearPrefix(interaction, db, current, fallback);
  }
  if (current === parsed.prefix) {
    return interaction.reply(errorReply(`Prefix commands here already use \`${current}\`.`));
  }
  const now = Date.now();
  setStoredPrefix(db, guildId, parsed.prefix, now);
  void logConfig(
    guildId,
    {
      type: 'prefix_set',
      actorId: interaction.user.id,
      prefix: parsed.prefix,
      ...(current ? { previous: current } : {}),
      defaultPrefix: fallback,
    },
    now,
  );
  return done(
    interaction,
    [
      `Prefix commands here now start with \`${parsed.prefix}\`, like \`${parsed.prefix}help\`. \`${current ?? fallback}\` no longer runs them.`,
      `${slashNote} \`/settings prefix clear\` goes back to \`${fallback}\`.`,
    ].join('\n'),
  );
}

/** `/settings prefix clear` */
export async function prefixClearCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
): Promise<unknown> {
  const fallback = defaultPrefix();
  const current = storedPrefix(db, interaction.guildId as string);
  if (current === undefined) {
    return interaction.reply(
      errorReply(`This server already uses the default prefix \`${fallback}\`.`),
    );
  }
  return clearPrefix(interaction, db, current, fallback);
}

function clearPrefix(
  interaction: ChatInputCommandInteraction,
  db: Db,
  previous: string,
  fallback: string,
): Promise<unknown> {
  const guildId = interaction.guildId as string;
  const now = Date.now();
  setStoredPrefix(db, guildId, null, now);
  void logConfig(
    guildId,
    { type: 'prefix_cleared', actorId: interaction.user.id, previous, defaultPrefix: fallback },
    now,
  );
  return done(
    interaction,
    `Prefix commands here use the default \`${fallback}\` again, like \`${fallback}help\`. \`${previous}\` no longer runs them. ${slashNote}`,
  );
}
