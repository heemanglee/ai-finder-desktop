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
  /**
   * Whether the item is hidden by the list rule: its name starts with a dot
   * (both OSes), or on Windows its hidden and system attributes are both on,
   * such as `desktop.ini`. An item with only the hidden attribute is not
   * hidden, and neither is one whose attributes cannot be read. `listFolder`
   * leaves hidden items out, so only a listing's `folder` can be hidden, such
   * as the macOS trash `~/.Trash`.
   */
  hidden: boolean;
}

export interface FolderListing {
  folder: FileEntry;
  entries: FileEntry[];
}

/**
 * Something changed right inside the watched folder, outside the app or not.
 * It carries no list of changed items: the renderer reads the whole folder
 * again. It also arrives once when the watched folder itself is deleted or
 * moved, after which main stops watching.
 */
export interface FolderChange {
  /** The absolute path of the watched folder, as `watchFolder` received it. */
  path: string;
}

/**
 * Which OS location a sidebar place is. Main decides it from the OS location
 * the path came from, never from the name, which changes with the OS language.
 * `desktop`, `documents`, and `downloads` are the default favorites (AIF-15).
 * The renderer picks the icon and the menu from it, and treats a value it does
 * not know as `folder`, so main can add values before the renderer does.
 */
export type PlaceRole = 'home' | 'desktop' | 'documents' | 'downloads' | 'trash' | 'folder';

/** A place in the sidebar, such as the home folder or Documents. */
export interface SidebarPlace {
  section: 'favorites' | 'locations';
  name: string;
  path: string;
  role: PlaceRole;
}

export interface TextFile {
  path: string;
  text: string;
  /** Sent back on save, so the main process can tell whether the file changed on disk in between. */
  modifiedAt: string;
}

/**
 * What `files.preview` shows of a file: the start of a text file, a PNG
 * thumbnail (`data:image/png;base64,...`, longest edge at most 512 px) of an
 * image or a PDF's first page, or `none` when there is nothing to show besides
 * the file's details.
 */
export type FilePreview =
  { kind: 'text'; text: string } | { kind: 'image'; dataUrl: string } | { kind: 'none' };

/** Copy and move both take source paths and a destination folder. */
export interface TransferRequest {
  sources: string[];
  destinationFolder: string;
}
