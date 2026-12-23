import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  colourNames,
  type EffectName,
  effectInfo,
  effectNames,
  effectParam,
  hexOf,
  maxPipeSteps,
  type PipeStep,
  paramSuggestions,
  parseEffectValue,
  parsePipeArgs,
  parsePipeChain,
  parsePipeStep,
  pipeChoices,
  pipeSegments,
  pipeText,
  popularEffects,
} from '../src/features/imaging/index.js';

/** A step as a player may write it, and the step it parses to. */
interface Written {
  text: string;
  step: PipeStep;
}

const effect = fc.constantFrom(...effectNames);

/** An effect's name in any case, or its label in any case. */
const nameOf = (e: EffectName) =>
  fc.tuple(fc.boolean(), fc.boolean()).map(([label, upper]) => {
    const name = label ? effectInfo[e].label : e;
    return upper ? name.toUpperCase() : name;
  });

/** A valid way to write a value of `e`'s parameter, or none. */
const valueText = (e: EffectName): fc.Arbitrary<{ text: string } | undefined> => {
  const param = effectParam(e);
  if (!param) return fc.constant(undefined);
  const text =
    param.kind === 'colour'
      ? fc.oneof(
          fc.constantFrom(...colourNames).chain((n) => fc.constantFrom(n, n.toUpperCase())),
          fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255)).map(([r, g, b]) => hexOf({ r, g, b })),
        )
      : fc.integer({ min: param.min, max: param.max }).map(String);
  return fc.option(
    text.map((t) => ({ text: t })),
    { nil: undefined },
  );
};

const written: fc.Arbitrary<Written> = effect.chain((e) =>
  fc.tuple(nameOf(e), valueText(e)).map(([name, value]) => {
    const param = effectParam(e);
    if (!value || !param) return { text: name, step: { effect: e } };
    const parsed = parseEffectValue(param, value.text);
    if ('error' in parsed) throw new Error(`invalid ${value.text}`);
    return { text: `${name} ${value.text}`, step: { effect: e, value: parsed.value } };
  }),
);

/** Every way to separate steps. */
const separators = ['>', '|', ',', '->', '=>', '→', '＞'];

/** A separator with or without spaces around it (no spaces are needed). */
const separator = fc
  .tuple(fc.constantFrom(...separators), fc.constantFrom('', ' ', '  '), fc.constantFrom('', ' '))
  .map(([sep, before, after]) => `${before}${sep}${after}`);

/** Steps joined by separators, with stray separators (empty steps) before, between and after. */
const chain = (min: number, max: number) =>
  fc
    .tuple(
      fc.option(separator, { nil: undefined }),
      fc.array(fc.tuple(written, separator, fc.option(separator, { nil: undefined })), {
        minLength: min,
        maxLength: max,
      }),
    )
    .map(([lead, parts]) => ({
      steps: parts.map(([step]) => step),
      text:
        (lead ?? '') +
        parts
          .map(
            ([step, sep, stray], i) =>
              `${step.text}${i < parts.length - 1 ? sep : ''}${stray ?? ''}`,
          )
          .join(''),
    }));

const userId = fc.stringMatching(/^[0-9]{17,20}$/);
const url = fc.stringMatching(/^[a-z0-9_-]{1,30}$/).map((p) => `https://media.tenor.com/${p}.gif`);

