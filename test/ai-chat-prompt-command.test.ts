import { PermissionFlagsBits } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../src/db/index.js';
import {
  aiChat,
  aiChatPrompt,
  aiChatPromptCommand,
  aiChatPromptSubmit,
  promptInputId,
  promptModalId,
  setAiChatPrompt,
} from '../src/features/ai-chat/index.js';
import { settingsNeedsManageServer } from '../src/features/settings/cards.js';
import { testDatabase } from './support/db.js';

vi.mock('../src/features/logs/send.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/features/logs/send.js')>()),
  logConfig: vi.fn(async () => true),
}));

let db: Db;
beforeEach(() => {
  db = testDatabase();
});

const submit = (text: string, permissions: bigint = PermissionFlagsBits.ManageGuild) => {
  const interaction = {
    guildId: 'g',
    user: { id: 'u' },
    memberPermissions: { has: (bit: bigint) => (permissions & bit) === bit },
    fields: { getTextInputValue: vi.fn((id: string) => (id === promptInputId ? text : '')) },
    reply: vi.fn(async (_options: unknown) => ({})),
  };
  return interaction;
};

describe('/settings aichat prompt', () => {
  it('opens a form prefilled with the current instructions', async () => {
    setAiChatPrompt(db, 'g', 'You are Kit.', 1);
    const showModal = vi.fn(async (_modal: unknown) => undefined);
    await aiChatPromptCommand({ guildId: 'g', showModal } as never, {
      db,
      logger: { warn: vi.fn() },
    });
    const json = JSON.stringify(showModal.mock.calls[0]?.[0]);
    expect(json).toContain(promptModalId);
    expect(json).toContain('You are Kit.');
    expect(json).toContain(String(aiChat.maxPromptChars));
  });

  it('saves what the form sends, and reports its length without echoing the text', async () => {
    const interaction = submit('  You are Kit.  ');
    await aiChatPromptSubmit(interaction as never, db);
    expect(aiChatPrompt(db, 'g')).toBe('You are Kit.');
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('12 of 4000');
  });

  it('clears the instructions when the form is sent empty', async () => {
    setAiChatPrompt(db, 'g', 'You are Kit.', 1);
    const interaction = submit('');
    await aiChatPromptSubmit(interaction as never, db);
    expect(aiChatPrompt(db, 'g')).toBeUndefined();
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain('cleared');
  });

  it('says so, and logs nothing, when the form changes nothing', async () => {
    setAiChatPrompt(db, 'g', 'You are Kit.', 1);
    const same = submit(' You are Kit. ');
    await aiChatPromptSubmit(same as never, db);
    expect(JSON.stringify(same.reply.mock.calls[0])).toContain('already the instructions');
    const none = submit('');
    setAiChatPrompt(db, 'g', '', 2);
    await aiChatPromptSubmit(none as never, db);
    expect(JSON.stringify(none.reply.mock.calls[0])).toContain('no instructions to clear');
  });

  it('needs Manage Server when the form is sent, not only when it is opened', async () => {
    const interaction = submit('You are Kit.', 0n);
    await aiChatPromptSubmit(interaction as never, db);
    expect(aiChatPrompt(db, 'g')).toBeUndefined();
    expect(JSON.stringify(interaction.reply.mock.calls[0])).toContain(settingsNeedsManageServer);
  });
});
