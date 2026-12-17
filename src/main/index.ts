import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, screen, utilityProcess } from 'electron';
import { localAnswerGenerator } from './assistant/answer-generator';
import { modelsInstalledIn, registerAssistantIpc } from './assistant/assistant-ipc';
import { AssistantService } from './assistant/assistant-service';
import { Conversations } from './assistant/conversations';
import { registerBrowseIpc } from './files/browse-ipc';
import { registerWatchIpc } from './files/watch-ipc';
import { IndexingWorker } from './indexing-worker';
import { registerSearchScopeIpc } from './search-scope-ipc';
import { createWindowOptions } from './window-options';
import { registerFileOpsIpc } from './file-ops-ipc';
import { registerTextIpc } from './text/text-ipc';

// End-to-end tests point the app at a temporary data folder.
const userDataDir = process.env.AIF_USER_DATA_DIR;
if (userDataDir) app.setPath('userData', userDataDir);

const indexingWorker = new IndexingWorker(() =>
  utilityProcess.fork(join(import.meta.dirname, 'indexing-worker.js'), [app.getPath('userData')], {
    serviceName: 'AI Finder indexing',
  }),
);

registerSearchScopeIpc(ipcMain, indexingWorker, (channel, payload) => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, payload);
});

registerAssistantIpc(
  ipcMain,
  new AssistantService({
    modelsInstalled: () => modelsInstalledIn(app.getPath('userData')),
    searchBodies: (request) => indexingWorker.request({ method: 'search', ...request }),
    answers: localAnswerGenerator(indexingWorker),
    conversations: new Conversations(indexingWorker),
  }),
);

registerBrowseIpc(ipcMain, { platform: process.platform, getPath: (name) => app.getPath(name) });
registerWatchIpc(ipcMain);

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
registerTextIpc();
