/**
 * IPC channel names shared by the preload script and the main process. Calls
 * use `ipcRenderer.invoke`, and events use `webContents.send`.
 */
export const IPC = {
  files: {
    sidebarPlaces: 'files:sidebarPlaces',
    startFolder: 'files:startFolder',
    listFolder: 'files:listFolder',
    watchFolder: 'files:watchFolder',
    /** Event: a `FolderChange`, sent only to the window that asked for the watch. */
    folderChanged: 'files:folderChanged',
    readText: 'files:readText',
    writeText: 'files:writeText',
    preview: 'files:preview',
    copy: 'files:copy',
    move: 'files:move',
    rename: 'files:rename',
    createFolder: 'files:createFolder',
    trash: 'files:trash',
    openWithDefaultApp: 'files:openWithDefaultApp',
  },
  searchScope: {
    include: 'searchScope:include',
    exclude: 'searchScope:exclude',
    refresh: 'searchScope:refresh',
    cancelJob: 'searchScope:cancelJob',
    confirmJob: 'searchScope:confirmJob',
    jobs: 'searchScope:jobs',
    itemStates: 'searchScope:itemStates',
    includedItems: 'searchScope:includedItems',
    event: 'searchScope:event',
  },
  assistant: {
    ask: 'assistant:ask',
    suggestedQuestions: 'assistant:suggestedQuestions',
    folderSummary: 'assistant:folderSummary',
    conversations: 'assistant:conversations',
    conversation: 'assistant:conversation',
    event: 'assistant:event',
  },
  models: {
    status: 'models:status',
    install: 'models:install',
    /** Event: the status of both models, sent to every window. */
    statusChanged: 'models:statusChanged',
  },
  system: {
    /** Takes no input. */
    openAccessSettings: 'system:openAccessSettings',
  },
} as const;
