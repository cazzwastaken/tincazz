import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { aiChat, createAiChatRuntime } from '../src/features/ai-chat/index.js';

describe('createAiChatRuntime', () => {
  it('is undefined (feature off) without an API key', () => {
    expect(createAiChatRuntime(parseEnv({ DISCORD_TOKEN: 'x' }))).toBeUndefined();
    expect(
      createAiChatRuntime(parseEnv({ DISCORD_TOKEN: 'x', REFUSELESS_API_KEY: '' })),
    ).toBeUndefined();
  });

  it('uses the configured model and a $1 budget, and streams', () => {
    const runtime = createAiChatRuntime(parseEnv({ DISCORD_TOKEN: 'x', REFUSELESS_API_KEY: 'k' }));
    expect(runtime).toMatchObject({
      apiKey: 'k',
      model: aiChat.model,
      capPico: 1e12,
      stream: true,
    });
    expect(aiChat.model).toBe('qwen4-35b-abliterated');
    expect(runtime).not.toHaveProperty('searxngUrl');
  });

  it('ignores the removed model and budget variables', () => {
    const runtime = createAiChatRuntime(
      parseEnv({
        DISCORD_TOKEN: 'x',
        REFUSELESS_API_KEY: 'k',
        AI_CHAT_MODEL: 'other',
        AI_CHAT_DAILY_BUDGET_USD: '0.25',
      }),
    );
    expect(runtime).toMatchObject({ model: aiChat.model, capPico: 1e12 });
  });

  it('searches the web only when a SearXNG URL is set', () => {
    const runtime = createAiChatRuntime(
      parseEnv({ DISCORD_TOKEN: 'x', REFUSELESS_API_KEY: 'k', SEARXNG_URL: 'http://searxng:8080' }),
    );
    expect(runtime?.searxngUrl).toBe('http://searxng:8080');
  });

  it('has no switch for pictures: they are always sent', () => {
    const base = { DISCORD_TOKEN: 'x', REFUSELESS_API_KEY: 'k' };
    expect(createAiChatRuntime(parseEnv({ ...base, AI_CHAT_VISION: 'true' }))).not.toHaveProperty(
      'vision',
    );
  });
});
