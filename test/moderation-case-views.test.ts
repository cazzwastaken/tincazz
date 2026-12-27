import { container } from '@sapphire/framework';
import { ComponentType, MessageFlags, PermissionsBitField } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Db } from '../src/db/index.js';
import { withAppealButton } from '../src/features/appeals/cards.js';
import { caseNotice, showCase, showHistory } from '../src/features/moderation/case-views.js';
import { finishCase, reserveCase } from '../src/features/moderation/cases.js';
import { noticeMessage } from '../src/features/moderation/member-notify.js';
import { accents } from '../src/features/ui/index.js';
import { cardButtons, cardText } from './support/card.js';
import { testDatabase } from './support/db.js';

const guildId = 'guild-a';
const actorId = 'staff-a';
const targetId = 'member-a';

const input = {
  guildId,
  interactionId: 'interaction-a',
  actorId,
  targetId,
  action: 'ban',
  reason: 'Reported spam',
  createdAt: 1234,
} as const;

let db: Db;
beforeEach(() => {
  db = testDatabase();
  container.db = db;
});
afterEach(() => closeDatabase(db));

/** The server as the history view reads it: the actor, the bot and one readable channel. */
const guild = {
  id: guildId,
  channels: {
    fetch: vi.fn(async () => new Map()),
  },
  members: {
    fetchMe: vi.fn(async () => ({ id: 'bot', permissions: new PermissionsBitField(0n) })),
  },
} as never;

const actor = {
  id: actorId,
  permissions: new PermissionsBitField(0n),
} as never;

describe('the case card', () => {
  it('shows the case, its target, its moderator and its reason, as one card', () => {
    const { entry } = reserveCase(db, { ...input, status: 'applied' });
    const view = showCase(db, entry);

    expect(view.flags).toBe(MessageFlags.IsComponentsV2);
    expect(view.components).toHaveLength(1);
    const text = cardText(view);
    expect(text).toContain(`## Case #${entry.id} — ban`);
    expect(text).toContain('**Status:** applied');
    expect(text).toContain(`**Target:** <@${targetId}> (\`${targetId}\`)`);
    expect(text).toContain(`**Moderator:** <@${actorId}> (\`${actorId}\`)`);
    expect(text).toContain('**Reason:** Reported spam');
  });

  it('accents the card by how the case ended', () => {
    const applied = reserveCase(db, { ...input, interactionId: 'a', status: 'applied' }).entry;
    const failed = finishCase(
      db,
      guildId,
      reserveCase(db, { ...input, interactionId: 'b' }).entry.id,
      'failed',
    );

    expect(applied).toBeDefined();
    expect(failed).toBeDefined();
    if (!failed) throw new Error('Missing case');
    expect(showCase(db, applied).components[0]?.toJSON().accent_color).toBe(accents.win);
    expect(showCase(db, failed).components[0]?.toJSON().accent_color).toBe(accents.error);
  });

  it('warns when the Discord result is not confirmed', () => {
    const { entry } = reserveCase(db, { ...input });
    const text = cardText(showCase(db, entry));
    expect(text).toContain('The Discord result is not confirmed');
  });

  it('keeps a note apart from a reason, and never shows the note in history', async () => {
    const note = reserveCase(db, {
      ...input,
      action: 'note',
      interactionId: 'note',
      reason: 'watch this one',
      status: 'applied',
    }).entry;
    expect(cardText(showCase(db, note))).toContain('**Staff note:** watch this one');

    const view = await showHistory(db, guild, actor, targetId, false);
    expect(cardText(view)).toContain('*(note text in the case)*');
    expect(cardText(view)).not.toContain('watch this one');
  });
});

