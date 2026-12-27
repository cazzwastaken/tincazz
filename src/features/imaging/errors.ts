import { limits } from './config.js';

/** An expected failure whose message is safe to show the user as is. */
export class ImagingError extends Error {
  override name = 'ImagingError';
}

export const messages = {
  notAllowed: 'I can only fetch images from Discord, Tenor or Giphy links.',
  video: "That's a video. Use the Tenor or Giphy link for it instead.",
  notImage: "That doesn't look like a GIF, PNG, JPEG, WebP or AVIF image.",
  animatedAvif: "I can't read animated AVIF files. Use a GIF or an animated WebP instead.",
  tooLarge: 'That file is too big (over 25 MB).',
  download: "I couldn't download that image.",
  downloadTimeout: 'That image took too long to download.',
  tooManyPixels: 'That image is too large to work with.',
  outputTooBig: 'The result is too big even after shrinking.',
  captionTooLong: 'That caption is too long for this image.',
  captionTooLongChars: `Keep the caption under ${limits.captionChars} characters.`,
  emptyCaption: 'Give the caption some text.',
  greentextNoText: 'Give me some greentext, or pick a message with text.',
  spoiler: 'That image is marked as a spoiler.',
  lottie: "I can't use that kind of sticker.",
  busyUser: 'You already have an image in progress.',
  busy: "I'm busy with other images, try again in a moment.",
  timeout: 'That took too long. Try a smaller image.',
  emptyMessage: 'That message has no text or image I can use.',
  userNotFound: "I can't find that user.",
  messageNotFound: "I can't find that message.",
  quoteNotPerson: 'I can only quote messages people wrote, not bots, webhooks or system notices.',
  quoteNoText: 'That message has no text to quote.',
  quoteTooLong: `That message is too long to quote (over ${limits.quoteChars} characters or ${limits.quoteLines} lines).`,
  quoteChainNotReply: "That message isn't a reply, so I quoted just it.",
  quoteChainUnreadable: "I can't read the messages before it here, so I quoted just this one.",
  quoteChainMissing: "I can't find the message it replies to, so I quoted just this one.",
  quoteChainUnquotable:
    "The message it replies to can't be quoted with it (a bot's, without text, or too long), so I quoted just this one.",
  quoteRestyleNotYours: 'Only the person who made this quote can restyle it.',
  quoteRestyleTooFast: 'Give it a few seconds before restyling again.',
  quoteRestyleGone:
    "I can't restyle this quote: its message is gone, out of reach, or can't be quoted any more.",
  noAttachFiles: 'I need the Attach Files permission in this channel.',
  notAnimated: 'That effect needs an animated GIF.',
  noCaptionBar: "I couldn't find a caption bar to remove.",
} as const;

/** An effect that reorders frames refused for an animation too short to show it. */
export const fewFramesMessage = (count: number) =>
  `That effect needs an animated GIF of at least ${count} frames.`;
