import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ChannelFacts,
  channelEligibility,
  eligibility,
} from '../src/features/halloffame/index.js';

const id = fc.constantFrom('a', 'b', 'c', 'hall', 'pot', 'cat');
const audienceIds = fc.constantFrom('everyone', 'member', 'staff', 'user:1');
const overwrites = fc.record({
  denied: fc.uniqueArray(audienceIds, { maxLength: 4 }),
  deniedRoles: fc.uniqueArray(audienceIds, { maxLength: 3 }),
  allowedRoles: fc.uniqueArray(audienceIds, { maxLength: 3 }),
  allowedMembers: fc.uniqueArray(audienceIds, { maxLength: 2 }),
});
const facts = fc.record({
  id,
  parentId: fc.option(id, { nil: undefined }),
  categoryId: fc.option(id, { nil: undefined }),
  isThread: fc.boolean(),
  isPrivateThread: fc.boolean(),
  nsfw: fc.boolean(),
  audience: fc.option(fc.array(audienceIds, { maxLength: 4 }), { nil: undefined }),
  everyoneId: fc.option(fc.constant('everyone'), { nil: undefined }),
  overwrites: fc.option(overwrites, { nil: undefined }),
}) satisfies fc.Arbitrary<ChannelFacts>;

describe('fuzz: hall of fame eligibility', () => {
  it('never allows a wider audience, NSFW to SFW or a private thread', async () => {
    await fc.assert(
      fc.property(
        fc.option(id, { nil: undefined }),
        fc.array(id, { maxLength: 4 }),
        fc.option(id, { nil: undefined }),
        facts,
        fc.option(facts, { nil: undefined }),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 30 }),
        (hallId, allowed, honeypot, source, hall, bot, webhook, type) => {
          const result = eligibility(
            { channelId: hallId },
            allowed,
            honeypot,
            source,
            hall,
            { bot, webhook },
            type,
          );
          if (!result.ok) return;
          expect(hall).toBeDefined();
          expect(hallId).toBeDefined();
          expect(source.isPrivateThread).toBe(false);
          if (source.nsfw) expect(hall?.nsfw).toBe(true);
          // Everyone who can see the hall could already see the source, and unknowns never pass.
          expect(source.audience).toBeDefined();
          expect(hall?.audience).toBeDefined();
          // The one exception: a member the hall lets in by name, while everyone sees the source,
          // the source denies neither that member nor any role.
          const everyoneOpens =
            source.everyoneId !== undefined &&
            source.audience?.includes(source.everyoneId) === true &&
            source.overwrites?.deniedRoles.length === 0;
          for (const who of hall?.audience ?? []) {
            if (source.audience?.includes(who)) continue;
            expect(everyoneOpens).toBe(true);
            expect(hall?.overwrites?.allowedMembers).toContain(who);
            expect(source.overwrites?.denied).not.toContain(who);
          }
          // Whoever the source hides itself from (a View deny) is hidden from the hall too. Not
          // `@everyone`: its overwrite applies before every role's, so its effect is already in
          // each role's audience entry, which the loop above holds to the source's.
          expect(source.overwrites).toBeDefined();
          expect(hall?.overwrites).toBeDefined();
          for (const who of source.overwrites?.denied ?? []) {
            if (who === source.everyoneId) continue;
            expect(hall?.overwrites?.denied).toContain(who);
          }
          // A role allow overwrite on the hall must also exist on the source when it denies a role.
          if ((source.overwrites?.deniedRoles.length ?? 0) > 0) {
            for (const who of hall?.overwrites?.allowedRoles ?? []) {
              expect(source.overwrites?.allowedRoles).toContain(who);
            }
          }
          expect(bot || webhook).toBe(false);
          expect([0, 19]).toContain(type);
          expect(source.id).not.toBe(hallId);
          expect(source.parentId).not.toBe(hallId);
          // Only a source in an allowed channel, a thread of one or a channel in an allowed category.
          expect(
            [source.id, source.parentId, source.categoryId].some(
              (ancestor) => ancestor !== undefined && allowed.includes(ancestor),
            ),
          ).toBe(true);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('never lets the cheap check on partial facts refuse what the full facts would allow', async () => {
    await fc.assert(
      fc.property(
        fc.option(id, { nil: undefined }),
        fc.array(id, { maxLength: 4 }),
        fc.option(id, { nil: undefined }),
        facts,
        fc.boolean(),
        (hallId, allowed, honeypot, source, keepParent) => {
          // What an uncached channel, or a thread whose parent is not cached, is known by.
          const partial: ChannelFacts = {
            id: source.id,
            parentId: keepParent && source.isThread ? source.parentId : undefined,
            ancestryUnknown: true,
            isThread: source.isThread,
            isPrivateThread: source.isPrivateThread,
            nsfw: false,
            audience: undefined,
            overwrites: undefined,
          };
          const settings = { channelId: hallId };
          if (channelEligibility(settings, allowed, honeypot, source).ok) {
            expect(channelEligibility(settings, allowed, honeypot, partial)).toEqual({ ok: true });
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});
