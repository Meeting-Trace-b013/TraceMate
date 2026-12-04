import { app, BrowserWindow, ipcMain, session } from 'electron';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { pathToFileURL } from 'node:url';
import { checkBackendChannel } from '../bridge';
import { checkBackendHealth } from './backend-health';

const rendererFile = join(__dirname, '../renderer/index.html');
const developmentUrl =
  !app.isPackaged && process.env.NODE_ENV === 'development'
    ? URL.parse(process.env.ELECTRON_RENDERER_URL ?? '')
    : null;
const rendererDevUrl =
  developmentUrl?.protocol === 'http:' &&
  developmentUrl.hostname === '127.0.0.1'
    ? developmentUrl.href
    : undefined;
const rendererUrl = rendererDevUrl ?? pathToFileURL(rendererFile).href;

function loadLocalEnvironment(): void {
  if (app.isPackaged) return;

  try {
    loadEnvFile(join(__dirname, '../../../../.env'));
  } catch (error) {
    if (!(
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    )) {
      throw error;
    }
  }
}

async function openWindow(): Promise<void> {
  const window = new BrowserWindow({
    title: 'TraceMate',
    width: 900,
    height: 640,
    minWidth: 360,
    minHeight: 440,
    show: false,
    backgroundColor: '#10151e',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());

  if (rendererDevUrl) {
    await window.loadURL(rendererDevUrl);
  } else {
    await window.loadFile(rendererFile);
  }
}

function reportLaunchError(error: unknown): void {
  console.error('TraceMate could not launch:', error);
  app.exit(1);
}

async function launch(): Promise<void> {
  await app.whenReady();
  loadLocalEnvironment();
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler(
    (_contents, _permission, callback) => {
      callback(false);
    },
  );

  ipcMain.handle(checkBackendChannel, (event) => {
    const frame = event.senderFrame;
    if (
      !frame ||
      frame !== event.sender.mainFrame ||
      frame.url !== rendererUrl
    ) {
      throw new Error('This renderer cannot check backend health.');
    }

    return checkBackendHealth();
  });

  await openWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void openWindow().catch(reportLaunchError);
    }
  });
}

void launch().catch(reportLaunchError);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
