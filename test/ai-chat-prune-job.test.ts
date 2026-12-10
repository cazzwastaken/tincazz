import { container } from '@sapphire/framework';
import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/index.js';
import { aiChatBudget, aiChatTurns } from '../src/db/schema.js';
import { aiChat, createAiChatPruneJob, recordTurn } from '../src/features/ai-chat/index.js';

const now = 1_700_000_000_000;

beforeEach(() => {
  container.db = openDatabase(':memory:');
  container.logger = { debug: () => undefined } as never;
});

const turn = (replyId: string) => ({
  replyId,
  guildId: '2',
  channelId: '3',
  userId: '1',
  parentId: null,
  question: 'q',
  answer: 'a',
});

describe('ai-chat-prune job', () => {
  it('deletes turns past the time to live and keeps the rest, with no answer needed', async () => {
    recordTurn(container.db, turn('old'), now - aiChat.memory.ttlMs - 1);
    // Inserted by hand: recordTurn itself prunes, so a later write would hide the job's work.
    container.db
      .insert(aiChatTurns)
      .values({ ...turn('fresh'), createdAt: now - 1000 })
      .run();
    const job = createAiChatPruneJob();
    expect(await job.run(undefined as never, now)).toBe(true);
    expect(
      container.db
        .select()
        .from(aiChatTurns)
        .all()
        .map((row) => row.replyId),
    ).toEqual(['fresh']);
  });

  it('deletes budget days before yesterday and keeps yesterday and today', async () => {
    for (const day of ['2023-11-01', '2023-11-12', '2023-11-13', '2023-11-14']) {
      container.db.insert(aiChatBudget).values({ day }).run();
    }
    // `now` is 2023-11-14 22:13 UTC.
    await createAiChatPruneJob().run(undefined as never, now);
    expect(
      container.db
        .select()
        .from(aiChatBudget)
        .all()
        .map((row) => row.day)
        .sort(),
    ).toEqual(['2023-11-13', '2023-11-14']);
  });

  it('runs at least hourly', () => {
    expect(createAiChatPruneJob().everyMs).toBeLessThanOrEqual(3_600_000);
  });
});
