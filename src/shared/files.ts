/**
 * Identifies a file across renames and moves on the same drive. The main
 * process builds it from the OS file number (device and inode on macOS, volume
 * serial and file index on Windows). A move is reported as a path change of the
 * same FileId, not as a delete and an add, so the index is updated in place.
 */
export type FileId = string & { readonly __brand: 'FileId' };

export type EntryKind = 'folder' | 'file';

export interface FileEntry {
  id: FileId;
  /** Absolute path in the OS format. */
  path: string;
  name: string;
  kind: EntryKind;
  /** Size in bytes. Folders report 0. */
  size: number;
  /** ISO 8601 time of the last change. */
  modifiedAt: string;
  hidden: boolean;
}

export interface FolderListing {
  folder: FileEntry;
  entries: FileEntry[];
}

/** A place in the sidebar, such as the home folder or Documents. */
export interface SidebarPlace {
  section: 'favorites' | 'locations';
  name: string;
  path: string;
}

export interface TextFile {
  path: string;
  text: string;
  /** Sent back on save, so the main process can tell whether the file changed on disk in between. */
  modifiedAt: string;
}

/** Copy and move both take source paths and a destination folder. */
export interface TransferRequest {
  sources: string[];
  destinationFolder: string;
}
