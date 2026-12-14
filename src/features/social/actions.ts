/**
 * The two-person actions: `/act <action>` and each name as a prefix alias (`?hug`). `pat` is not
 * here: `/petpet` (and `?pat`) covers it.
 */
export const actionNames = [
  'hug',
  'cuddle',
  'kiss',
  'slap',
  'punch',
  'bonk',
  'poke',
  'highfive',
  'bite',
  'tickle',
] as const;

export type ActionName = (typeof actionNames)[number];

export function isActionName(value: string): value is ActionName {
  return (actionNames as readonly string[]).includes(value);
}

export interface ActionInfo {
  emoji: string;
  /** "hugs": **A** hugs **B** */
  verb: string;
  /** one of them: "hug" */
  noun: string;
  /** more of them: "hugs" */
  plural: string;
  /** the slash subcommand description */
  description: string;
  /**
   * A kind action done to yourself is done by the bot instead (nobody should hug themselves);
   * a rough one you do to yourself, on camera.
   */
  kind: 'kind' | 'rough';
  /** what the bot says when it is the target */
  botReply: string;
}

export const actionInfo: Record<ActionName, ActionInfo> = {
  hug: {
    emoji: '🤗',
    verb: 'hugs',
    noun: 'hug',
    plural: 'hugs',
    description: 'Give someone a big hug',
    kind: 'kind',
    botReply: 'I hug you back!',
  },
  cuddle: {
    emoji: '🥰',
    verb: 'cuddles',
    noun: 'cuddle',
    plural: 'cuddles',
    description: 'Cuddle up with someone',
    kind: 'kind',
    botReply: 'Warm and cosy. Thank you!',
  },
  kiss: {
    emoji: '😘',
    verb: 'kisses',
    noun: 'kiss',
    plural: 'kisses',
    description: 'Give someone a kiss',
    kind: 'kind',
    botReply: "I'm blushing. Do bots blush? I am.",
  },
  slap: {
    emoji: '🖐️',
    verb: 'slaps',
    noun: 'slap',
    plural: 'slaps',
    description: 'Slap someone (cartoon style)',
    kind: 'rough',
    botReply: 'Ow! I will remember this.',
  },
  punch: {
    emoji: '👊',
    verb: 'punches',
    noun: 'punch',
    plural: 'punches',
    description: 'Throw a cartoon punch',
    kind: 'rough',
    botReply: 'Error 404: feelings not found. Still hurt though.',
  },
  bonk: {
    emoji: '🔨',
    verb: 'bonks',
    noun: 'bonk',
    plural: 'bonks',
    description: 'Bonk someone with a squeaky mallet',
    kind: 'rough',
    botReply: 'Bonked? Me? I was only computing.',
  },
  poke: {
    emoji: '👉',
    verb: 'pokes',
    noun: 'poke',
    plural: 'pokes',
    description: 'Poke someone to get their attention',
    kind: 'kind',
    botReply: 'Yes? You have my attention.',
  },
  highfive: {
    emoji: '🙌',
    verb: 'high-fives',
    noun: 'high five',
    plural: 'high fives',
    description: 'High-five someone',
    kind: 'kind',
    botReply: 'Up top! Nailed it.',
  },
  bite: {
    emoji: '😬',
    verb: 'bites',
    noun: 'bite',
    plural: 'bites',
    description: 'Chomp on someone',
    kind: 'rough',
    botReply: 'I am made of code, I taste like semicolons.',
  },
  tickle: {
    emoji: '🪶',
    verb: 'tickles',
    noun: 'tickle',
    plural: 'tickles',
    description: 'Tickle someone with a feather',
    kind: 'kind',
    botReply: 'Hehe, stop it! I have no ribs but it still tickles.',
  },
};

/** Who does an action to whom, as message text names (already made safe for markdown). */
export interface ActionNames {
  actor: string;
  target: string;
  bot: string;
}

/** How an action is drawn and worded: the usual pair, the bot standing in, or alone. */
export type ActionCast = 'pair' | 'self-bot' | 'self' | 'to-bot';

/**
 * The cast of an action: done to yourself, a kind one is done to you by the bot instead and a
 * rough one is done to yourself; done to the bot, the bot answers.
 */
export function actionCast(
  action: ActionName,
  actorId: string,
  targetId: string,
  botId: string | null,
): ActionCast {
  if (actorId === targetId) return actionInfo[action].kind === 'kind' ? 'self-bot' : 'self';
  if (botId !== null && targetId === botId) return 'to-bot';
  return 'pair';
}

/**
 * The first line of an action message, e.g. "🤗 **A** hugs **B**". Like every line built around
 * a name (`countLine`, `shipText`, `pairStatsText`), it never starts with one: `markdownName`
 * leaves line-start markdown (`# `, `> `, `-# `, `- `) alone, so a name there would turn the line
 * into a heading or a quote (`test/social-actions.test.ts` checks every template).
 */
export function actionLine(action: ActionName, cast: ActionCast, names: ActionNames): string {
  const info = actionInfo[action];
  switch (cast) {
    case 'self-bot':
      return `${info.emoji} Nobody to ${info.noun}, **${names.actor}**? **${names.bot}** ${info.verb} you instead.`;
    case 'self':
      return `${info.emoji} **${names.actor}** ${info.verb} themselves. Are you okay?`;
    case 'to-bot':
      return `${info.emoji} **${names.actor}** ${info.verb} **${names.target}**\n${info.botReply}`;
    case 'pair':
      return `${info.emoji} **${names.actor}** ${info.verb} **${names.target}**`;
  }
}

/**
 * The count line under an action, as small text: the running total from the actor to the target
 * (or of the actor's self-actions), "first" when this one made it 1 (`counted`). A name never
 * follows `-# ` directly (see `actionLine`).
 */
export function countLine(
  action: ActionName,
  cast: ActionCast,
  names: ActionNames,
  count: number,
  counted = true,
): string {
  const info = actionInfo[action];
  const self = cast === 'self' || cast === 'self-bot';
  if (count <= 1 && counted) {
    return self
      ? `-# First ${info.noun} ${names.actor} gave themselves.`
      : `-# First ${info.noun} from ${names.actor} to ${names.target}!`;
  }
  const total = `${count.toLocaleString('en-US')} ${count === 1 ? info.noun : info.plural}`;
  return self
    ? `-# That's ${total} ${names.actor} gave themselves.`
    : `-# That's ${total} from ${names.actor} to ${names.target}.`;
}
