import { contextBridge, ipcRenderer } from 'electron';
import { createApi } from './api';
import { createMockApi } from './mock';

// AIF_PRELOAD=mock swaps the IPC API for the prototype's sample data. The value is fixed at
// build time, so a build without it leaves the mock out of the preload bundle.
const api = __AIF_PRELOAD__ === 'mock' ? createMockApi() : createApi(ipcRenderer, process.platform);

contextBridge.exposeInMainWorld('aiFinder', api);
