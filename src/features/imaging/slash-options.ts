import type { SlashCommandOptionsOnlyBuilder } from 'discord.js';

/**
 * The slash options an image command takes its source from, which `interactionInputs` reads by
 * name: `image` (an attachment), `url` (a link) and `user` (an avatar). Option order is part of
 * what Discord shows, so each helper adds its options in the order of its name, and
 * `test/image-command-registration.test.ts` holds every command's registered JSON.
 */
type SourceOptionsBuilder = Pick<
  SlashCommandOptionsOnlyBuilder,
  'addAttachmentOption' | 'addStringOption' | 'addUserOption'
>;

/** `image`, then `url`: an uploaded image or GIF, or a link to one. */
export function addImageUrlOptions<B extends SourceOptionsBuilder>(
  builder: B,
  image = 'The image or GIF to use',
): B {
  builder
    .addAttachmentOption((option) => option.setName('image').setDescription(image))
    .addStringOption((option) =>
      option.setName('url').setDescription('A Discord, Tenor or Giphy link'),
    );
  return builder;
}

/** `user`: the user whose avatar is the source. */
export function addAvatarUserOption<B extends SourceOptionsBuilder>(
  builder: B,
  user = 'Whose avatar (default: you)',
): B {
  builder.addUserOption((option) => option.setName('user').setDescription(user));
  return builder;
}

/** `image`, `url`, `user`: for a command about an image, where an avatar is one more source. */
export function addImageSourceOptions<B extends SourceOptionsBuilder>(builder: B): B {
  return addAvatarUserOption(addImageUrlOptions(builder), "Use this user's avatar");
}

/**
 * `user`, `image`, `url`: for a command about a person (petpet, the avatar templates), where a
 * picture replaces the avatar.
 */
export function addAvatarSourceOptions<B extends SourceOptionsBuilder>(
  builder: B,
  descriptions: { user?: string; image?: string } = {},
): B {
  return addImageUrlOptions(
    addAvatarUserOption(builder, descriptions.user),
    descriptions.image ?? 'Use an image or GIF instead',
  );
}