describe('pipe text', () => {
  it('no effect name, label or value has a separator in it', () => {
    for (const name of effectNames) {
      expect(pipeSegments(name)).toEqual([name]);
      expect(pipeSegments(effectInfo[name].label)).toEqual([effectInfo[name].label]);
      const param = effectParam(name);
      for (const choice of param ? paramSuggestions(param, '') : []) {
        expect(pipeSegments(choice.value)).toEqual([choice.value]);
      }
    }
  });

  it('never throws on any string', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        parsePipeChain(text);
        parsePipeArgs(text);
        pipeChoices(text);
      }),
    );
    await fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9 >|,#+=→＞<@:/.-]{0,60}$/), (text) => {
        parsePipeChain(text);
        parsePipeArgs(text);
        pipeChoices(text);
      }),
    );
  });

  it('parses steps between any separators, in any case, empty steps left out', async () => {
    await fc.assert(
      fc.property(chain(1, maxPipeSteps), ({ steps, text }) => {
        const parsed = parsePipeChain(text);
        if ('error' in parsed) throw new Error(`${text}: ${parsed.error}`);
        expect(parsed.steps).toEqual(steps.map((s) => s.step));
        // The text as written back reads the same.
        const again = parsePipeChain(parsed.text);
        expect(again).toEqual(parsed);
        expect(pipeSegments(parsed.text)).toHaveLength(steps.length);
      }),
    );
  });

  it('refuses more steps than the cap, and no step at all', async () => {
    await fc.assert(
      fc.property(chain(maxPipeSteps + 1, maxPipeSteps + 4), ({ steps, text }) => {
        expect(parsePipeChain(text)).toEqual({
          error: `A pipe takes at most ${maxPipeSteps} effects, and that one has ${steps.length}.`,
        });
      }),
    );
    await fc.assert(
      fc.property(fc.array(separator, { maxLength: 4 }), (seps) => {
        expect(parsePipeChain(seps.join(''))).toEqual({
          error: expect.stringContaining('Name at least one effect'),
        });
        expect(parsePipeArgs(seps.join(''))).toEqual({ error: 'usage' });
      }),
    );
  });

  it('names the step that does not parse', async () => {
    await fc.assert(
      fc.property(
        fc.array(written, { minLength: 0, maxLength: maxPipeSteps - 1 }),
        fc.oneof(
          // an unknown word
          fc.stringMatching(/^[a-z]{1,10}$/).filter((w) => !isStep(w)),
          // a value for an effect that takes none, or a bad one for one that does
          effect.map((e) => `${e} ${effectParam(e) ? 'sparkly' : '5'}`),
          // two effects with no separator
          fc.tuple(effect, effect).map(([a, b]) => `${a} ${b}`),
          // two values
          fc
            .constantFrom(...effectNames.filter((e) => effectParam(e)))
            .chain((e) =>
              fc
                .tuple(valueText(e), valueText(e))
                .map(([a, b]) => `${e} ${a?.text ?? '5'} ${b?.text ?? 'red'}`),
            ),
        ),
        (before, bad) => {
          const text = pipeText([...before.map((s) => s.text), bad]);
          const parsed = parsePipeChain(text);
          expect(parsed).toEqual({
            error: expect.stringMatching(new RegExp(`^Step ${before.length + 1}\\b`)),
          });
          if ('error' in parsed) expect(parsed.error.length).toBeLessThan(400);
        },
      ),
    );
  });

  it('reads the messages players make of it', () => {
    expect(parsePipeChain('deepfry swirl 5')).toEqual({
      error: 'Step 1: `deepfry swirl 5` is more than one effect. Put a `>` between them.',
    });
    expect(parsePipeChain('swirl 5 > speed 2')).toEqual({
      error: 'Step 2: Speed up takes no value, so leave out `2`.',
    });
    expect(parsePipeChain('deepfry > swirl 11')).toEqual({
      error: 'Step 2 (`swirl`): `11` is not a valid strength. Use a whole number from -10 to 10.',
    });
    expect(parsePipeChain('deepfry > sparkle')).toEqual({
      error: 'Step 2: there is no effect called `sparkle`.',
    });
    // A choice name as `/effect` shows it would drop what follows its separator: refused.
    expect(parsePipeChain('Swirl · Warp 5')).toEqual({
      error: expect.stringContaining('no effect called'),
    });
    expect(parsePipeChain('Hue shift -30 | Flip horizontally, TINT #FF8800')).toMatchObject({
      text: 'hue -30 > hflip > tint #ff8800',
    });
    expect(parsePipeChain('hue -30->swirl 5 => tint blue → spin＞speed')).toMatchObject({
      text: 'hue -30 > swirl 5 > tint blue > spin > speed',
    });
    expect(parsePipeChain('swirl 5 5')).toEqual({
      error: 'Step 1 (`swirl`): Swirl takes one value, not `5 5`.',
    });
    expect(parsePipeChain('deepfry > tint red blue')).toEqual({
      error: 'Step 2 (`tint`): Tint takes one value, not `red blue`.',
    });
    expect(parsePipeChain('Hue shift 9 9')).toEqual({
      error: 'Step 1 (`hue`): Hue shift takes one value, not `9 9`.',
    });
    expect(parsePipeChain('deepfry 5 5')).toEqual({
      error: 'Step 1: Deep fry takes no value, so leave out `5 5`.',
    });
    expect(parsePipeChain('deepfry Flip horizontally')).toEqual({
      error: expect.stringContaining('is more than one effect'),
    });
  });
});

/** Whether `word` is a whole step by itself. */
function isStep(word: string): boolean {
  return !('error' in parsePipeStep(word, 0));
}

