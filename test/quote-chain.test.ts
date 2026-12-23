import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { limits } from '../src/features/imaging/config.js';
import { messages } from '../src/features/imaging/errors.js';
import {
  type ChainGraph,
  type ChainStop,
  chainFits,
  chainNote,
  walkChain,
} from '../src/features/imaging/quote-chain.js';

/** A fake conversation: each message may reply to another, by ID. */
interface Fake {
  id: string;
  replyTo: string | null;
  ok: 'ok' | 'excluded' | 'budget';
}

function graphOf(nodes: readonly Fake[], missing: ReadonlySet<string> = new Set()) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const fetch = vi.fn(async (id: string) => (missing.has(id) ? null : (byId.get(id) ?? null)));
  const graph: ChainGraph<Fake> = {
    id: (node) => node.id,
    parentId: (node) => node.replyTo,
    fetch,
    check: (node) => node.ok,
  };
  return { graph, fetch, byId };
}

/** `a <- b <- c ...`: each message replies to the one before it. */
function line(count: number, over: Record<string, Partial<Fake>> = {}): Fake[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    replyTo: i === 0 ? null : `m${i - 1}`,
    ok: 'ok' as const,
    ...over[`m${i}`],
  }));
}

const ids = (walk: { messages: Fake[] }) => walk.messages.map((node) => node.id);

