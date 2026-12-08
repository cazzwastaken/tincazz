import { MessageFlags } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { decisionDm, withAppealButton } from '../src/features/appeals/cards.js';
import type { Appeal } from '../src/features/appeals/store.js';
import { gateKickDm } from '../src/features/gate/cards.js';
import { accents, card } from '../src/features/ui/index.js';
import { cardText } from './support/card.js';

const json = (payload: unknown) => JSON.stringify(payload);

const appeal = (changes: Partial<Appeal> = {}): Appeal =>
  ({
    caseId: 4,
    channelId: '30',
    createdAt: 1,
    decidedAt: 2,
    decidedBy: '50',
    decisionReason: null,
    guildId: '10',
    messageId: '40',
    publishToken: null,
    text: 'Please let me back in.',
    unbanCaseId: 5,
    userId: '20',
    userNotified: null,
    status: 'accepted',
    ...changes,
  }) as Appeal;

describe('decisionDm', () => {
  it('tells the user their appeal was accepted', () => {
    const dm = decisionDm('Test Server', appeal());
    expect(cardText(dm)).toContain('Your appeal was accepted');
    expect(cardText(dm)).toContain('Test Server');
    expect(cardText(dm)).toContain('Tincazz case #4');
    expect(dm.flags).toBe(MessageFlags.IsComponentsV2);
  });

  it('tells the user their appeal was denied, with the reason', () => {
    const dm = decisionDm(
      'Test Server',
      appeal({ status: 'denied', decisionReason: 'Still spamming', unbanCaseId: null }),
    );
    expect(cardText(dm)).toContain('was denied');
    expect(cardText(dm)).toContain('**Reason:** Still spamming');
  });
});

describe('withAppealButton', () => {
  const ban = { guildId: '10', caseId: 4, interactionId: 'x' };

  it('keeps the notice and adds the Appeal button to it', () => {
    const message = {
      components: [card(accents.error, 'You are being banned from **Server**.')],
      allowedMentions: { parse: [] },
    };
    const merged = withAppealButton(message, ban);
    const shown = json(merged);
    expect(shown).toContain('You are being banned');
    expect(shown).toContain('Appeal');
    expect(shown).toContain('ap:o:');
  });

  it('puts the button under a plain message', () => {
    const merged = withAppealButton({ content: 'You are banned.' }, ban);
    expect(merged.content).toBe('You are banned.');
    expect(json(merged)).toContain('Appeal');
  });
});

describe('gateKickDm', () => {
  it('tells the user why they are kicked and when they can come back', () => {
    const dm = gateKickDm('Test Server', 7, 1_800_000_000_000, 3);
    const shown = cardText(dm);
    expect(shown).toContain('You are being kicked from **Test Server**');
    expect(shown).toContain('newer than 7 days');
    expect(shown).toContain('<t:1800000000:f>');
    expect(shown).toContain('Tincazz case #3');
    expect(dm.flags).toBe(MessageFlags.IsComponentsV2);
  });
});
