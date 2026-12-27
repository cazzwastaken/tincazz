import {
  type ChatInputCommandInteraction,
  type Guild,
  GuildFeature,
  type IncidentActions,
  MessageFlags,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { nukeAllowance } from '../antinuke/detect.js';
import { quarantineRefusal } from '../antinuke/store.js';
import { moderationDurationHints, parseModerationDuration } from '../duration/index.js';
import { plural, time } from '../logs/card-kit.js';
import { logMod } from '../logs/index.js';
import { classifyDiscordError } from '../moderation/discord-errors.js';
import { accents, card, cardReply } from '../ui/index.js';
import { onePerServer, raidAuthority, raidBotProblem, raidStaffProblem } from './authority.js';

export const pauseTargets = ['both', 'invites', 'dms'] as const;
export type PauseTarget = (typeof pauseTargets)[number];

/** When each pause ends; undefined when it is not paused. */
interface PauseState {
  invites?: number;
  dms?: number;
}

/** Discord keeps the end of a pause that is over, so a past time means not paused. */
export function pauseState(data: IncidentActions | null, now: number): PauseState {
  const running = (until: Date | null | undefined) => {
    const ms = until?.getTime() ?? 0;
    return ms > now ? ms : undefined;
  };
  return { invites: running(data?.invitesDisabledUntil), dms: running(data?.dmsDisabledUntil) };
}

const relative = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;
const until = (ms: number) => `paused until ${time(ms)} (${relative(ms)})`;
const invitesOff = (guild: Guild) => guild.features.includes(GuildFeature.InvitesDisabled);

function stateLines(guild: Guild, { invites, dms }: PauseState): string[] {
  return [
    `**Invites:** ${invites ? until(invites) : 'not paused'}`,
    // A separate switch with no end, which these commands neither set nor clear.
    ...(invitesOff(guild)
      ? [
          '⚠️ Invites are also paused without an end in Server Settings > Invites. Turn that off there.',
        ]
      : []),
    `**DMs between members:** ${dms ? until(dms) : 'not paused'}`,
  ];
}

const effects = {
  invites: 'While invites are paused, nobody can join with an invite.',
  dms: "While DMs are paused, members who aren't friends can't DM each other through this server.",
  members: 'Members already here stay, and can still post. Discord ends a pause by itself.',
} as const;

const pauseBusy = 'Someone else is changing the pause right now. Try again in a moment.';

/** `/raid pause` and `/raid resume`. The pause lives in Discord, so a restart changes nothing. */
async function changePause(
  interaction: ChatInputCommandInteraction,
  db: Db,
  end: number | null,
): Promise<{ ok: boolean; lines: string[] }> {
  const guild = interaction.guild as Guild;
  const actorId = interaction.user.id;
  const what = (interaction.options.getString('what') ?? 'both') as PauseTarget;
  const picked = { invites: what !== 'dms', dms: what !== 'invites' };
  const refuse = (...lines: string[]) => ({ ok: false, lines });

  const authority = await raidAuthority(db, guild, actorId, interaction.client.user.id, 'pause');
  if (typeof authority === 'string') return refuse(authority);
  const now = Date.now();
  const before = pauseState(guild.incidentsData, now);
  if (end === null && !(picked.invites && before.invites) && !(picked.dms && before.dms)) {
    return refuse('There is nothing to resume.', ...stateLines(guild, before));
  }
  let after: PauseState;
  try {
    // Both are sent, so the one staff did not pick keeps its end.
    const result = await guild.setIncidentActions({
      invitesDisabledUntil: picked.invites ? end : (before.invites ?? null),
      dmsDisabledUntil: picked.dms ? end : (before.dms ?? null),
    });
    after = pauseState(result, now);
  } catch (error) {
    return refuse(
      classifyDiscordError(error) === 'refused'
        ? 'Discord refused the change, so nothing changed.'
        : "Discord didn't confirm the change. Check with `/raid status` before you try again.",
    );
  }
  void logMod(guild.id, {
    type: 'raid_pause',
    actorId,
    ...(end === null ? {} : { until: end }),
    invites: picked.invites && (end !== null || before.invites !== undefined),
    dms: picked.dms && (end !== null || before.dms !== undefined),
  });
  return {
    ok: true,
    lines: [
      ...stateLines(guild, after),
      ...(end === null
        ? []
        : [
            ...(picked.invites ? [effects.invites] : []),
            ...(picked.dms ? [effects.dms] : []),
            effects.members,
            'End it early with `/raid resume`.',
          ]),
    ],
  };
}

async function answerPause(interaction: ChatInputCommandInteraction, db: Db, end: number | null) {
  const result = (await onePerServer('pause', interaction.guildId as string, () =>
    changePause(interaction, db, end),
  )) ?? { ok: false, lines: [pauseBusy] };
  return interaction.editReply(
    cardReply(card(result.ok ? accents.brand : accents.error, result.lines.join('\n'))),
  );
}

export async function raidPauseCommand(interaction: ChatInputCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const ms = parseModerationDuration(interaction.options.getString('duration', true), 'pause');
  if (ms === null) {
    return interaction.editReply(cardReply(card(accents.error, moderationDurationHints.pause)));
  }
  // From Discord's own clock, so a host clock running ahead can't push 24 hours past its limit.
  return answerPause(interaction, db, interaction.createdTimestamp + ms);
}

export async function raidResumeCommand(interaction: ChatInputCommandInteraction, db: Db) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  return answerPause(interaction, db, null);
}

/** `/raid status`: a read, so it still answers when the bot itself lacks a permission. */
export async function raidStatusCommand(interaction: ChatInputCommandInteraction, db: Db) {
  const guild = interaction.guild as Guild;
  const actorId = interaction.user.id;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const refuse = (text: string) => interaction.editReply(cardReply(card(accents.error, text)));
  const [actor, bot, guildRead] = await Promise.all([
    guild.members.fetch({ user: actorId, force: true }).catch(() => undefined),
    guild.members.fetch({ user: interaction.client.user.id, force: true }).catch(() => undefined),
    guild.fetch().then(
      () => true,
      () => false,
    ),
  ]);
  const problem = raidStaffProblem(db, guild.id, actorId, actor, 'status');
  if (problem) return refuse(problem);
  if (!guildRead) return refuse("I couldn't read this server from Discord. Try again.");
  const { incidentsData } = guild;
  const allowance = nukeAllowance(guild, actorId);
  const banProblem = quarantineRefusal(db, guild.id, actorId) ?? raidBotProblem(bot, 'ban');
  const lines = [
    ...stateLines(guild, pauseState(incidentsData, Date.now())),
    ...(incidentsData?.raidDetectedAt
      ? [`**Discord last saw a raid:** ${relative(incidentsData.raidDetectedAt.getTime())}`]
      : []),
    ...(incidentsData?.dmSpamDetectedAt
      ? [`**Discord last saw DM spam:** ${relative(incidentsData.dmSpamDetectedAt.getTime())}`]
      : []),
    allowance
      ? `**\`/raid ban\`:** anti-nuke leaves you ${allowance.left === 0 ? 'no bans' : plural(allowance.left, 'ban')} right now (it acts at ${allowance.threshold} actions in ${allowance.windowSeconds} seconds).`
      : '**`/raid ban`:** anti-nuke sets you no limit.',
    ...(banProblem ? [`⚠️ ${banProblem}`] : []),
  ];
  return interaction.editReply(cardReply(card(accents.brand, lines.join('\n'))));
}
