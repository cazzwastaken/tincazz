import { type ChatInputCommandInteraction, type Guild, MessageFlags } from 'discord.js';
import type { Db } from '../../db/index.js';
import { track } from '../../shutdown.js';
import { mentionList, plural } from '../logs/card-kit.js';
import { staffText } from '../moderation/staff-text.js';
import { type ConfirmAction, confirmPrompt, holdConfirm } from '../ui/confirm.js';
import { accents, card, cardReply } from '../ui/index.js';
import { onePerServer } from './authority.js';
import { checkMassBan, type LeftOut, leftOutLines } from './check.js';
import { raidLimits } from './config.js';
import { type MassBanRequest, runMassBan } from './run.js';
import { parseRaidTargets, type RaidTargets } from './targets.js';

const clip = (text: string, max: number) => {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, max).join('')}…` : text;
};

/** The entries that were not user IDs or mentions, quoted as typed. */
function invalidLine(invalid: readonly string[]): string {
  const { invalidShown, invalidLength } = raidLimits;
  const shown = invalid.slice(0, invalidShown).map((raw) => staffText(clip(raw, invalidLength)));
  const more = invalid.length - shown.length;
  return `**Not a user ID or mention (${invalid.length}):** ${shown.join(' , ')}${more > 0 ? ` and ${more} more` : ''}`;
}

function promptLines(
  { reason, deleteHours, ids }: MassBanRequest,
  { invalid, duplicates }: RaidTargets,
  leftOut: LeftOut,
): string[] {
  return [
    `**Ban ${plural(ids.length, 'user')}?**`,
    mentionList(ids, raidLimits.usersShown),
    `**Reason:** ${staffText(clip(reason, raidLimits.reasonShown))}`,
    deleteHours > 0
      ? `**Messages:** the last ${plural(deleteHours, 'hour')} of theirs are deleted.`
      : '**Messages:** kept.',
    'The bans are permanent. Nobody gets a DM, so nobody gets an **Appeal** button. Each user gets their own case; the mod log gets one card.',
    ...(leftOut.size > 0 ? ['**Left out:**', ...leftOutLines(leftOut)] : []),
    ...(invalid.length > 0 ? [invalidLine(invalid)] : []),
    ...(duplicates > 0
      ? [`${plural(duplicates, 'repeated entry', 'repeated entries')} ignored.`]
      : []),
    'Everything is checked again when you confirm. Anyone who can no longer be banned is skipped and listed.',
  ];
}

const banBusy = 'A mass ban is already running in this server. Try again when it finishes.';

/** Confirm on the prompt: every check again, then the one request. A shutdown waits for it. */
export const massBanConfirm: ConfirmAction<MassBanRequest> = {
  kind: 'raid-ban',
  async run(interaction, request, db) {
    const { guild, user, client } = interaction;
    const result = await track(
      onePerServer('ban', guild.id, () => runMassBan(db, guild, user.id, client.user.id, request)),
    );
    return result ?? { ok: false, text: banBusy };
  },
};

/** `/raid ban`: checks the list and asks. Nothing changes until the caller confirms. */
export async function raidBanCommand(
  interaction: ChatInputCommandInteraction,
  db: Db,
): Promise<unknown> {
  const guild = interaction.guild as Guild;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const refuse = (...lines: string[]) =>
    interaction.editReply(cardReply(card(accents.error, lines.join('\n'))));

  const targets = parseRaidTargets(interaction.options.getString('users', true));
  const { ids, invalid } = targets;
  if (ids.length === 0) {
    return refuse(
      'There is no user ID or mention in that list. Paste IDs or mentions, split by spaces, commas or new lines.',
    );
  }
  if (ids.length > raidLimits.maxTargets) {
    return refuse(
      `That list has ${plural(ids.length, 'user')}, and Discord takes at most ${raidLimits.maxTargets} at once. Nobody was banned. Split the list.`,
    );
  }
  const leftOut: LeftOut = new Map();
  const actorId = interaction.user.id;
  const checked = await checkMassBan(db, guild, actorId, interaction.client.user.id, ids, leftOut);
  if (typeof checked === 'string') return refuse(checked);
  if (checked.ready.length === 0) {
    return refuse(
      'Nobody on that list can be banned.',
      ...leftOutLines(leftOut),
      ...(invalid.length > 0 ? [invalidLine(invalid)] : []),
    );
  }
  const request: MassBanRequest = {
    token: interaction.id,
    ids: checked.ready,
    reason: interaction.options.getString('reason')?.trim() || 'No reason provided.',
    deleteHours: interaction.options.getInteger('delete-hours') ?? 0,
  };
  const expiresAt = holdConfirm(massBanConfirm, request.token, {
    guildId: guild.id,
    actorId,
    data: request,
  });
  return interaction.editReply(
    cardReply(
      confirmPrompt('raid-ban', request.token, {
        lines: promptLines(request, targets, leftOut),
        label: `Ban ${plural(request.ids.length, 'user')}`,
        expiresAt,
      }),
    ),
  );
}
