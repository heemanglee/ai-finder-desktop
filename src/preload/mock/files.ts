import type {
  FileEntry,
  FilePreview,
  FolderListing,
  TextFile,
  TransferRequest,
} from '../../shared/files';
import type { Result } from '../../shared/result';
import { fail, ok } from './result';
import type { MockSearchScope } from './search-scope';
import { fileIdOf, type MockNode, type MockTree } from './tree';

/**
 * File operations on the mock tree, with the error codes main returns. A move
 * or rename keeps the node, so documents in the index report `document-moved`.
 */
export class MockFiles {
  constructor(
    private readonly tree: MockTree,
    private readonly scope: MockSearchScope,
    private readonly trashId: number,
  ) {}

  listFolder(path: string): Result<FolderListing> {
    const folder = this.tree.find(path);
    if (!folder) return fail('not-found', `No folder at ${path}.`, path);
    if (!folder.folder) return fail('invalid-input', `${path} is not a folder.`, path);
    return ok({
      folder: this.tree.entry(folder),
      entries: this.tree.children(folder.id).map((node) => this.tree.entry(node)),
    });
  }

  readText(path: string): Result<TextFile> {
    const node = this.tree.find(path);
    if (!node) return fail('not-found', `No file at ${path}.`, path);
    if (node.folder) return fail('invalid-input', `${path} is a folder.`, path);
    if (node.notText) {
      return fail('not-text', `${path} is not text in UTF-8, UTF-16, or EUC-KR.`, path);
    }
    return ok({ path, text: node.body, modifiedAt: node.modifiedAt });
  }

  /**
   * The rules of main's `files.preview`: the first 4,096 bytes of a text file,
   * without a character cut off at the end, the sample's thumbnail of an image
   * or a PDF, and `none` for other files. Images and PDFs without a thumbnail
   * give `none`, as main does when the OS makes none. A file that is not text
   * gives `none` too, as main gives it where `readText` would return `not-text`.
   */
  preview(path: string): Result<FilePreview> {
    const node = this.tree.find(path);
    if (!node) return fail('not-found', `No file at ${path}.`, path);
    if (node.folder) return fail('invalid-input', `${path} is a folder.`, path);
    if (node.thumbnail) return ok({ kind: 'image', dataUrl: node.thumbnail });
    if (node.notText || !PREVIEW_TEXT_EXTENSIONS.has(extensionOf(node.name))) {
      return ok({ kind: 'none' });
    }
    const start = new TextEncoder().encode(node.body).subarray(0, PREVIEW_TEXT_BYTES);
    return ok({ kind: 'text', text: new TextDecoder().decode(start, { stream: true }) });
  }

  writeText(file: TextFile): Result<FileEntry> {
    const node = this.tree.find(file.path);
    if (!node) return fail('not-found', `No file at ${file.path}.`, file.path);
    if (node.folder) return fail('invalid-input', `${file.path} is a folder.`, file.path);
    // Main refuses a save of a file that does not decode as `modified-on-disk`, never `not-text`.
    if (node.modifiedAt !== file.modifiedAt || node.notText) {
      return fail('modified-on-disk', `${file.path} changed on disk after it was read.`, file.path);
    }
    const changed = node.body !== file.text;
    node.body = file.text;
    node.size = new TextEncoder().encode(file.text).byteLength;
    node.modifiedAt = laterThan(node.modifiedAt);
    // The prototype processes a saved document again and publishes it at once (`reindexFile`).
    if (changed) this.scope.reprocess(node);
    return ok(this.tree.entry(node));
  }

  copy(request: TransferRequest): Result<FileEntry[]> {
    const checked = this.checkTransfer(request);
    if (!checked.ok) return checked;
    const { sources, destination } = checked.value;
    return ok(
      sources.map((source) => {
        const name = this.tree.freeName(destination.id, source.name, source.folder);
        return this.tree.entry(this.copyNode(source, destination.id, name));
      }),
    );
  }

  move(request: TransferRequest): Result<FileEntry[]> {
    const checked = this.checkTransfer(request);
    if (!checked.ok) return checked;
    const { sources, destination } = checked.value;
    const taken = sources.find(
      (source) =>
        source.parent !== destination.id && !this.tree.isFree(destination.id, source.name),
    );
    if (taken) {
      const path = `${this.tree.pathOf(destination.id)}/${taken.name}`;
      return fail('already-exists', `${path} already exists.`, path);
    }
    return ok(
      sources.map((source) => {
        this.relocate(source, () => {
          source.parent = destination.id;
        });
        return this.tree.entry(source);
      }),
    );
  }

