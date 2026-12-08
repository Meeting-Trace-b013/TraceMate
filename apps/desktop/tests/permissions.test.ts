import type {
  MediaAccessPermissionRequest,
  PermissionCheckHandlerHandlerDetails,
  WebContents,
} from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  createPermissionCheckHandler,
  createPermissionRequestHandler,
  isAllowedPermissionRequest,
  isTrustedIpcSender,
  isTrustedRendererUrl,
  rendererOrigin,
} from '../src/main/permissions';

type RequestHandler = ReturnType<typeof createPermissionRequestHandler>;
type RequestPermission = Parameters<RequestHandler>[1];
type RequestDetails = Parameters<RequestHandler>[3];

const fileRenderer = 'file:///C:/TraceMate/out/renderer/index.html';
const devRenderer = 'http://127.0.0.1:5173/';

const contents = (url = fileRenderer) =>
  ({ getURL: () => url }) as unknown as WebContents;

const audioRequest = (
  overrides: Partial<MediaAccessPermissionRequest> = {},
): MediaAccessPermissionRequest => ({
  isMainFrame: true,
  requestingUrl: fileRenderer,
  mediaTypes: ['audio'],
  securityOrigin: 'file:///',
  ...overrides,
});

function decide(
  handler: RequestHandler,
  webContents: WebContents,
  permission: RequestPermission,
  details: RequestDetails,
): Promise<boolean> {
  return new Promise((resolve) =>
    handler(webContents, permission, resolve, details),
  );
}

describe('renderer trust', () => {
  it('matches only the exact renderer document', () => {
    expect(isTrustedRendererUrl(fileRenderer, fileRenderer)).toBe(true);
    expect(isTrustedRendererUrl(`${fileRenderer}#join`, fileRenderer)).toBe(
      true,
    );
    expect(
      isTrustedRendererUrl('file:///C:/TraceMate/out/other.html', fileRenderer),
    ).toBe(false);
    expect(isTrustedRendererUrl('http://127.0.0.1:5174/', devRenderer)).toBe(
      false,
    );
    expect(isTrustedRendererUrl('http://localhost:5173/', devRenderer)).toBe(
      false,
    );
    expect(isTrustedRendererUrl(undefined, fileRenderer)).toBe(false);
    expect(isTrustedRendererUrl('not a url', fileRenderer)).toBe(false);
  });

  it('accepts the renderer when the launch path has a lowercase drive letter', () => {
    // Regression: launched from `c:\...`, Node builds `file:///c:/...` while
    // Chromium reports `file:///C:/...`, and every IPC call was refused.
    const launched = 'file:///c:/TraceMate/out/renderer/index.html';
    expect(isTrustedRendererUrl(fileRenderer, launched)).toBe(true);
    expect(isTrustedRendererUrl(launched, fileRenderer)).toBe(true);
    expect(
      isTrustedRendererUrl(
        'file:///d:/TraceMate/out/renderer/index.html',
        fileRenderer,
      ),
    ).toBe(false);
    expect(
      isTrustedRendererUrl(
        'file:///C:/tracemate/out/renderer/index.html',
        fileRenderer,
      ),
    ).toBe(false);
    expect(
      isTrustedRendererUrl(
        'file:///C:/TraceMate/out/renderer/Index.html',
        launched,
      ),
    ).toBe(false);
  });

  it('derives the origin Electron reports', () => {
    expect(rendererOrigin(fileRenderer)).toBe('file://');
    expect(rendererOrigin(devRenderer)).toBe('http://127.0.0.1:5173');
  });

  it('accepts IPC only from the trusted main frame', () => {
    const main = { url: fileRenderer };
    expect(isTrustedIpcSender(main, main, fileRenderer)).toBe(true);
    expect(isTrustedIpcSender({ url: fileRenderer }, main, fileRenderer)).toBe(
      false,
    );
    const foreign = { url: 'https://example.com/' };
    expect(isTrustedIpcSender(foreign, foreign, fileRenderer)).toBe(false);
    expect(isTrustedIpcSender(null, main, fileRenderer)).toBe(false);
  });
});

describe('permission request policy', () => {
  it('allows audio-only media from the app renderer', () => {
    expect(
      isAllowedPermissionRequest(
        contents(),
        'media',
        audioRequest(),
        fileRenderer,
      ),
    ).toBe(true);
    expect(
      isAllowedPermissionRequest(
        contents(devRenderer),
        'media',
        audioRequest({ requestingUrl: devRenderer }),
        devRenderer,
      ),
    ).toBe(true);
  });

  it.each([
    ['video only', { mediaTypes: ['video'] }],
    ['audio with video', { mediaTypes: ['audio', 'video'] }],
    ['an empty media list', { mediaTypes: [] }],
    ['missing media types', { mediaTypes: undefined }],
    ['a subframe', { isMainFrame: false }],
    ['another page', { requestingUrl: 'https://example.com/' }],
    ['another app file', { requestingUrl: 'file:///C:/evil.html' }],
  ] as const)('denies %s', (_name, overrides) => {
    expect(
      isAllowedPermissionRequest(
        contents(),
        'media',
        audioRequest(overrides as Partial<MediaAccessPermissionRequest>),
        fileRenderer,
      ),
    ).toBe(false);
  });

  it('denies a request whose web contents has left the renderer', () => {
    expect(
      isAllowedPermissionRequest(
        contents('https://example.com/'),
        'media',
        audioRequest(),
        fileRenderer,
      ),
    ).toBe(false);
  });

  it.each([
    'display-capture',
    'notifications',
    'geolocation',
    'clipboard-read',
    'openExternal',
    'hid',
    'speaker-selection',
    'unknown',
  ] as const)('denies the %s permission', (permission) => {
    expect(
      isAllowedPermissionRequest(
        contents(),
        permission,
        audioRequest(),
        fileRenderer,
      ),
    ).toBe(false);
  });
});

