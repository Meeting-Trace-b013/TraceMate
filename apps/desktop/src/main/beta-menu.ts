import type { MenuItemConstructorOptions } from 'electron';

/**
 * Electron's default menu offers Reload and the developer tools. Reloading
 * ends a recording, so a beta build has neither. The Edit menu stays because
 * macOS needs it for copy and paste, and zoom stays for readability.
 */
export function betaMenu(
  platform: NodeJS.Platform,
): MenuItemConstructorOptions[] {
  return [
    ...(platform === 'darwin'
      ? [{ role: 'appMenu' } satisfies MenuItemConstructorOptions]
      : []),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
}
