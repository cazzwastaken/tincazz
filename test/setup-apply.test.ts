import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applySetupAppeals, createSetupTicketPanel } from '../src/features/setup/apply.js';

const authorizedGuild = vi.hoisted(() => vi.fn());
const quickStartTickets = vi.hoisted(() => vi.fn());
const applyAppealsChannel = vi.hoisted(() => vi.fn());

vi.mock('../src/features/settings/log-settings.js', () => ({ authorizedGuild }));
vi.mock('../src/features/tickets/index.js', () => ({
  quickStartTickets,
  ticketModeText: { thread: 'private threads', channel: 'private channels' },
}));
vi.mock('../src/features/appeals/settings-command.js', () => ({ applyAppealsChannel }));
vi.mock('../src/features/appeals/index.js', () => ({
  appealsChannelId: () => undefined,
  countOpenAppeals: () => 0,
}));

const guild = { id: '100000000000000001' };
const actorId = '100000000000000002';
const context = { db: {}, actorId } as never;
const channelId = '100000000000000003';
const roleId = '100000000000000004';

beforeEach(() => {
  vi.clearAllMocks();
  authorizedGuild.mockResolvedValue(guild);
});

describe('/setup in-card changes', () => {
  it('creates the ticket panel through the same core as /tickets setup', async () => {
    quickStartTickets.mockResolvedValue({ ok: true, panelId: 1 });
    const result = await createSetupTicketPanel(context, { mode: 'thread', channelId, roleId });
    expect(quickStartTickets).toHaveBeenCalledWith(
      guild,
      actorId,
      { channelId, staffRoleId: roleId, mode: 'thread' },
      expect.any(Number),
    );
    expect(result).toMatchObject({ ok: true });
    expect(result.text).toContain(`<#${channelId}>`);
  });

  it('shows the refusal and keeps nothing when the panel cannot be created', async () => {
    quickStartTickets.mockResolvedValue({
      ok: false,
      reason: 'I need **Create Private Threads**.',
    });
    const result = await createSetupTicketPanel(context, { mode: 'thread', channelId, roleId });
    expect(result).toEqual({ ok: false, text: 'I need **Create Private Threads**.' });
  });

  it('turns appeals on with an optional ping role, or shows why not', async () => {
    applyAppealsChannel.mockResolvedValueOnce({ ok: true });
    const on = await applySetupAppeals(context, { channelId, roleId });
    expect(applyAppealsChannel).toHaveBeenCalledWith(
      guild,
      actorId,
      channelId,
      roleId,
      expect.any(Number),
    );
    expect(on.text).toContain(`pings <@&${roleId}>`);
    applyAppealsChannel.mockResolvedValueOnce({ ok: false, reason: 'public channel' });
    expect(await applySetupAppeals(context, { channelId })).toEqual({
      ok: false,
      text: 'public channel',
    });
    expect(applyAppealsChannel).toHaveBeenLastCalledWith(
      guild,
      actorId,
      channelId,
      null,
      expect.any(Number),
    );
  });

  it('changes nothing for someone who lost Manage Server', async () => {
    authorizedGuild.mockResolvedValue('You need **Manage Server**.');
    expect(await createSetupTicketPanel(context, { mode: 'thread', channelId, roleId })).toEqual({
      ok: false,
      text: 'You need **Manage Server**.',
      unauthorized: true,
    });
    expect(await applySetupAppeals(context, { channelId })).toMatchObject({ unauthorized: true });
    expect(quickStartTickets).not.toHaveBeenCalled();
    expect(applyAppealsChannel).not.toHaveBeenCalled();
  });
});
