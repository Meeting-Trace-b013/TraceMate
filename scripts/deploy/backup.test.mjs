import { describe, expect, it } from 'vitest';
import {
  lastBackupSlot,
  newestBackup,
  shouldWarn,
  validateManifest,
} from './backup.mjs';

describe('scheduled backup', () => {
  it('is due once per night, from 02:30 local time', () => {
    const today = new Date(2026, 11, 25, 2, 30);
    expect(lastBackupSlot(new Date(2026, 11, 25, 2, 30))).toEqual(today);
    expect(lastBackupSlot(new Date(2026, 11, 25, 23, 59))).toEqual(today);
    expect(lastBackupSlot(new Date(2026, 11, 25, 2, 29))).toEqual(
      new Date(2026, 11, 24, 2, 30),
    );
  });

  it('reads the newest published bundle and ignores everything else', () => {
    expect(
      newestBackup([
        'backup-2026-12-25T11-20-19.842Z-eb5337f6',
        'backup-2026-12-23T00-32-43.197Z-6225e33d',
        '.pending-abc',
        'update-20261226-040238-dd7af38',
        'backup-damaged',
      ]),
    ).toEqual(new Date('2026-12-25T11:20:19.842Z'));
    expect(newestBackup(['.pending-abc'])).toBeUndefined();
  });

  it('warns about an old or missing backup, at most once a day', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    const ago = (hours) => new Date(now - hours * 60 * 60 * 1000);
    expect(shouldWarn(now, ago(35), undefined)).toBe(false);
    expect(shouldWarn(now, ago(37), undefined)).toBe(true);
    expect(shouldWarn(now, undefined, undefined)).toBe(true);
    expect(shouldWarn(now, ago(37), ago(1))).toBe(false);
    expect(shouldWarn(now, ago(60), ago(21))).toBe(true);
  });
});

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
