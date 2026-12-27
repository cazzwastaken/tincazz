import type { Command } from '@sapphire/framework';
import {
  AttachmentBuilder,
  type ChatInputCommandInteraction,
  FileBuilder,
  MessageFlags,
} from 'discord.js';
import { cooldownTaken } from '../../cooldown.js';
import type { Db } from '../../db/index.js';
import { accents, card, cardReply, errorReply, withFiles } from '../ui/index.js';
import { privacyExport } from './config.js';
import { buildExport, type ExportFile } from './file.js';

export const exportMessages = {
  running: 'Your file is already being made. It arrives where you asked for it.',
  busy: 'Other people are getting their file right now. Try again in a minute.',
  failed: "I couldn't make your file. The error has been logged. You can try again now.",
  notSent:
    "I couldn't send your file here. Files may be turned off in this channel: try again in a DM with me.",
} as const;

/** Users whose file is being made. In memory: a restart ends the export with it. */
const running = new Set<string>();

/** The card a file is sent with. */
export function exportCard(file: ExportFile) {
  const lines = [
    '### Your data',
    'This file holds what I store about you, in every server. Only you can see it.',
  ];
  if (file.name.endsWith('.gz')) {
    lines.push('It is large, so it is compressed: open it on a computer to unpack it.');
  }
  if (file.truncated) {
    lines.push('Not everything fit. The end of the file says which older entries are missing.');
  }
  lines.push('-# Anyone you give it to can read it. The `readme` at its start explains each part.');
  return withFiles(
    card(accents.brand, lines.join('\n')).addFileComponents(
      new FileBuilder().setURL(`attachment://${file.name}`),
    ),
    new AttachmentBuilder(file.data, { name: file.name }),
  );
}

/**
 * `/privacy export`. The user is always the one who ran the command and the reply is always
 * private. Nothing is stored, so a crash or a lost reply only means running it again. The cooldown
 * is given back whenever no file was delivered.
 */
export async function sendExport(
  command: Command,
  db: Db,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const userId = interaction.user.id;
  const giveBack = cooldownTaken(command, userId);
  if (running.has(userId)) {
    await interaction.reply(errorReply(exportMessages.running));
    return;
  }
  if (running.size >= privacyExport.maxConcurrent) {
    giveBack();
    await interaction.reply(errorReply(exportMessages.busy));
    return;
  }
  running.add(userId);
  let delivered = false;
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let file: ExportFile;
    try {
      file = await buildExport(db, userId, Date.now());
    } catch (error) {
      command.container.logger.error('Could not build a data export:', error);
      await interaction.editReply(failure(exportMessages.failed));
      return;
    }
    try {
      await interaction.editReply(cardReply(exportCard(file)));
      delivered = true;
    } catch (error) {
      command.container.logger.warn(
        `Could not send a data export of ${file.data.length} bytes: ${error instanceof Error ? error.message : String(error)}`,
      );
      await interaction.editReply(failure(exportMessages.notSent));
    }
  } finally {
    running.delete(userId);
    if (!delivered) giveBack();
  }
}

/** An error card for the deferred reply, which is private already. */
function failure(text: string) {
  return cardReply(card(accents.error, text));
}
