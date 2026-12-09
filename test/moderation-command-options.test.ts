import { SlashCommandBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { moderationCommandSpecs } from '../src/features/moderation/index.js';

describe('moderation slash command definitions', () => {
  // Discord rejects the whole bulk registration when a required option follows an optional one.
  it.each(moderationCommandSpecs.map((spec) => [spec.name, spec] as const))(
    '%s lists required options before optional ones',
    (_name, spec) => {
      const builder = new SlashCommandBuilder().setName(spec.name).setDescription(spec.description);
      spec.options(builder);
      const required = builder.toJSON().options?.map((option) => option.required === true) ?? [];
      expect(required).toEqual([...required].sort((a, b) => Number(b) - Number(a)));
    },
  );
});
