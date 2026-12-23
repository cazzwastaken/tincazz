import { AttachmentBuilder, type Message, MessageReferenceType } from 'discord.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { prefixQuoteReply, replyParentId } from '../src/features/imaging/index.js';

const guildId = '100000000000000001';
const channelId = '200000000000000002';
const parentId = '300000000000000003';

/** A message in `channelId` of `guildId` with the given reference. */
function withReference(reference: Record<string, unknown> | null): Message {
  return { id: '400000000000000004', channelId, guildId, reference } as unknown as Message;
}

describe('replyParentId', () => {
  it('follows a plain reply in the same channel', () => {
    const reply = { messageId: parentId, channelId, guildId, type: MessageReferenceType.Default };
    expect(replyParentId(withReference(reply))).toBe(parentId);
    // older payloads leave the type and guild out
    expect(replyParentId(withReference({ messageId: parentId, channelId }))).toBe(parentId);
  });

  it('stops at a message that is not a reply', () => {
    expect(replyParentId(withReference(null))).toBeNull();
    // a reference without a message (a channel follow notice)
    expect(replyParentId(withReference({ channelId, guildId }))).toBeNull();
  });

  it('never follows a forward, even one from the same channel', () => {
    const forward = { messageId: parentId, channelId, guildId, type: MessageReferenceType.Forward };
    expect(replyParentId(withReference(forward))).toBeNull();
  });

  it('never follows a reference into another channel or server', () => {
    const otherChannel = { messageId: parentId, channelId: '500000000000000005', guildId };
    const otherGuild = { messageId: parentId, channelId, guildId: '600000000000000006' };
    expect(replyParentId(withReference(otherChannel))).toBeNull();
    expect(replyParentId(withReference(otherGuild))).toBeNull();
  });

  it('only ever follows a default reference in its own channel and server', async () => {
    const ids = fc.constantFrom(guildId, channelId, '500000000000000005', '600000000000000006');
    await fc.assert(
      fc.property(
        fc.record(
          {
            messageId: fc.constantFrom(parentId, ''),
            channelId: ids,
            guildId: ids,
            type: fc.constantFrom(MessageReferenceType.Default, MessageReferenceType.Forward, 7),
          },
          { requiredKeys: [] },
        ),
        (reference) => {
          const parent = replyParentId(withReference(reference));
          const followed =
            Boolean(reference.messageId) &&
            (reference.type === undefined || reference.type === MessageReferenceType.Default) &&
            reference.channelId === channelId &&
            (reference.guildId === undefined || reference.guildId === guildId);
          expect(parent).toBe(followed ? parentId : null);
        },
      ),
    );
  });
});

describe('prefixQuoteReply', () => {
  const file = new AttachmentBuilder(Buffer.from('gif'), { name: 'quote.gif' });

  it('puts a note in small print under the quote', () => {
    expect(prefixQuoteReply({ file, components: [], note: 'why' })).toEqual({
      files: [file],
      components: [],
      content: '-# why',
    });
  });

  it('sends no content without a note', () => {
    expect(prefixQuoteReply({ file, components: [], note: null })).toEqual({
      files: [file],
      components: [],
    });
  });
});
