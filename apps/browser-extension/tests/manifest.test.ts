import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { statusText } from '../src/popup-text';
import { clipText, parsePairingCode } from '../src/protocol';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
);
const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

/** Chrome and Edge derive an unpacked extension's ID from its public key. */
function idFromKey(key: string): string {
  const hex = createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32);
  return [...hex]
    .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
    .join('');
}

describe('extension manifest', () => {
  it('is Manifest V3 with the package version', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.version).toBe(pkg.version);
  });

  it('asks only for storage, alarms and the loopback host', () => {
    expect(manifest.permissions).toEqual(['storage', 'alarms']);
    expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*']);
    expect(manifest.optional_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toBeUndefined();
    const text = JSON.stringify(manifest);
    for (const broad of [
      '<all_urls>',
      'tabs',
      'webRequest',
      'scripting',
      'history',
      'cookies',
      'debugger',
      'nativeMessaging',
      'desktopCapture',
      'tabCapture',
    ]) {
      expect(text).not.toContain(`"${broad}"`);
    }
  });

  it('runs the content script only in Google Meet top frames', () => {
    expect(manifest.content_scripts).toEqual([
      {
        matches: ['https://meet.google.com/*'],
        js: ['content.js'],
        run_at: 'document_idle',
        all_frames: false,
      },
    ]);
  });

  it('exposes nothing to web pages or other extensions', () => {
    expect(manifest.externally_connectable).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
    // The default extension CSP already forbids remote and inline code.
    expect(manifest.content_security_policy).toBeUndefined();
    expect(manifest.background).toEqual({ service_worker: 'background.js' });
  });

  it('pins the development extension ID the desktop allows by default', () => {
    expect(idFromKey(manifest.key)).toBe('afjhkjapjeflbcfoeenlphbccleeloph');
  });
});

describe('pairing code and popup text', () => {
  it('parses the desktop pairing code', () => {
    expect(parsePairingCode(`TM1.47615.${'Z'.repeat(43)}`)).toEqual({
      port: 47615,
      token: 'Z'.repeat(43),
    });
    expect(parsePairingCode(`TM1.1023.${'Z'.repeat(43)}`)).toBeNull();
    expect(parsePairingCode(`TM1.49152.${'Z'.repeat(43)}`)).toBeNull();
  });

  it('clips text without splitting a character', () => {
    expect(clipText('ab😀', 3)).toBe('ab');
    expect(clipText('abc', 3)).toBe('abc');
  });

  it('describes each link result in plain words', () => {
    const base = { paired: true, port: 47615, lastContactAt: null };
    expect(statusText({ ...base, paired: false, result: null })).toMatch(
      /Not paired/u,
    );
    expect(statusText({ ...base, result: 'connected' })).toMatch(/Connected/u);
    expect(statusText({ ...base, result: 'unauthorized' })).toMatch(
      /refused this pairing code/u,
    );
    expect(statusText({ ...base, result: 'unreachable' })).toMatch(
      /port 47615/u,
    );
    expect(statusText({ ...base, result: null })).toMatch(/Waiting/u);
  });
});
