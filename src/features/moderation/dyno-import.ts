import { setTimeout as delay } from 'node:timers/promises';
import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
  type RESTGetAPIChannelMessagesResult,
  Routes,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { quarantineRefusal } from '../antinuke/store.js';
import { settingsNeedsManageServer } from '../settings/cards.js';
import { accents, card, cardReply } from '../ui/index.js';
import { type DynoCaseInput, type DynoImportResult, recordDynoCases } from './cases.js';
import { parseDynoMessage } from './dyno-parser.js';
import { canReadDynoSource } from './import-source.js';
import { authorizeModerator } from './member-authority.js';
import { parseModerationUserId } from './member-inputs.js';

const scanLimit = 100;
const scanBudgetMs = 15_000;
const noScan = "I couldn't complete the Dyno scan. No cases were saved; try the same batch again.";

async function sourceProblem(guild: Guild, actorId: string, channelId: string) {
  const actor = await authorizeModerator(guild, actorId, 'history');
  if (typeof actor === 'string') return actor;
  if (actor.id !== guild.ownerId && !actor.permissions.has(PermissionFlagsBits.ManageGuild)) {
    return settingsNeedsManageServer;
  }
  if (!(await canReadDynoSource(guild, actor, channelId))) {
    return 'Choose a text or announcement channel in this server where you and I both have View Channel and Read Message History.';
  }
  return undefined;
}

async function readBatch(guild: Guild, actorId: string, channelId: string, before: string | null) {
  const controller = new AbortController();
  const { signal } = controller;
  const timeout = delay(scanBudgetMs, noScan, { signal });
  const scan = async () => {
    const problem = await sourceProblem(guild, actorId, channelId);
    if (problem) return problem;
    signal.throwIfAborted();
    const query = new URLSearchParams({ limit: String(scanLimit) });
    if (before) query.set('before', before);
    const messages = (await guild.client.rest.get(Routes.channelMessages(channelId), {
      query,
      signal,
    })) as RESTGetAPIChannelMessagesResult;
    signal.throwIfAborted();
    // Permission changes during a scan must not expose even its counts or save its results.
    return (await sourceProblem(guild, actorId, channelId)) ?? messages;
  };
  try {
    return await Promise.race([scan(), timeout]);
  } catch {
    return noScan;
  } finally {
    controller.abort();
  }
}

/** A preview by default. The only Discord writes are to the ephemeral interaction response. */
export async function dynoImportCommand(interaction: ChatInputCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  // The reply stays ephemeral: the report is only for the moderator who asked for it.
  const reply = (text: string, accent: number = accents.error) =>
    interaction.editReply({
      ...cardReply(card(accent, text)),
      allowedMentions: { parse: [] },
    });
  const { guild, options } = interaction;
  if (!guild) return reply('Run this in a server where I am installed.');
  const quarantined = quarantineRefusal(db, guild.id, interaction.user.id);
  if (quarantined) return reply(quarantined);
  const { id: channelId } = options.getChannel('channel', true);
  const dryRun = options.getBoolean('dry-run') !== false;
  const before = options.getString('before');
  if (before !== null && !parseModerationUserId(before)) {
    return reply('Use the exact `before` message ID from a previous report.');
  }
  const messages = await readBatch(guild, interaction.user.id, channelId, before);
  if (typeof messages === 'string') return reply(messages);

  const cases: DynoCaseInput[] = [];
  const unsupported = new Map<string, number>();
  let unknown = 0;
  let unrelated = 0;
  for (const message of messages) {
    const parsed = parseDynoMessage(message, guild.id, channelId);
    switch (parsed.kind) {
      case 'case':
        cases.push(parsed.entry);
        break;
      case 'unsupported':
        unsupported.set(parsed.action, (unsupported.get(parsed.action) ?? 0) + 1);
        break;
      case 'unknown':
        unknown++;
        break;
      case 'unrelated':
        unrelated++;
        break;
    }
  }
  let result: DynoImportResult;
  try {
    result = recordDynoCases(db, guild.id, channelId, cases, dryRun);
  } catch {
    // A database error may contain private reasons as SQL parameters.
    return reply("I couldn't check or save the case history. No cases were saved.");
  }
  const skipped = [...unsupported].map(([action, count]) => `${action}: ${count}`).join(', ');
  const last = messages.at(-1);
  return reply(
    [
      dryRun ? '**Dyno import preview** — nothing saved.' : '**Dyno history import**',
      `Scanned: **${messages.length}** · ${dryRun ? 'Would import' : 'Imported'}: **${result.added}** · Already imported: **${result.duplicates}**`,
      `Unrecognised Dyno messages: **${unknown}** · Not original Dyno messages: **${unrelated}**`,
      `Unsupported actions: ${skipped || 'none'}.`,
      messages.length === scanLimit && last
        ? `To check older messages, run again in this channel with \`before:${last.id}\`.`
        : 'Reached the end of the available history for this scan.',
    ].join('\n'),
    accents.brand,
  );
}