describe('walkChain', () => {
  it('returns the chain oldest first, ending at the start message', async () => {
    const nodes = line(3);
    const { graph } = graphOf(nodes);
    const walk = await walkChain(nodes[2] as Fake, graph, 5);
    expect(ids(walk)).toEqual(['m0', 'm1', 'm2']);
    expect(walk.stop).toBe('top');
  });

  it('stops at the depth cap without fetching more', async () => {
    const nodes = line(10);
    const { graph, fetch } = graphOf(nodes);
    const walk = await walkChain(nodes[9] as Fake, graph, 3);
    expect(ids(walk)).toEqual(['m7', 'm8', 'm9']);
    expect(walk.stop).toBe('limit');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('is just the start message when it is not a reply', async () => {
    const nodes = line(1);
    const walk = await walkChain(nodes[0] as Fake, graphOf(nodes).graph, 5);
    expect(ids(walk)).toEqual(['m0']);
    expect(walk.stop).toBe('top');
  });

  it('stops before a message that cannot be fetched (deleted, out of reach)', async () => {
    const nodes = line(4);
    const walk = await walkChain(nodes[3] as Fake, graphOf(nodes, new Set(['m1'])).graph, 5);
    expect(ids(walk)).toEqual(['m2', 'm3']);
    expect(walk.stop).toBe('missing');
  });

  it('stops before a message that does not qualify, or would go over the budget', async () => {
    for (const ok of ['excluded', 'budget'] as const) {
      const nodes = line(4, { m1: { ok } });
      const walk = await walkChain(nodes[3] as Fake, graphOf(nodes).graph, 5);
      expect(ids(walk)).toEqual(['m2', 'm3']);
      expect(walk.stop).toBe(ok);
    }
  });

  it('never loops on a cycle or a self-reply', async () => {
    const cycle: Fake[] = [
      { id: 'a', replyTo: 'c', ok: 'ok' },
      { id: 'b', replyTo: 'a', ok: 'ok' },
      { id: 'c', replyTo: 'b', ok: 'ok' },
    ];
    const walk = await walkChain(cycle[2] as Fake, graphOf(cycle).graph, 10);
    expect(ids(walk)).toEqual(['a', 'b', 'c']);
    expect(walk.stop).toBe('loop');
    const self: Fake = { id: 's', replyTo: 's', ok: 'ok' };
    const alone = await walkChain(self, graphOf([self]).graph, 5);
    expect(ids(alone)).toEqual(['s']);
    expect(alone.stop).toBe('loop');
  });

  it('treats a fetch that returns another message as missing', async () => {
    const nodes = line(2);
    const graph: ChainGraph<Fake> = {
      ...graphOf(nodes).graph,
      fetch: async () => ({ id: 'other', replyTo: null, ok: 'ok' }),
    };
    const walk = await walkChain(nodes[1] as Fake, graph, 5);
    expect(ids(walk)).toEqual(['m1']);
    expect(walk.stop).toBe('missing');
  });

  it('hands check the messages already in the chain, newest first', async () => {
    const nodes = line(3);
    const seen: string[][] = [];
    const graph: ChainGraph<Fake> = {
      ...graphOf(nodes).graph,
      check: (_node, newer) => {
        seen.push(newer.map((n) => n.id));
        return 'ok';
      },
    };
    await walkChain(nodes[2] as Fake, graph, 5);
    expect(seen).toEqual([['m2'], ['m2', 'm1']]);
  });

  it('on any graph: ends, stays under the cap, never repeats and follows the replies', async () => {
    const arbitraryGraph = fc.integer({ min: 1, max: 12 }).chain((size) =>
      fc.record({
        replies: fc.array(fc.option(fc.integer({ min: 0, max: size + 2 })), {
          minLength: size,
          maxLength: size,
        }),
        verdicts: fc.array(fc.constantFrom('ok', 'ok', 'ok', 'excluded', 'budget'), {
          minLength: size,
          maxLength: size,
        }),
        missing: fc.array(fc.integer({ min: 0, max: size }), { maxLength: 3 }),
        start: fc.integer({ min: 0, max: size - 1 }),
        max: fc.integer({ min: 1, max: 8 }),
      }),
    );
    await fc.assert(
      fc.property(arbitraryGraph, async ({ replies, verdicts, missing, start, max }) => {
        const nodes: Fake[] = replies.map((to, i) => ({
          id: `n${i}`,
          // a reply may point at a message that does not exist (deleted)
          replyTo: to === null ? null : `n${to}`,
          ok: verdicts[i] as Fake['ok'],
        }));
        const { graph, fetch } = graphOf(nodes, new Set(missing.map((i) => `n${i}`)));
        const walk = await walkChain(nodes[start] as Fake, graph, max);
        const chain = ids(walk);
        expect(chain.length).toBeGreaterThanOrEqual(1);
        expect(chain.length).toBeLessThanOrEqual(max);
        expect(new Set(chain).size).toBe(chain.length);
        expect(chain[chain.length - 1]).toBe(`n${start}`);
        expect(fetch.mock.calls.length).toBeLessThanOrEqual(max - 1);
        // each message replies to the one before it
        for (let i = 1; i < walk.messages.length; i++) {
          expect(walk.messages[i]?.replyTo).toBe(walk.messages[i - 1]?.id);
        }
        // every message but the start passed its check
        for (const node of walk.messages.slice(0, -1)) expect(node.ok).toBe('ok');
        if (walk.stop === 'limit') expect(chain.length).toBe(max);
      }),
      { numRuns: 300 },
    );
  });
});

describe('chainFits', () => {
  it('counts characters (code points) and lines across every text', () => {
    const half = 'a'.repeat(limits.quoteChainChars / 2);
    expect(chainFits([half, half])).toBe(true);
    expect(chainFits([half, `${half}b`])).toBe(false);
    expect(chainFits(['😀'.repeat(limits.quoteChainChars)])).toBe(true);
    const lines = Array.from({ length: limits.quoteChainLines }, () => 'x');
    expect(chainFits([lines.slice(0, 10).join('\n'), lines.slice(10).join('\n')])).toBe(true);
    expect(chainFits([lines.join('\n'), 'one more'])).toBe(false);
  });

  it('lets a chain of the most messages, each at the single quote limit, be trimmed', () => {
    const full = Array.from({ length: limits.quoteChainMessages }, () =>
      'a'.repeat(limits.quoteChars),
    );
    expect(chainFits(full)).toBe(false);
    expect(chainFits(full.slice(0, 2))).toBe(true);
  });
});

describe('chainNote', () => {
  const one = (stop: ChainStop) => ({ messages: [1], stop });

  it('says nothing when no chain was asked for or one was found', () => {
    expect(chainNote(1, one('top'))).toBeNull();
    expect(chainNote(3, { messages: [1, 2], stop: 'excluded' })).toBeNull();
    expect(chainNote(3, one('limit'))).toBeNull();
  });

  it('explains why a chain that was asked for has one message', () => {
    expect(chainNote(2, one('top'))).toBe(messages.quoteChainNotReply);
    expect(chainNote(5, one('unreadable'))).toBe(messages.quoteChainUnreadable);
    expect(chainNote(5, one('missing'))).toBe(messages.quoteChainMissing);
    expect(chainNote(5, one('loop'))).toBe(messages.quoteChainMissing);
    expect(chainNote(5, one('excluded'))).toBe(messages.quoteChainUnquotable);
    expect(chainNote(5, one('budget'))).toBe(messages.quoteChainUnquotable);
  });
});