describe('the history card', () => {
  it('lists the cases of the member and says how to open one', async () => {
    reserveCase(db, { ...input, action: 'warn', interactionId: 'w', status: 'applied' });
    reserveCase(db, { ...input, action: 'note', interactionId: 'n', status: 'applied' });

    const view = await showHistory(db, guild, actor, targetId, false);
    expect(view.flags).toBe(MessageFlags.IsComponentsV2);
    const text = cardText(view);
    expect(text).toContain(`## Moderation history for <@${targetId}> (\`${targetId}\`)`);
    expect(text).toContain('#1 · warn · applied');
    expect(text).toContain('#2 · note · applied');
    expect(text).toContain('-# Open one with `/case`.');
  });

  it('puts the Older and Newer buttons inside the card, and only when there is a page', async () => {
    const single = await showHistory(db, guild, actor, targetId, false);
    expect(cardButtons(single)).toEqual([]);

    for (let i = 1; i <= 12; i++) {
      reserveCase(db, {
        ...input,
        interactionId: `seed${i}`,
        action: 'warn',
        reason: 'Seed warning',
        createdAt: 1,
        status: 'applied',
      });
    }
    const paged = await showHistory(db, guild, actor, targetId, false);
    // Both buttons are in the card's row, and only Older is live on the newest page.
    const rows = paged.components[0]
      ?.toJSON()
      .components.filter((component) => component.type === ComponentType.ActionRow);
    expect(rows).toHaveLength(1);
    expect(rows?.[0]?.components).toHaveLength(2);
    expect(cardButtons(paged)).toEqual([`mh:o:${targetId}:3:c`]);
  });

  it('says so when there is nothing to show', async () => {
    const view = await showHistory(db, guild, actor, targetId, false);
    expect(cardText(view)).toContain(`No cases for <@${targetId}> (\`${targetId}\`).`);
  });
});

describe('caseNotice', () => {
  it('is a card with one text, so an edit of a card stays a card', () => {
    const view = caseNotice('You need the Manage Messages permission to do that.', accents.error);
    expect(view.flags).toBe(MessageFlags.IsComponentsV2);
    expect(view.components).toHaveLength(1);
    expect(cardText(view)).toContain('You need the Manage Messages permission to do that.');
    expect(view.components[0]?.toJSON().accent_color).toBe(accents.error);
  });
});

describe('the punishment DM', () => {
  it('is a card that says what happened, with the reason and the case number', () => {
    const message = noticeMessage({
      action: 'ban',
      server: 'Test Server',
      caseId: 7,
      reason: 'Spamming',
      includeReason: true,
    });

    expect(message.flags).toBe(MessageFlags.IsComponentsV2);
    expect(message.allowedMentions).toEqual({ parse: [] });
    const text = cardText(message);
    expect(text).toContain('You are being banned from **Test Server**.');
    expect(text).toContain('**Reason:** Spamming');
    expect(text).toContain('-# Tincazz case #7');
  });

  it('leaves the reason out when staff did not want it', () => {
    const message = noticeMessage({
      action: 'warn',
      server: 'Test Server',
      caseId: 1,
      reason: 'Spamming',
      includeReason: false,
    });
    expect(cardText(message)).not.toContain('Spamming');
  });

  it('covers both cases when a warning escalated', () => {
    const message = noticeMessage({
      action: 'warn',
      server: 'Test Server',
      caseId: 3,
      reason: 'Flooding',
      includeReason: true,
      escalation: { action: 'kick', caseId: 4, warnings: 2 },
    });
    const text = cardText(message);
    expect(text).toContain('You now have 2 active warnings');
    expect(text).toContain('are also being kicked from the server');
    expect(text).toContain('-# Tincazz cases #3 and #4');
  });

  it('says when a timeout ends', () => {
    const until = 1_700_000_000_000;
    const message = noticeMessage({
      action: 'timeout',
      server: 'Test Server',
      caseId: 2,
      reason: 'Flooding',
      includeReason: false,
      until,
    });
    expect(cardText(message)).toContain(`until <t:${Math.floor(until / 1000)}:f>`);
  });

  it('is a container, so a later feature can add a button to it', () => {
    const message = noticeMessage({
      action: 'ban',
      server: 'Test Server',
      caseId: 9,
      reason: 'Spam',
      includeReason: false,
    });
    const components = message.components ?? [];
    expect(components).toHaveLength(1);
    expect(cardText(message)).toContain('You are being banned from **Test Server**.');
    expect(cardButtons(message)).toEqual([]);
  });

  it('keeps the notice when the Appeal button joins it', () => {
    const message = withAppealButton(
      noticeMessage({
        action: 'ban',
        server: 'Test Server',
        caseId: 9,
        reason: 'Spam',
        includeReason: false,
      }),
      { guildId, caseId: 9, interactionId: 'interaction-a' },
    );

    expect(cardText(message)).toContain('You are being banned from **Test Server**.');
    expect(cardButtons(message)).toHaveLength(1);
    expect(message.flags).toBe(MessageFlags.IsComponentsV2);
  });
});
