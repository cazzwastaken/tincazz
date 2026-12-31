import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type NukeReport,
  namedRoles,
  nukeOwnerCard,
  protectionOwnerCard,
  type QuarantineOutcome,
  type RoleRef,
  roleNameText,
} from '../src/features/antinuke/index.js';
import { decisionDm } from '../src/features/appeals/cards.js';
import type { Appeal } from '../src/features/appeals/store.js';
import { gateKickDm } from '../src/features/gate/cards.js';
import { type GiveawayView, unlinkDomains, winnerDm } from '../src/features/giveaways/cards.js';
import type { Giveaway, GiveawayWinner } from '../src/features/giveaways/store.js';
import { honeypotDm, honeypotExemptDm } from '../src/features/honeypot/index.js';
import { bulkAlertCard, singleAlertCard } from '../src/features/moderation/log-tamper-cards.js';
import { type DmNotice, noticeMessage } from '../src/features/moderation/member-notify.js';
import { welcomeCard } from '../src/features/setup/index.js';
import { ticketClosedDm } from '../src/features/tickets/cards.js';
import { markdownName, serverName } from '../src/features/ui/index.js';
import { cardText } from './support/card.js';
import { liveMarkup } from './support/markdown.js';

const appeal = (status: 'accepted' | 'denied'): Appeal =>
  ({
    caseId: 4,
    channelId: '30',
    createdAt: 1,
    decidedAt: 2,
    decidedBy: '50',
    decisionReason: status === 'denied' ? 'No.' : null,
    guildId: '10',
    messageId: '40',
    publishToken: null,
    text: 'Please let me back in.',
    unbanCaseId: 5,
    userId: '20',
    userNotified: null,
    status,
  }) as Appeal;

const notice = (action: DmNotice['action'], server: string): DmNotice => ({
  action,
  server,
  caseId: 7,
  reason: 'Spam',
  includeReason: true,
});

const nukeReport: NukeReport = {
  actorId: '60',
  summary: { counts: { ban: 5 }, total: 5, firstAt: 1, lastAt: 2 },
  threshold: 5,
  windowSeconds: 60,
  everyone: [],
  alertReason: 'alert-mode',
};

const tamperFacts = (guildName: string) => ({
  guildId: '10',
  guildName,
  destinations: [{ kind: 'mod' as const, channelId: '30' }],
  channelId: '30',
  authorId: '20',
  deleter: { executorId: '50', reason: 'known' as const },
  deletedAt: 1_700_000_000_000,
});

const giveawayWinner = {
  guildId: '10',
  giveawayId: 3,
  userId: '20',
  round: 1,
  state: 'won',
  drawnAt: 1_700_000_000_000,
  claimDeadline: 1_700_000_360_000,
  claimedAt: null,
  replacedAt: null,
  dmAt: null,
} satisfies GiveawayWinner;

const giveawayView = {
  row: {
    guildId: '10',
    id: 3,
    channelId: '30',
    messageId: '40',
    prize: 'Nitro',
    hostId: '50',
    coinPrize: null,
    claimWithinMs: 360_000,
  } as Giveaway,
  rules: { requiredRoleIds: [], blockedRoleIds: [], bypassRoleIds: [], bonus: [] },
  entryCount: 1,
  winners: [giveawayWinner],
} satisfies GiveawayView;

const shown = (container: unknown) => cardText({ components: [container] });

const giveawayDms = ['giveaway winner', 'giveaway winner, from the host'];

/** How a DM shows a server name: the winner DMs also break bare domains (`evil.example`). */
const shownName = (label: string, raw: string) =>
  giveawayDms.includes(label) ? unlinkDomains(serverName(raw)) : serverName(raw);

