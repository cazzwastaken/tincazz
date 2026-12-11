import { describe, expect, it } from 'vitest';
import { aiChat, buildCommandSummary, buildRequestBody } from '../src/features/ai-chat/index.js';

describe('command summary', () => {
  it('lists commands sorted, one per line, with the same text for the same commands', () => {
    const a = buildCommandSummary([
      { name: 'ping', description: 'Replies with pong' },
      { name: 'daily', description: 'Claim\nyour   daily coins' },
      { name: 'nodesc' },
    ]);
    const b = buildCommandSummary([
      { name: 'nodesc', description: null },
      { name: 'daily', description: 'Claim your daily coins' },
      { name: 'ping', description: 'Replies with pong' },
    ]);
    expect(a).toBe(b);
    expect(a?.split('\n').slice(1)).toEqual([
      '/daily: Claim your daily coins',
      '/nodesc',
      '/ping: Replies with pong',
    ]);
  });

  it('is undefined for no commands', () => {
    expect(buildCommandSummary([])).toBeUndefined();
  });

  it('keeps whole lines and stays inside the limit', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      name: `cmd${String(i).padStart(3, '0')}`,
      description: 'does a thing that is described in a few words',
    }));
    const text = buildCommandSummary(many) ?? '';
    expect(text.length).toBeLessThanOrEqual(aiChat.commands.maxChars);
    expect(text.split('\n').at(-1)).toMatch(/^\/cmd\d{3}: does a thing/);
  });

  it('goes after the fixed rules and before the server instructions', () => {
    const commands = buildCommandSummary([{ name: 'ping', description: 'pong' }]);
    const system = String(
      buildRequestBody('m', 'q', { commands, serverPrompt: 'You are Kit.' }).messages[0]?.content,
    );
    expect(system.indexOf('/ping: pong')).toBeGreaterThan(0);
    expect(system.indexOf('/ping: pong')).toBeLessThan(system.indexOf('You are Kit.'));
  });
});