describe('?pipe words', () => {
  it('takes a link and a user from anywhere around the pipe, their > not a separator', async () => {
    await fc.assert(
      fc.property(
        chain(1, maxPipeSteps),
        fc.option(url, { nil: undefined }),
        fc.option(
          fc.tuple(userId, fc.constantFrom('<@', '<@!', '')).map(([id, open]) => ({
            id,
            token: open ? `${open}${id}>` : id,
          })),
          { nil: undefined },
        ),
        fc.boolean(),
        fc.nat(),
        fc.nat(),
        ({ steps, text }, link, user, wrap, at, userAt) => {
          // Sources go between the words (never inside one), so a step stays whole.
          const words = text.split(/\s+/).filter((w) => w.length > 0);
          if (link) words.splice(at % (words.length + 1), 0, wrap ? `<${link}>` : link);
          if (user) words.splice(userAt % (words.length + 1), 0, user.token);
          const expected: Record<string, unknown> = { steps: steps.map((s) => s.step) };
          if (link) expected.url = link;
          if (user) expected.userId = user.id;
          expect(parsePipeArgs(words.join(' '))).toEqual(expected);
        },
      ),
    );
  });

  it('takes a link and a user glued to a separator, or to a step with a space', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(written, separator), { minLength: 1, maxLength: maxPipeSteps }),
        fc.option(fc.tuple(url, fc.boolean()), { nil: undefined }),
        fc.option(fc.tuple(userId, fc.constantFrom('<@', '<@!', '')), { nil: undefined }),
        fc.nat(),
        fc.nat(),
        fc.boolean(),
        (parts, link, user, at, userAt, glue) => {
          // Steps and separators in turn: a source goes next to a separator, glued to it or not,
          // and next to a step (or another source) only with a space.
          const pieces: { text: string; kind: 'step' | 'separator' | 'source' }[] = parts.flatMap(
            ([step, sep], i) => [
              { text: step.text, kind: 'step' as const },
              ...(i < parts.length - 1 ? [{ text: sep, kind: 'separator' as const }] : []),
            ],
          );
          const insert = (text: string, index: number) => {
            const where = index % (pieces.length + 1);
            const left = pieces[where - 1];
            const right = pieces[where];
            const pad = (side?: { kind: string }) =>
              glue && side?.kind === 'separator' ? '' : ' ';
            pieces.splice(where, 0, { text: `${pad(left)}${text}${pad(right)}`, kind: 'source' });
          };
          if (link) insert(link[1] ? `<${link[0]}>` : link[0], at);
          if (user) insert(user[1] ? `${user[1]}${user[0]}>` : user[0], userAt);
          const text = pieces.map((piece) => piece.text).join('');
          const expected: Record<string, unknown> = { steps: parts.map(([step]) => step.step) };
          if (link) expected.url = link[0];
          if (user) expected.userId = user[0];
          expect(parsePipeArgs(text), text).toEqual(expected);
        },
      ),
    );
    const id = '123456789012345678';
    const link = 'https://cdn.discordapp.com/a.png';
    expect(parsePipeArgs(`deepfry ><@${id}>`)).toEqual({
      steps: [{ effect: 'deepfry' }],
      userId: id,
    });
    expect(parsePipeArgs(`deepfry,<@${id}>`)).toEqual({
      steps: [{ effect: 'deepfry' }],
      userId: id,
    });
    expect(parsePipeArgs(`deepfry>${link}`)).toEqual({ steps: [{ effect: 'deepfry' }], url: link });
    expect(parsePipeArgs(`deepfry->${link}=>spin`)).toMatchObject({ url: link });
    expect(parsePipeArgs(`deepfry,${id},spin`)).toMatchObject({ userId: id });
    // A `,` or `|` that no step, link or user follows stays in a link, as for the other commands.
    expect(parsePipeArgs(`deepfry > ${link}?ex=1,2 > swirl`)).toMatchObject({
      steps: [{ effect: 'deepfry' }, { effect: 'swirl' }],
      url: `${link}?ex=1,2`,
    });
    expect(parsePipeArgs(`deepfry ${link}, swirl`)).toMatchObject({
      steps: [{ effect: 'deepfry' }, { effect: 'swirl' }],
      url: link,
    });
    expect(parsePipeArgs(`${link}|Hue shift 30`)).toMatchObject({
      steps: [{ effect: 'hue' }],
      url: link,
    });
    // A negative value is not a user, and 21 digits are no ID.
    expect(parsePipeArgs(`hue -${id}`)).toMatchObject({ error: 'step' });
    expect(parsePipeArgs(`deepfry > ${id}123`)).toMatchObject({ error: 'step' });
  });

  it('refuses a second link or user', () => {
    expect(parsePipeArgs('deepfry <@123456789012345678> <@123456789012345679>')).toEqual({
      error: 'usage',
    });
    expect(
      parsePipeArgs('https://media.tenor.com/a.gif deepfry > spin https://media.tenor.com/b.gif'),
    ).toEqual({ error: 'usage' });
    expect(parsePipeArgs('<@123456789012345678>')).toEqual({ error: 'usage' });
  });
});