/** Every DM that names a server, to a member or to its owner and admins, as the text it shows. */
const builders: Record<string, (server: string) => string> = {
  'honeypot softban': (server) => cardText({ components: [honeypotDm(server)] }),
  'honeypot exempt': (server) => cardText({ components: [honeypotExemptDm(server)] }),
  'gate kick': (server) => cardText(gateKickDm(server, 7, 1_700_000_000_000, 3)),
  'moderation warn': (server) => cardText(noticeMessage(notice('warn', server))),
  'moderation timeout': (server) => cardText(noticeMessage(notice('timeout', server))),
  'moderation kick': (server) => cardText(noticeMessage(notice('kick', server))),
  'moderation ban': (server) => cardText(noticeMessage(notice('ban', server))),
  'appeal accepted': (server) => cardText(decisionDm(server, appeal('accepted'))),
  'appeal denied': (server) => cardText(decisionDm(server, appeal('denied'))),
  'anti-nuke owner alert': (server) => shown(nukeOwnerCard(nukeReport, server)),
  'anti-nuke protection owner alert': (server) =>
    shown(protectionOwnerCard({ id: '10', name: server }, 'Anti-nuke paused', ['Line.'])),
  'log tamper alert': (server) =>
    shown(singleAlertCard(tamperFacts(server), { available: true, text: 'gone' })),
  'log tamper bulk alert': (server) => shown(bulkAlertCard(tamperFacts(server), 1, [])),
  'setup welcome to the owner': (server) =>
    shown(
      welcomeCard({ permissions: { has: () => false }, roleAtBottom: true }, '1', {
        server,
        image: true,
      }),
    ),
  'ticket closed': (server) =>
    shown(ticketClosedDm(server, { id: 3, closeReason: 'Solved.' }, 'Support', 'ticket-3.txt')),
  'giveaway winner': (server) => cardText(winnerDm(giveawayView, giveawayWinner, server)),
  'giveaway winner, from the host': (server) =>
    cardText(
      winnerDm(
        { ...giveawayView, row: { ...giveawayView.row, claimWithinMs: null } },
        { ...giveawayWinner, claimDeadline: null },
        server,
        'Hosty',
      ),
    ),
};

describe('server names in DMs', () => {
  for (const [label, build] of Object.entries(builders)) {
    describe(label, () => {
      it('names a plain server as it is', () => {
        expect(build('Test Server')).toContain('Test Server');
      });

      it('never renders an invite or a link from the name', () => {
        for (const name of ['discord.gg/abc', 'https://evil.example/x']) {
          const text = build(name);
          expect(text).not.toContain(name);
          expect(text).not.toMatch(/discord\.gg\/|:\/\/evil|evil\.example\//);
          expect(text).toContain(shownName(label, name));
        }
      });

      it('never renders a masked link from the name', () => {
        const text = build('[x](https://e.example)');
        expect(text).not.toContain('](https://e.example');
        expect(text).not.toContain('://e.example');
        expect(text).toContain('\\[x\\]');
      });

      it('never renders mention markup from the name', () => {
        const text = build('<@&1>');
        expect(liveMarkup(text)).not.toContain('<@&1>');
        expect(text).toContain('\\<@&1>');
      });

      it('shows markdown in the name as text', () => {
        const text = build('**bold**');
        expect(text).toContain('\\*\\*bold\\*\\*');
        expect(text).not.toMatch(/(^|[^\\])\*\*bold/);
      });

      it('says "the server" for a name with nothing visible', () => {
        const text = build('​ㅤ ');
        expect(text).toContain('the server');
        expect(text).not.toContain('ㅤ');
        expect(text).not.toContain('****');
      });
    });
  }
});

/** Text built from the pieces of links, invites, mentions and formatting, and anything else. */
const linky = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        'discord.gg/',
        'https://',
        '](',
        '[',
        ']',
        '<@&',
        '<#',
        '>',
        '**',
        '__',
        '||',
        '`',
        '\\',
        '.com/',
        '​',
        'ㅤ',
        ' ',
      ),
      fc.string({ maxLength: 4 }),
    ),
    { maxLength: 16 },
  )
  .map((parts) => parts.join(''));

/** A server or role name: such text, or any graphemes. */
const name = fc.oneof(linky, fc.string({ unit: 'grapheme', maxLength: 120 }));