  rename(path: string, newName: string): Result<FileEntry> {
    const node = this.tree.find(path);
    if (!node || node.parent === null) return fail('not-found', `No item at ${path}.`, path);
    const name = newName.trim();
    if (!isValidName(name)) {
      return fail('invalid-name', `"${newName}" is not a valid name.`, path);
    }
    if (!this.tree.isFree(node.parent, name, node.id)) {
      return fail('already-exists', `${name} already exists next to ${path}.`, path);
    }
    this.relocate(node, () => {
      node.name = name;
    });
    return ok(this.tree.entry(node));
  }

  createFolder(parentPath: string, name: string): Result<FileEntry> {
    const parent = this.tree.find(parentPath);
    if (!parent) return fail('not-found', `No folder at ${parentPath}.`, parentPath);
    if (!parent.folder) return fail('invalid-input', `${parentPath} is not a folder.`, parentPath);
    const trimmed = name.trim();
    if (!isValidName(trimmed)) {
      return fail('invalid-name', `"${name}" is not a valid name.`, parentPath);
    }
    if (!this.tree.isFree(parent.id, trimmed)) {
      return fail('already-exists', `${trimmed} already exists in ${parentPath}.`, parentPath);
    }
    const folder = this.tree.addFolder(parent.id, trimmed, new Date().toISOString());
    return ok(this.tree.entry(folder));
  }

  trash(paths: string[]): Result<null> {
    const nodes: MockNode[] = [];
    for (const path of paths) {
      const node = this.tree.find(path);
      if (!node || node.parent === null) return fail('not-found', `No item at ${path}.`, path);
      nodes.push(node);
    }
    for (const node of nodes) {
      // The OS trash keeps items with the same name apart, so the mock renames them.
      node.name = this.tree.freeName(this.trashId, node.name, node.folder, node.id);
      node.parent = this.trashId;
    }
    return ok(null);
  }

  openWithDefaultApp(path: string): Result<null> {
    return this.tree.find(path) ? ok(null) : fail('not-found', `No item at ${path}.`, path);
  }

  private checkTransfer(
    request: TransferRequest,
  ): Result<{ sources: MockNode[]; destination: MockNode }> {
    if (!request.sources.length) return fail('invalid-input', 'Nothing to copy or move.');
    const destination = this.tree.find(request.destinationFolder);
    if (!destination?.folder) {
      const path = request.destinationFolder;
      return fail('not-found', `No folder at ${path}.`, path);
    }
    const sources: MockNode[] = [];
    for (const path of request.sources) {
      const node = this.tree.find(path);
      if (!node || node.parent === null) return fail('not-found', `No item at ${path}.`, path);
      if (this.tree.within(destination.id, node.id)) {
        return fail('invalid-input', `Cannot put ${path} inside itself.`, path);
      }
      sources.push(node);
    }
    // Values in a Result are cloned, so the nodes are returned as-is here.
    return { ok: true, value: { sources, destination } };
  }

  private copyNode(source: MockNode, parent: number, name: string): MockNode {
    const copy = source.folder
      ? this.tree.addFolder(parent, name, source.modifiedAt)
      : this.tree.addFile(parent, name, source.size, source.modifiedAt, source.body);
    // Main copies the bytes as they are, so what they hold goes with the copy.
    if (source.thumbnail) copy.thumbnail = source.thumbnail;
    if (source.notText) copy.notText = true;
    for (const child of this.tree.children(source.id)) this.copyNode(child, copy.id, child.name);
    return copy;
  }

  /** Changes a node's place and reports each indexed document below it as moved. */
  private relocate(node: MockNode, change: () => void): void {
    const affected = [node, ...this.tree.descendants(node.id)].filter(
      (item) => this.scope.publishedText(item.id) !== undefined,
    );
    const before = new Map(affected.map((item) => [item.id, this.tree.pathOf(item.id)]));
    change();
    for (const item of affected) {
      this.scope.emit({
        type: 'document-moved',
        fileId: fileIdOf(item.id),
        fromPath: before.get(item.id) ?? '',
        toPath: this.tree.pathOf(item.id),
      });
    }
  }
}

/**
 * The name rule of `ipcInput` in src/shared/ipc-schemas.ts. The mock does not import zod:
 * electron-vite leaves dependencies out of the preload bundle, and a sandboxed preload
 * cannot load them.
 */
function isValidName(name: string): boolean {
  return (
    name.length > 0 && name.length <= 255 && !/[/\\]/.test(name) && name !== '.' && name !== '..'
  );
}

/** How much of a text file main's preview reads (`PREVIEW_TEXT_BYTES` in src/main/text/limits.ts). */
const PREVIEW_TEXT_BYTES = 4_096;

/** The extensions main previews as text, the same as the renderer's `isEditable`. */
const PREVIEW_TEXT_EXTENSIONS = new Set(['md', 'html', 'css', 'js', 'txt']);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Now, or one millisecond after `previous`, so a save always changes the modification time. */
function laterThan(previous: string): string {
  const now = Date.now();
  const last = Date.parse(previous);
  return new Date(now > last ? now : last + 1).toISOString();
}
