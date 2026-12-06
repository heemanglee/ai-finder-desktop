import { contextBridge } from 'electron';

// The API shared with the renderer. AIF-8 defines its functions and events in src/shared.
contextBridge.exposeInMainWorld('aiFinder', {});
