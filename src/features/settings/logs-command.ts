import { type ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import {
  type ConfigEvent,
  configLogCard,
  type LogKind,
  logConfig,
  sendLog,
} from '../logs/index.js';
import { accents, card, cardReply, errorReply } from '../ui/index.js';
import { settingsNeedsManageServer } from './cards.js';
import type { SettingsDeps } from './deps.js';
import {
  type LogRoute,
  updateJoinLogs,
  updateLogDestination,
  updateMessageLogging,
} from './log-settings.js';
import { setLogChannel } from './store.js';

/** The `/settings logs` subcommands; the writes they share with `/setup` are in `log-settings.ts`. */

export async function logsSetCommand(
  interaction: ChatInputCommandInteraction,
  { db, logger }: SettingsDeps,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const route = interaction.options.getString('type', true) as LogRoute;
  const channel = interaction.options.getChannel('channel', true);
  const result = await updateLogDestination(
    {
      db,
      getGuild: () => interaction.guild,
      manageServerText: settingsNeedsManageServer,
      actorId: interaction.user.id,
    },
    route,
    channel.id,
    (message) => logger.warn(message),
  );
  return interaction.editReply(
    cardReply(card(result.ok ? accents.brand : accents.error, result.text)),
  );
}

export async function logsClearCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  const kind = interaction.options.getString('type', true) as LogKind;
  const guildId = interaction.guildId as string;
  const now = Date.now();
  const previous = setLogChannel(db, guildId, kind, null, now);
  if (!previous) {
    return interaction.reply(errorReply(`The ${kind} log isn't set.`));
  }

  const event: ConfigEvent = {
    type: 'log_channel_cleared',
    actorId: interaction.user.id,
    kind,
    fromChannelId: previous,
  };
  if (kind === 'config') {
    // The old config destination is the only one that should receive its own clear notice.
    void sendLog(previous, configLogCard(event, now));
  } else {
    void logConfig(guildId, event, now);
  }
  return interaction.reply(
    cardReply(card(accents.brand, `Cleared the ${kind} log.`), { ephemeral: true }),
  );
}

export async function logsJoinsCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await updateJoinLogs(
    {
      db,
      getGuild: () => interaction.guild,
      manageServerText: settingsNeedsManageServer,
      actorId: interaction.user.id,
    },
    interaction.options.getBoolean('enabled', true),
  );
  return interaction.editReply(
    cardReply(card(result.ok ? accents.brand : accents.error, result.text)),
  );
}

export async function logsMessagesCommand(
  interaction: ChatInputCommandInteraction,
  { db }: SettingsDeps,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await updateMessageLogging(
    {
      db,
      getGuild: () => interaction.guild,
      manageServerText: settingsNeedsManageServer,
      actorId: interaction.user.id,
    },
    interaction.options.getString('mode', true),
  );
  return interaction.editReply(
    cardReply(card(result.ok ? accents.brand : accents.error, result.text)),
  );
}
