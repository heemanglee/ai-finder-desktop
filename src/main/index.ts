import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, net, screen, shell, utilityProcess } from 'electron';
import { localAnswerGenerator } from './assistant/answer-generator';
import { registerAssistantIpc } from './assistant/assistant-ipc';
import { AssistantService } from './assistant/assistant-service';
import { Conversations } from './assistant/conversations';
import { registerFolderSummaryIpc } from './assistant/folder-summary-ipc';
import { registerSuggestedQuestionsIpc } from './assistant/suggested-questions-ipc';
import { registerBrowseIpc } from './files/browse-ipc';
import { registerWatchIpc } from './files/watch-ipc';
import { IndexingWorker } from './indexing-worker';
import { ModelInstaller } from './models/model-installer';
import { registerModelsIpc } from './models/models-ipc';
import { MODEL_SOURCES } from './models/sources';
import { registerSearchScopeIpc } from './search-scope-ipc';
import { createWindowOptions } from './window-options';
import { keepAppInBackground, windowHiddenForTests } from './test-window';
import { registerFileOpsIpc } from './file-ops-ipc';
import { registerPreviewIpc } from './text/preview-ipc';
import { registerTextIpc } from './text/text-ipc';
import { registerSystemIpc } from './system-ipc';

// End-to-end tests point the app at a temporary data folder.
const userDataDir = process.env.AIF_USER_DATA_DIR;
if (userDataDir) app.setPath('userData', userDataDir);

// Tests and scripted checks set AIF_TEST_HIDE_WINDOW=1 so the app never shows a window or
// takes the focus from what the user is doing.
const hideWindow = windowHiddenForTests();
if (hideWindow) keepAppInBackground(app, process.platform);

const indexingWorker = new IndexingWorker(() =>
  utilityProcess.fork(join(import.meta.dirname, 'indexing-worker.js'), [app.getPath('userData')], {
    serviceName: 'AI Finder indexing',
  }),
);

const sendToAllWindows = (channel: string, payload: unknown) => {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send(channel, payload);
};

// Electron's network stack, so downloads follow the system proxy settings.
const modelInstaller = new ModelInstaller({
  folder: join(app.getPath('userData'), 'models'),
  sources: MODEL_SOURCES,
  fetch: (url, init) => net.fetch(url, init),
});
registerModelsIpc(ipcMain, modelInstaller, sendToAllWindows);

registerSearchScopeIpc(ipcMain, indexingWorker, sendToAllWindows, () =>
  modelInstaller.isReady('embedding'),
);

registerAssistantIpc(
  ipcMain,
  new AssistantService({
    modelsInstalled: () => modelInstaller.allReady(),
    searchBodies: (request) => indexingWorker.request({ method: 'search', ...request }),
    answers: localAnswerGenerator(indexingWorker),
    conversations: new Conversations(indexingWorker),
  }),
);

registerFolderSummaryIpc(ipcMain);
registerSuggestedQuestionsIpc(ipcMain, (folder) =>
  indexingWorker.request({ method: 'folderQuestions', folder }),
);

registerBrowseIpc(ipcMain, { platform: process.platform, getPath: (name) => app.getPath(name) });
registerWatchIpc(ipcMain);
registerSystemIpc(ipcMain, process.platform, (url) => shell.openExternal(url));

function createMainWindow(): void {
  const window = new BrowserWindow(
    createWindowOptions(
      process.platform,
      join(import.meta.dirname, '../preload/index.cjs'),
      screen.getPrimaryDisplay().workAreaSize,
      hideWindow,
    ),
  );
  window.once('ready-to-show', () => {
    if (!hideWindow) window.show();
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
registerPreviewIpc();