describe('/pipe autocomplete', () => {
  const values = (typed: string) => pipeChoices(typed).map((choice) => choice.value);

  it('completes the last step and keeps the ones before, as the pipe text writes them', () => {
    expect(values('')).toEqual([...popularEffects]);
    expect(values('deepfry > sw')).toEqual(['deepfry > swirl']);
    expect(values('Deep fry | swirl')).toEqual([
      'deepfry > swirl',
      'deepfry > swirl -5',
      'deepfry > swirl 1',
      'deepfry > swirl 5',
      'deepfry > swirl 10',
    ]);
    expect(values('spin, tint bl')).toEqual(['spin > tint blue', 'spin > tint blurple']);
    expect(values('deepfry > Hue shift 9')).toEqual(['deepfry > hue 9', 'deepfry > hue 90']);
    expect(values('deepfry > ')).toEqual(popularEffects.map((name) => `deepfry > ${name}`));
    // The separator is put in for a step typed after a whole one.
    expect(values('deepfry > swirl 5 bou')).toEqual(['deepfry > swirl 5 > bounce']);
    expect(values('deepfry spi')).toEqual(['deepfry > spin']);
    // The start of a hex code offers the named colours' codes that begin with it.
    expect(values('tint #')).toHaveLength(colourNames.length);
    expect(values('spin > tint #ff')).toEqual(['spin > tint #ff6f91']);
    // The start of a label of several words names its effect, with its values.
    expect(values('hue s').slice(0, 3)).toEqual(['hue', 'hue -90', 'hue -30']);
    expect(values('speed u')[0]).toBe('speed');
    expect(values('deepfry > flip v')).toEqual(['deepfry > vflip']);
  });

  it('offers nothing after a step that does not parse, or past the cap', () => {
    expect(values('sparkle > sw')).toEqual([]);
    const full = pipeText(Array.from({ length: maxPipeSteps }, () => 'jpeg'));
    expect(values(`${full} > s`)).toEqual([]);
    expect(values(`${full} >`)).toEqual([full]);
    // A whole step and the start of another would make one step too many.
    expect(values(`${full.slice(0, -' > jpeg'.length)} > jpeg s`)).toEqual([]);
  });

  it('offers choices whose name is their value, within Discord limits, that parse as typed', async () => {
    await fc.assert(
      fc.property(
        chain(0, maxPipeSteps - 1),
        fc.oneof(
          fc.constant(''),
          fc.stringMatching(/^[a-z]{1,4}$/),
          written.map((w) => w.text),
          written.map((w) => w.text.slice(0, -1)),
        ),
        separator,
        ({ steps, text }, last, sep) => {
          const typed = steps.length > 0 ? `${text}${sep}${last}` : last;
          const choices = pipeChoices(typed);
          expect(choices.length).toBeLessThanOrEqual(25);
          for (const choice of choices) {
            expect(choice.name).toBe(choice.value);
            expect(choice.value.length).toBeLessThanOrEqual(100);
            const parsed = parsePipeChain(choice.value);
            if ('error' in parsed) throw new Error(`${typed} -> ${choice.value}: ${parsed.error}`);
            // The steps typed before the last are kept as they were.
            expect(parsed.steps.slice(0, steps.length)).toEqual(steps.map((s) => s.step));
            expect(parsed.steps.length).toBeLessThanOrEqual(maxPipeSteps);
          }
        },
      ),
    );
  });

  it('offers the typed step itself when it is whole', async () => {
    await fc.assert(
      fc.property(chain(1, maxPipeSteps), ({ text }) => {
        // A pipe that ends with a separator is offered its next step instead.
        fc.pre(pipeSegments(text).at(-1) !== '');
        const parsed = parsePipeChain(text);
        if ('error' in parsed) throw new Error(parsed.error);
        expect(values(text)).toContain(parsed.text);
      }),
    );
  });
});
