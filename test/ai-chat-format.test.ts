import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  aiChat,
  embedReplyOptions,
  planReply,
  replyOptions,
} from '../src/features/ai-chat/index.js';

describe('planReply', () => {
  it('posts a short answer as plain text', () => {
    expect(planReply('Use `ReadProcessMemory`.')).toEqual({
      embed: false,
      body: 'Use `ReadProcessMemory`.',
    });
  });

  it('turns an EMBED: first line into an embed with that title', () => {
    expect(planReply('EMBED: Group comparison\n**White**\n- a\n- b')).toEqual({
      embed: true,
      title: 'Group comparison',
      body: '**White**\n- a\n- b',
    });
    expect(planReply('  embed :  T \r\nbody').title).toBe('T');
  });

  it('keeps an embed marker with no content as plain text, and a mid-answer one as is', () => {
    expect(planReply('EMBED: Only a title')).toEqual({ embed: false, body: 'Only a title' });
    expect(planReply('Sure.\nEMBED: x\nbody').embed).toBe(false);
  });

  it('puts an answer over 2000 characters in an embed instead of cutting it', () => {
    const plan = planReply('a'.repeat(aiChat.maxReplyChars + 1));
    expect(plan.embed).toBe(true);
    expect(plan.title).toBeUndefined();
    expect(planReply('a'.repeat(aiChat.maxReplyChars)).embed).toBe(false);
  });

  it('keeps the title within the limit and never loses the body (property)', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'binary', maxLength: 500 }),
        fc.string({ maxLength: 300 }),
        (title, body) => {
          const plan = planReply(`EMBED: ${title.replace(/[\r\n]/g, ' ')}\n${body}`);
          if (plan.title !== undefined) {
            expect(Array.from(plan.title).length).toBeLessThanOrEqual(aiChat.maxTitleChars);
          }
          if (plan.embed) expect(plan.body).toBe(body.trim());
        },
      ),
    );
  });
});

describe('reply options', () => {
  it('shows an embed, which a plain reply must not', () => {
    const embed = embedReplyOptions('text', 'Title');
    expect(embed.embeds).toEqual([
      { title: 'Title', description: 'text', color: aiChat.embedColor },
    ]);
    expect(embed.flags).toBeUndefined();
    expect(embed.allowedMentions).toEqual({ parse: [], repliedUser: false });
    expect(replyOptions('x').flags).toBeDefined();
  });
});
