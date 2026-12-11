import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { aiChat, createAiChatRuntime } from '../src/features/ai-chat/index.js';

describe('createAiChatRuntime', () => {
  it('is undefined (feature off) without an API key', () => {
    expect(createAiChatRuntime(parseEnv({ DISCORD_TOKEN: 'x' }))).toBeUndefined();
    expect(
      createAiChatRuntime(
        parseEnv({ DISCORD_TOKEN: 'x', AI_CHAT_MODEL: 'm', REFUSELESS_API_KEY: '' }),
      ),
    ).toBeUndefined();
  });

  it('uses the default model and a $1 budget', () => {
    const runtime = createAiChatRuntime(parseEnv({ DISCORD_TOKEN: 'x', REFUSELESS_API_KEY: 'k' }));
    expect(runtime).toMatchObject({ apiKey: 'k', model: aiChat.defaultModel, capPico: 1e12 });
    expect(aiChat.defaultModel).toBe('qwen4-35b-abliterated');
  });

  it('takes the model and the budget from the environment', () => {
    const runtime = createAiChatRuntime(
      parseEnv({
        DISCORD_TOKEN: 'x',
        REFUSELESS_API_KEY: 'k',
        AI_CHAT_MODEL: 'other',
        AI_CHAT_DAILY_BUDGET_USD: '0.25',
      }),
    );
    expect(runtime).toMatchObject({ model: 'other', capPico: 2.5e11 });
    expect(runtime).not.toHaveProperty('searxngUrl');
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
