import { describe, expect, it } from 'vitest';
import { validateManifest } from './backup.mjs';

describe('backup manifest', () => {
  const manifest = {
    format: 1,
    image: 'postgres:17-alpine@sha256:' + 'a'.repeat(64),
    checksums: ['b'.repeat(64), 'c'.repeat(64)],
  };

  it('accepts only the supported restore image format and both payload checksums', () => {
    expect(() => validateManifest(manifest)).not.toThrow();
    for (const invalid of [
      null,
      { ...manifest, format: 2 },
      { ...manifest, image: 'postgres:latest' },
      {
        ...manifest,
        image: 'somewhere.example/postgres:17-alpine@sha256:' + 'a'.repeat(64),
      },
      { ...manifest, checksums: [manifest.checksums[0]] },
      { ...manifest, checksums: [manifest.checksums[0], 'not-a-checksum'] },
    ]) {
      expect(() => validateManifest(invalid)).toThrow(
        'Unsupported backup manifest',
      );
    }
  });
});
