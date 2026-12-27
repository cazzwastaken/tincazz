import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allCalls, type DiceCall } from '../src/features/dice/calls.js';
import { payoutBps as dicePayoutBps } from '../src/features/dice/rules.js';
import { payoutBps, payoutTiers } from '../src/features/gamba/config.js';

const guide = readFileSync(join(import.meta.dirname, '..', 'docs/games.md'), 'utf8');

/** The rows of the first table under `## <title>` that has a Payout column, as cells. */
function payoutTable(title: string): string[][] {
  const section = guide.split(/^## /m).find((text) => text.startsWith(`${title}\n`)) ?? '';
  const lines = section.split('\n');
  const head = lines.findIndex((line) => /^\|.*\| Payout +\|$/.test(line));
  expect(head, `docs/games.md has no payout table under "## ${title}"`).toBeGreaterThan(-1);
  const rows: string[][] = [];
  for (const line of lines.slice(head + 2)) {
    if (!line.startsWith('|')) break;
    rows.push(
      line
        .slice(1, -1)
        .split('|')
        .map((cell) => cell.trim()),
    );
  }
  return rows;
}

const times = (bps: number) => `${Number((bps / 10_000).toFixed(4))}x`;

/** The calls a row of the dice table is about: `high` (default), `doubles`, exact 6 or 8... */
function callsOf(cell: string): DiceCall[] {
  const exact = /^exact (\d+) or (\d+)$/.exec(cell);
  if (exact) return [exact[1], exact[2]].map((n) => ({ kind: 'exact', target: Number(n) }));
  const kind = /^`(\w+)`/.exec(cell)?.[1];
  const call = allCalls.find((known) => known.kind === kind);
  if (!call) throw new Error(`docs/games.md lists an unknown dice call: ${cell}`);
  return [call];
}

const label = (call: DiceCall) => (call.kind === 'exact' ? `exact ${call.target}` : call.kind);

describe('the payout tables of docs/games.md', () => {
  it('give the gamba payouts of features/gamba/config.ts', () => {
    const documented = Object.fromEntries(
      payoutTable('Gamba').map(([result, payout]) => [
        // "yt pair" is the tier `ytPair`.
        (result as string).replace(/ (\w)/g, (_, letter: string) => letter.toUpperCase()),
        payout,
      ]),
    );
    const paying = payoutTiers.filter((tier) => payoutBps[tier] > 0);
    expect(documented).toEqual(Object.fromEntries(paying.map((t) => [t, times(payoutBps[t])])));
  });

  it('give the payout of every dice call', () => {
    const documented = payoutTable('Dice').flatMap(([call, , payout]) =>
      callsOf(call as string).map((one) => `${label(one)}: ${payout}`),
    );
    const real = allCalls.map((call) => `${label(call)}: ${times(dicePayoutBps(call))}`);
    expect(documented.sort()).toEqual(real.sort());
  });
});
