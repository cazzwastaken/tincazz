import { container } from '@sapphire/framework';
import {
  ActionRowBuilder,
  ButtonBuilder,
  type ButtonInteraction,
  ButtonStyle,
  type ContainerBuilder,
  MessageFlags,
} from 'discord.js';
import type { Db } from '../../db/index.js';
import { accents, card } from './index.js';

/**
 * The Confirm/Cancel prompt of a destructive staff command. The command holds what it was asked
 * to do under a token (its interaction ID) for `confirmTtlMs` and answers with a private prompt;
 * only the member who ran it can press Confirm, once, and the action checks their permissions
 * again before it does anything. Held in memory: a restart drops the prompt, never half an action.
 */

/** Every prompt there is: a new one adds its name here and its action to `confirm-buttons.ts`. */
export const confirmKinds = [
  'role',
  'giveaway',
  'panel',
  'category',
  'raid-ban',
  'rolepanel',
] as const;
export type ConfirmKind = (typeof confirmKinds)[number];

/** A Confirm or Cancel press. The token is the command's interaction ID. */
export interface ConfirmButtonId {
  choice: 'confirm' | 'cancel';
  kind: ConfirmKind;
  token: string;
}

const prefix = 'cf';
const choiceCodes = { confirm: 'y', cancel: 'n' } as const;
const snowflake = /^[1-9]\d{0,19}$/u;

/** `cf:<y|n>:<kind>:<token>`. */
export function encodeConfirmId({ choice, kind, token }: ConfirmButtonId): string {
  return `${prefix}:${choiceCodes[choice]}:${kind}:${token}`;
}

/** Decodes a confirm button ID; undefined for anything else. Never throws. */
export function decodeConfirmId(customId: string): ConfirmButtonId | undefined {
  const parts = customId.split(':');
  if (parts.length !== 4 || parts[0] !== prefix) return undefined;
  const [, code, rawKind, token] = parts as [string, string, string, string];
  const choice = code === 'y' ? 'confirm' : code === 'n' ? 'cancel' : undefined;
  const kind = confirmKinds.find((name) => name === rawKind);
  if (!choice || !kind || !snowflake.test(token)) return undefined;
  return { choice, kind, token };
}

/** What a confirmed action answers: the text that replaces the prompt. */
export interface ConfirmOutcome {
  ok: boolean;
  text: string;
}

/**
 * What Confirm does for one kind of prompt. `run` gets the pressing interaction (already
 * acknowledged) and checks everything again: the prompt may be two minutes old.
 */
export interface ConfirmAction<T> {
  kind: ConfirmKind;
  run(interaction: ButtonInteraction<'cached'>, data: T, db: Db): Promise<ConfirmOutcome>;
}

interface Held {
  kind: ConfirmKind;
  guildId: string;
  actorId: string;
  data: unknown;
  expiresAt: number;
}

declare module '@sapphire/pieces' {
  interface Container {
    /** Staff actions awaiting Confirm, by command interaction ID, oldest first. Lost on restart. */
    confirmRequests?: Map<string, Held>;
  }
}

/** How long the Confirm button works. */
export const confirmTtlMs = 2 * 60_000;
/** At most this many prompts are held; the oldest are dropped first. */
const pendingLimit = 200;

// Held on the container so every loaded copy of this module (pieces included) shares one state.
const pending = (): Map<string, Held> => {
  container.confirmRequests ??= new Map();
  return container.confirmRequests;
};

/** Holds `data` for `action` under `token`; returns when the prompt expires. */
export function holdConfirm<T>(
  action: ConfirmAction<T>,
  token: string,
  request: { guildId: string; actorId: string; data: T },
  now = Date.now(),
): number {
  const entries = pending();
  const expiresAt = now + confirmTtlMs;
  entries.set(token, { ...request, kind: action.kind, expiresAt });
  for (const [id, entry] of entries) {
    if (entries.size <= pendingLimit && entry.expiresAt > now) break;
    entries.delete(id);
  }
  return expiresAt;
}

function peek(token: string, now: number): Held | undefined {
  const entry = pending().get(token);
  if (entry && entry.expiresAt <= now) {
    pending().delete(token);
    return undefined;
  }
  return entry;
}

export interface ConfirmPromptOptions {
  /** What will happen, in the prompt's own words: what is lost and what stays. */
  lines: string[];
  /** The Confirm button's label: the action, such as `Delete panel`. */
  label: string;
  /** The other button's label, when `Cancel` would read as the action itself. */
  cancelLabel?: string;
  expiresAt: number;
}

/** The prompt card with its Confirm and Cancel buttons. */
export function confirmPrompt(
  kind: ConfirmKind,
  token: string,
  { lines, label, cancelLabel = 'Cancel', expiresAt }: ConfirmPromptOptions,
): ContainerBuilder {
  const text = [
    ...lines,
    `-# Confirm <t:${Math.ceil(expiresAt / 1000)}:R> or nothing changes.`,
  ].join('\n');
  return card(accents.gold, text).addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(encodeConfirmId({ choice: 'confirm', kind, token }))
        .setLabel(label)
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(encodeConfirmId({ choice: 'cancel', kind, token }))
        .setLabel(cancelLabel)
        .setStyle(ButtonStyle.Secondary),
    ),
  );
}

export const confirmExpired = 'This request expired or was already used. Nothing changed.';
export const confirmNotYours =
  'Only the staff member who ran the command can confirm or cancel it.';
export const confirmCancelled = 'Cancelled. Nothing changed.';

const finish = (accent: number, text: string) => ({
  components: [card(accent, text)],
  allowedMentions: { parse: [] as never[] },
});

/**
 * A Confirm or Cancel press. Only the member who ran the command can press it, once, before it
 * expires; the request is taken before the action runs, so a second press finds nothing.
 */
export async function confirmButton(
  interaction: ButtonInteraction,
  id: ConfirmButtonId,
  // Each action takes its own data; `holdConfirm` is what pairs them by kind.
  actions: readonly ConfirmAction<never>[],
  db: Db,
  now = Date.now(),
): Promise<unknown> {
  if (!interaction.inCachedGuild()) {
    return interaction.reply({
      components: [card(accents.error, confirmExpired)],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }
  const request = peek(id.token, now);
  const action = actions.find((candidate) => candidate.kind === id.kind);
  if (!request || !action || request.kind !== id.kind || request.guildId !== interaction.guildId) {
    return interaction.update(finish(accents.error, confirmExpired));
  }
  if (interaction.user.id !== request.actorId) {
    return interaction.reply({
      components: [card(accents.error, confirmNotYours)],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
  }
  pending().delete(id.token);
  if (id.choice === 'cancel') return interaction.update(finish(accents.brand, confirmCancelled));
  await interaction.deferUpdate();
  const outcome = await action.run(interaction, request.data as never, db);
  return interaction.editReply(finish(outcome.ok ? accents.brand : accents.error, outcome.text));
}
