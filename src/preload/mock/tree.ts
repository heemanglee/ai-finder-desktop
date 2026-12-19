import type { FileEntry, FileId } from '../../shared/files';

/** A file or folder in the mock file system. Bodies stand in for the text the worker extracts. */
export interface MockNode {
  id: number;
  parent: number | null;
  name: string;
  folder: boolean;
  /** Size in bytes. Folders report 0. */
  size: number;
  /** ISO 8601 in UTC, as `z.iso.datetime()` accepts it. */
  modifiedAt: string;
  body: string;
  /**
   * Supported documents inside this folder that the sample does not create, only
   * counts. The prototype's `bulk`: it shows the large folder confirmation without
   * thousands of nodes. The scan counts them, and only the documents in the tree
   * are processed after the confirmation.
   */
  bulk?: number;
  /**
   * A document another program holds locked, the prototype's `locked`. Scans skip
   * it with `temporarily-unavailable` and its published text stays.
   */
  locked?: boolean;
  /**
   * Bytes that are not text in UTF-8, UTF-16, or EUC-KR (a binary file, or
   * another encoding such as Shift_JIS) behind a text extension. `readText`
   * returns `not-text` for it and `preview` returns `none`, as main does.
   */
  notText?: boolean;
  /**
   * The PNG data URL `files.preview` gives for an image or a PDF. The real app
   * asks the OS for a thumbnail. Sample files without one give `none`.
   */
  thumbnail?: string;
}

/**
 * An in-memory file tree with absolute paths such as `/홈/ai-finder/README.md`.
 * Node ids never change, so a move or rename keeps the same FileId, as the OS
 * file number does in the real app.
 */
export class MockTree {
  private readonly nodes = new Map<number, MockNode>();
  private nextId = 1;

  addFolder(parent: number | null, name: string, modifiedAt = FOLDER_DATE): MockNode {
    return this.insert({ parent, name, folder: true, size: 0, modifiedAt, body: '' });
  }

  addFile(parent: number, name: string, size: number, modifiedAt: string, body = ''): MockNode {
    return this.insert({ parent, name, folder: false, size, modifiedAt, body });
  }

  private insert(fields: Omit<MockNode, 'id'>): MockNode {
    const node = { id: this.nextId++, ...fields };
    this.nodes.set(node.id, node);
    return node;
  }

  get(id: number): MockNode | undefined {
    return this.nodes.get(id);
  }

  /** All nodes in the order they were added, as the prototype's `files` map. */
  all(): MockNode[] {
    return [...this.nodes.values()];
  }

  children(id: number): MockNode[] {
    return this.all().filter((node) => node.parent === id);
  }

  /** The node and its ancestors, from the top folder down to the node. */
  ancestors(id: number | null): MockNode[] {
    const chain: MockNode[] = [];
    for (let node = id === null ? undefined : this.nodes.get(id); node;) {
      chain.unshift(node);
      node = node.parent === null ? undefined : this.nodes.get(node.parent);
    }
    return chain;
  }

  /** Everything below the folder, in the order nodes were added. */
  descendants(id: number): MockNode[] {
    return this.all().filter((node) => this.ancestors(node.parent).some((a) => a.id === id));
  }

  /** Whether `id` is `rootId` or inside it. */
  within(id: number, rootId: number): boolean {
    return this.ancestors(id).some((node) => node.id === rootId);
  }

  pathOf(id: number): string {
    return (
      '/' +
      this.ancestors(id)
        .map((node) => node.name)
        .join('/')
    );
  }

  find(path: string): MockNode | undefined {
    return this.all().find((node) => this.pathOf(node.id) === path);
  }

  entry(node: MockNode): FileEntry {
    return {
      id: fileIdOf(node.id),
      path: this.pathOf(node.id),
      name: node.name,
      kind: node.folder ? 'folder' : 'file',
      size: node.size,
      modifiedAt: node.modifiedAt,
      hidden: false,
    };
  }

  /** A name that is free in the folder: `이름 복사본 1.md`, `이름 복사본 2.md`, … as the prototype copies. */
  freeName(parent: number, name: string, folder: boolean, except?: number): string {
    if (this.isFree(parent, name, except)) return name;
    const dot = folder ? -1 : name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    for (let n = 1; ; n++) {
      const candidate = `${base} 복사본 ${String(n)}${extension}`;
      if (this.isFree(parent, candidate, except)) return candidate;
    }
  }

  isFree(parent: number, name: string, except?: number): boolean {
    return !this.children(parent).some((node) => node.name === name && node.id !== except);
  }
}

/** Folders in the prototype's sample have no date of their own. */
const FOLDER_DATE = '2026-12-01T03:00:00.000Z';

export function fileIdOf(id: number): FileId {
  // FileId is a branded string. The mock builds it from the node id.
  return `mock-${String(id)}` as FileId;
}

/** The node id in a FileId made by `fileIdOf`, or undefined for any other FileId. */
export function nodeIdOf(fileId: FileId): number | undefined {
  const match = /^mock-(\d+)$/.exec(fileId);
  return match ? Number(match[1]) : undefined;
}

/** TXT, Markdown, and PDF are the documents whose text is searched. */
export function isSupportedDocument(node: MockNode): boolean {
  return !node.folder && /\.(txt|md|pdf)$/i.test(node.name);
}
