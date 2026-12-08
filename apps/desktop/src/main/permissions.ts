import type {
  MediaAccessPermissionRequest,
  PermissionCheckHandlerHandlerDetails,
  PermissionRequest,
  Session,
  WebContents,
} from 'electron';

type RequestHandler = Parameters<Session['setPermissionRequestHandler']>[0];
type CheckHandler = Parameters<Session['setPermissionCheckHandler']>[0];
type RequestPermission = Parameters<NonNullable<RequestHandler>>[1];
type CheckPermission = Parameters<NonNullable<CheckHandler>>[1];

/** The narrow view of a requesting WebContents the policy needs. */
export type PermissionContents = Pick<WebContents, 'getURL'>;

/**
 * Chromium writes a Windows drive letter in upper case, while Node's
 * `pathToFileURL` keeps the case of the launch path. Drive letters are
 * case-insensitive, so compare them in upper case. The rest of the URL is
 * compared exactly.
 */
function comparableUrl(url: URL): string {
  url.hash = '';
  if (url.protocol === 'file:') {
    url.pathname = url.pathname.replace(
      /^\/([a-z]):/i,
      (_match, letter: string) => `/${letter.toUpperCase()}:`,
    );
  }
  return url.href;
}

/**
 * Exact match against the app's own renderer document. Only a fragment and
 * the case of a Windows drive letter may differ, so another file, path, port
 * or host never qualifies.
 */
export function isTrustedRendererUrl(
  url: string | undefined,
  rendererUrl: string,
): boolean {
  if (!url) return false;
  const candidate = URL.parse(url);
  const expected = URL.parse(rendererUrl);
  if (!candidate || !expected) return false;
  return comparableUrl(candidate) === comparableUrl(expected);
}

/** Electron reports file documents with the origin `file://`. */
export function rendererOrigin(rendererUrl: string): string | null {
  const url = URL.parse(rendererUrl);
  if (!url) return null;
  return url.protocol === 'file:' ? 'file://' : url.origin;
}

function isTrustedOrigin(origin: string | undefined, rendererUrl: string) {
  const expected = rendererOrigin(rendererUrl);
  if (!origin || !expected) return false;
  return origin.replace(/\/+$/, '') === expected.replace(/\/+$/, '');
}

function isTrustedContents(
  contents: PermissionContents | null,
  rendererUrl: string,
): contents is PermissionContents {
  return (
    contents !== null && isTrustedRendererUrl(contents.getURL(), rendererUrl)
  );
}

/**
 * Grant only an audio-only media request from the main frame of the app's own
 * renderer. Video, screen capture and every other permission stay denied.
 */
export function isAllowedPermissionRequest(
  contents: PermissionContents | null,
  permission: RequestPermission,
  details: PermissionRequest | MediaAccessPermissionRequest,
  rendererUrl: string,
): boolean {
  if (permission !== 'media') return false;
  if (!details.isMainFrame) return false;
  if (!isTrustedContents(contents, rendererUrl)) return false;
  if (!isTrustedRendererUrl(details.requestingUrl, rendererUrl)) return false;

  const mediaTypes =
    'mediaTypes' in details && Array.isArray(details.mediaTypes)
      ? details.mediaTypes
      : [];
  return mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio');
}

/** Permission checks back device labels and `permissions.query`. */
export function isAllowedPermissionCheck(
  contents: PermissionContents | null,
  permission: CheckPermission,
  requestingOrigin: string,
  details: PermissionCheckHandlerHandlerDetails,
  rendererUrl: string,
): boolean {
  if (permission !== 'media' || details.mediaType !== 'audio') return false;
  if (!details.isMainFrame) return false;
  if (!isTrustedContents(contents, rendererUrl)) return false;
  if (!isTrustedOrigin(requestingOrigin, rendererUrl)) return false;
  return (
    details.requestingUrl === undefined ||
    isTrustedRendererUrl(details.requestingUrl, rendererUrl)
  );
}

export interface PermissionPolicyOptions {
  rendererUrl: string;
  /** Asks the OS for microphone consent where it gates access (macOS). */
  ensureMicrophoneAccess(): Promise<boolean>;
}

export function createPermissionRequestHandler({
  rendererUrl,
  ensureMicrophoneAccess,
}: PermissionPolicyOptions): NonNullable<RequestHandler> {
  return (contents, permission, callback, details) => {
    if (
      !isAllowedPermissionRequest(contents, permission, details, rendererUrl)
    ) {
      callback(false);
      return;
    }

    ensureMicrophoneAccess().then(
      (allowed) => callback(allowed),
      () => callback(false),
    );
  };
}

export function createPermissionCheckHandler(
  rendererUrl: string,
): NonNullable<CheckHandler> {
  return (contents, permission, requestingOrigin, details) =>
    isAllowedPermissionCheck(
      contents,
      permission,
      requestingOrigin,
      details,
      rendererUrl,
    );
}

/** Shared IPC sender check: the main frame of the app's own renderer. */
export function isTrustedIpcSender(
  frame: { url: string } | null | undefined,
  mainFrame: unknown,
  rendererUrl: string,
): boolean {
  return (
    frame !== null &&
    frame !== undefined &&
    frame === mainFrame &&
    isTrustedRendererUrl(frame.url, rendererUrl)
  );
}
