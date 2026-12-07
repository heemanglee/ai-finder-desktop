import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import { registerBrowseIpc } from './files/browse-ipc';
import { IndexingWorker } from './indexing-worker';
import { createWindowOptions } from './window-options';
import { registerFileOpsIpc } from './file-ops-ipc';

const indexingWorker = new IndexingWorker(join(import.meta.dirname, 'indexing-worker.js'));

registerBrowseIpc(ipcMain, { platform: process.platform, getPath: (name) => app.getPath(name) });

function createMainWindow(): void {
  const window = new BrowserWindow(
    createWindowOptions(
      process.platform,
      join(import.meta.dirname, '../preload/index.cjs'),
      screen.getPrimaryDisplay().workAreaSize,
    ),
  );
  window.once('ready-to-show', () => {
    window.show();
  });

  // electron-vite sets this variable to the renderer dev server in development.
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
}

void app.whenReady().then(() => {
  indexingWorker.start();
  createMainWindow();

  // macOS keeps the app running without windows and reopens one from the Dock.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  indexingWorker.stop();
});

registerFileOpsIpc();
