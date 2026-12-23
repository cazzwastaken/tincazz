import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isReadableName } from '../src/features/ai-chat/index.js';

describe('isReadableName properties', () => {
  it('never throws on any name', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (name) => void isReadableName(name)),
    );
  });

  it('never reads a name whose last extension is an archive or document, whatever precedes it', async () => {
    const bad = fc.constantFrom(
      'zip',
      'gz',
      'tgz',
      '7z',
      'rar',
      'jar',
      'docx',
      'xlsx',
      'pdf',
      'svg',
    );
    await fc.assert(
      fc.property(fc.string(), fc.constantFrom('c', 'txt', 'py'), bad, (stem, good, ext) => {
        expect(isReadableName(`${stem}.${good}.${ext}`)).toBe(false);
      }),
    );
  });

  it('is case-insensitive about the extension', async () => {
    await fc.assert(
      fc.property(fc.constantFrom('c', 'py', 'json', 'txt'), fc.boolean(), (ext, upper) => {
        expect(isReadableName(`file.${upper ? ext.toUpperCase() : ext}`)).toBe(true);
      }),
    );
  });
});
