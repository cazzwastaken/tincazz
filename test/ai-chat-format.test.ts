import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  aiChat,
  embedReplyOptions,
  fileExcerpt,
  fileReplyOptions,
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

  it('attaches an answer too long for an embed instead of cutting it', () => {
    const body = 'a'.repeat(aiChat.maxAnswerChars + 1);
    expect(planReply(body)).toEqual({ embed: false, file: true, body });
    const titled = planReply(`EMBED: Guide\n${body}`);
    expect(titled.file).toBe(true);
    expect(titled.embed).toBe(false);
    expect(planReply('a'.repeat(aiChat.maxAnswerChars)).file).toBeUndefined();
  });

  it('keeps the title within the limit and never loses the body (property)', async () => {
    await fc.assert(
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

describe('attached answers', () => {
  it('shows a short start in the message and the whole text in answer.md', () => {
    const body = `${'Paragraph one. '.repeat(300)}\n\n${'More text. '.repeat(500)}`;
    const reply = fileReplyOptions(body);
    expect(reply.files).toHaveLength(1);
    expect(reply.files?.[0]?.name).toBe(aiChat.answerFileName);
    expect(reply.files?.[0]?.attachment.toString('utf8')).toBe(body);
    expect(Array.from(reply.content ?? '').length).toBeLessThan(aiChat.maxReplyChars);
    expect(reply.content).toContain('full answer is attached');
    expect(reply.allowedMentions).toEqual({ parse: [], repliedUser: false });
  });

  it('cuts the excerpt at a line, and closes a code fence it cut open', () => {
    const body = `intro\n\n\`\`\`js\n${'const a = 1;\n'.repeat(400)}\`\`\`\nafter`;
    const excerpt = fileExcerpt(body);
    expect(excerpt.endsWith('…')).toBe(true);
    expect((excerpt.match(/```/g) ?? []).length % 2).toBe(0);
    expect(fileExcerpt('short')).toBe('short');
  });

  it('never exceeds the excerpt size, whatever the text (property)', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 4000 }), (text) => {
        const excerpt = fileExcerpt(text);
        // The closing fence and the ellipsis add a few characters at most.
        expect(Array.from(excerpt).length).toBeLessThanOrEqual(aiChat.fileExcerptChars + 5);
      }),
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