describe('serverName', () => {
  it('is markdownName with a 100-grapheme limit and "the server" fallback', async () => {
    await fc.assert(
      fc.property(name, (raw) => {
        expect(serverName(raw)).toBe(
          markdownName(raw, { maxGraphemes: 100, fallback: 'the server' }),
        );
      }),
    );
  });

  it('never carries a link, an invite or mention markup into any member DM', async () => {
    await fc.assert(
      fc.property(name, (raw) => {
        const safe = serverName(raw);
        expect(safe.length).toBeGreaterThan(0);
        for (const needle of ['](', '://', '.gg/', '.com/']) {
          expect(safe).not.toContain(needle);
        }
        // every `<` escaped: after an odd run of backslashes
        expect(safe).not.toMatch(/(^|[^\\])(\\\\)*</);
        for (const [label, build] of Object.entries(builders)) {
          expect(build(raw)).toContain(shownName(label, raw));
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe('server names in the giveaway winner DMs', () => {
  it('never leave a bare domain to link, even with combining accents', () => {
    for (const label of giveawayDms) {
      const build = builders[label] as (server: string) => string;
      const plain = build('evil.example');
      expect(plain).not.toContain('evil.example');
      expect(plain).toContain('**evil.\u200bexample**');
      const accented = build('cafe\u0301.com');
      expect(accented).toContain('**cafe\u0301.\u200bcom**');
      expect(build('Nitro Club 2.0')).toContain('**Nitro Club 2.0**');
      expect(build('Test Server')).toContain('**Test Server**');
    }
  });
});

describe('role names in the anti-nuke owner DMs', () => {
  const hostile = [
    'discord.gg/abc',
    'https://evil.example/x',
    '[x](https://e.example)',
    '<@&1>',
    '**bold**',
  ];
  const quarantined = (roles: RoleRef[]): NukeReport => {
    const quarantine: QuarantineOutcome = {
      member: 'found',
      saved: true,
      removed: roles,
      refused: [],
      uncertain: [],
      managed: [],
      above: [],
      noManageRoles: [],
      skipped: [],
    };
    return { ...nukeReport, alertReason: undefined, quarantine } as NukeReport;
  };
  /** Each owner DM that lists roles by name, as the text it shows. */
  const lists: Record<string, (roles: RoleRef[]) => string> = {
    'quarantine report': (roles) => shown(nukeOwnerCard(quarantined(roles), 'Test Server')),
    'protection alert': (roles) =>
      shown(
        protectionOwnerCard({ id: '10', name: 'Test Server' }, 'Anti-nuke', [
          `**Roles:** ${namedRoles(roles)}.`,
        ]),
      ),
  };

  for (const [label, build] of Object.entries(lists)) {
    describe(label, () => {
      it('never renders a link, an invite, mention markup or formatting from a role name', () => {
        const text = build(hostile.map((name, i) => ({ id: String(100 + i), name })));
        expect(text).not.toMatch(/discord\.gg\/|:\/\/evil|\]\(https/);
        expect(liveMarkup(text)).not.toContain('<@&1>');
        expect(text).not.toMatch(/(^|[^\\])\*\*bold/);
        expect(text).toContain('\\*\\*bold\\*\\*');
        expect(text).toContain('\\[x\\]');
        expect(text).toContain('\\<@&1>');
        for (const name of hostile)
          expect(text).toContain(markdownName(name, { maxGraphemes: 100 }));
      });

      it('names a role with nothing visible by its ID', () => {
        const text = build([{ id: '123', name: '\u200b\u3164 ' }]);
        expect(text).toContain('123');
        expect(text).not.toContain('\u3164');
        expect(text).not.toContain('****');
      });
    });
  }

  it('keeps role names safe for any name', async () => {
    await fc.assert(
      fc.property(name, (raw) => {
        const role = { id: '7', name: raw };
        for (const text of [roleNameText(role), namedRoles([role])]) {
          for (const needle of ['](', '://', '.gg/']) expect(text).not.toContain(needle);
          // `<` is escaped as `\<` (it shows as typed): none may be left live
          expect(liveMarkup(text)).not.toContain('<');
        }
        expect(lists['quarantine report']?.([role])).toContain(roleNameText(role));
        expect(lists['protection alert']?.([role])).toContain(namedRoles([role]));
      }),
      { numRuns: 200 },
    );
  });
});