describe('createPermissionRequestHandler', () => {
  it('grants audio once the OS allows the microphone', async () => {
    const ensureMicrophoneAccess = vi.fn(async () => true);
    const handler = createPermissionRequestHandler({
      rendererUrl: fileRenderer,
      ensureMicrophoneAccess,
    });
    await expect(
      decide(handler, contents(), 'media', audioRequest()),
    ).resolves.toBe(true);
    expect(ensureMicrophoneAccess).toHaveBeenCalledOnce();
  });

  it('denies audio when the OS refuses or the check fails', async () => {
    const refused = createPermissionRequestHandler({
      rendererUrl: fileRenderer,
      ensureMicrophoneAccess: async () => false,
    });
    const failing = createPermissionRequestHandler({
      rendererUrl: fileRenderer,
      ensureMicrophoneAccess: async () => {
        throw new Error('unavailable');
      },
    });
    await expect(
      decide(refused, contents(), 'media', audioRequest()),
    ).resolves.toBe(false);
    await expect(
      decide(failing, contents(), 'media', audioRequest()),
    ).resolves.toBe(false);
  });

  it('denies video, untrusted frames and other permissions without asking the OS', async () => {
    const ensureMicrophoneAccess = vi.fn(async () => true);
    const handler = createPermissionRequestHandler({
      rendererUrl: fileRenderer,
      ensureMicrophoneAccess,
    });
    await expect(
      decide(
        handler,
        contents(),
        'media',
        audioRequest({ mediaTypes: ['video'] }),
      ),
    ).resolves.toBe(false);
    await expect(
      decide(
        handler,
        contents(),
        'media',
        audioRequest({ isMainFrame: false }),
      ),
    ).resolves.toBe(false);
    await expect(
      decide(
        handler,
        contents(),
        'media',
        audioRequest({ requestingUrl: 'https://example.com/' }),
      ),
    ).resolves.toBe(false);
    await expect(
      decide(handler, contents(), 'notifications', {
        isMainFrame: true,
        requestingUrl: fileRenderer,
      }),
    ).resolves.toBe(false);
    expect(ensureMicrophoneAccess).not.toHaveBeenCalled();
  });
});

describe('createPermissionCheckHandler', () => {
  const check = createPermissionCheckHandler(fileRenderer);
  const details = (
    overrides: Partial<PermissionCheckHandlerHandlerDetails> = {},
  ): PermissionCheckHandlerHandlerDetails => ({
    isMainFrame: true,
    mediaType: 'audio',
    requestingUrl: fileRenderer,
    ...overrides,
  });

  it('allows audio checks from the app renderer', () => {
    expect(check(contents(), 'media', 'file:///', details())).toBe(true);
    expect(
      check(
        contents(),
        'media',
        'file://',
        details({ requestingUrl: undefined }),
      ),
    ).toBe(true);
  });

  it('denies video, unknown media, other permissions and other origins', () => {
    const denied: [
      WebContents | null,
      Parameters<typeof check>[1],
      string,
      PermissionCheckHandlerHandlerDetails,
    ][] = [
      [contents(), 'media', 'file:///', details({ mediaType: 'video' })],
      [contents(), 'media', 'file:///', details({ mediaType: 'unknown' })],
      [contents(), 'notifications', 'file:///', details()],
      [contents(), 'media', 'https://example.com', details()],
      [contents(), 'media', 'file:///', details({ isMainFrame: false })],
      [
        contents(),
        'media',
        'file:///',
        details({ requestingUrl: 'file:///C:/evil.html' }),
      ],
      [null, 'media', 'file:///', details()],
      [contents('https://example.com/'), 'media', 'file:///', details()],
    ];
    for (const args of denied) expect(check(...args)).toBe(false);
  });

  it('uses the development origin when serving from Vite', () => {
    const devCheck = createPermissionCheckHandler(devRenderer);
    const devDetails = details({ requestingUrl: devRenderer });
    expect(
      devCheck(
        contents(devRenderer),
        'media',
        'http://127.0.0.1:5173',
        devDetails,
      ),
    ).toBe(true);
    expect(
      devCheck(
        contents(devRenderer),
        'media',
        'http://127.0.0.1:5174',
        devDetails,
      ),
    ).toBe(false);
  });
});
