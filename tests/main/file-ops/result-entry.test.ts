import { lstatSync, rmSync, symlinkSync, utimesSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileOps, type FileOpsDeps } from '../../../src/main/file-ops/file-ops';
import type { SystemHiddenReader } from '../../../src/main/files/hidden';
import { listFolder } from '../../../src/main/files/list-folder';
import type { FileEntry } from '../../../src/shared/files';
import { REAL_FILES_TIMEOUT_MS } from '../../real-files-timeout';
import { patientHiddenReader, setAttributes } from '../files/helpers';
import { TempTree, value } from './helpers';

/**
 * The FileEntry a file operation returns is the one `listFolder` returns for
 * the same item (preload API spec "파일 작업 결과 `FileEntry`", AIF-53): a link
 * takes the kind, size, and time of what it points to, keeps its own id, and
 * `hidden` follows the hidden rule, read once per result folder.
 */

vi.setConfig({ testTimeout: REAL_FILES_TIMEOUT_MS, hookTimeout: REAL_FILES_TIMEOUT_MS });

let tree: TempTree;

function makeOps(overrides: Partial<FileOpsDeps> = {}): FileOps {
  return new FileOps({
    platform: process.platform,
    trashItem: () => Promise.reject(new Error('not used')),
    openPath: () => Promise.resolve(''),
    readSystemHidden: patientHiddenReader,
    ...overrides,
  });
}

/** A link to a folder. Windows makes a junction, which needs no administrator rights. */
function folderLink(target: string, link: string): void {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

/** The id of the item itself, without following a link. */
function ownId(path: string): string {
  const stat = lstatSync(path, { bigint: true });
  return `${stat.dev.toString()}:${stat.ino.toString()}`;
}

/** The entry `listFolder` gives for the item, with the `hidden` the result should have. */
async function listedEntry(path: string, hidden = false): Promise<FileEntry> {
  const listing = value(await listFolder(dirname(path), patientHiddenReader));
  const entry = listing.entries.find((item) => item.path === path);
  if (!entry) throw new Error(`${path} is not listed`);
  return { ...entry, hidden };
}

beforeEach(() => {
  tree = new TempTree();
});

afterEach(() => {
  tree.remove();
});

describe('the result of an operation on a link to a folder', () => {
  beforeEach(() => {
    tree.file('target/inside.txt');
    const time = new Date('2026-03-04T05:06:07.000Z');
    utimesSync(tree.path('target'), time, time);
    tree.folder('a');
    folderLink(tree.path('target'), tree.path('a/link'));
    tree.folder('b');
  });

  it('is a folder with its own id when renamed', async () => {
    const id = ownId(tree.path('a/link'));

    const entry = value(await makeOps().rename(tree.path('a/link'), 'renamed'));

    expect(entry.kind).toBe('folder');
    expect(entry.id).toBe(id);
    expect(entry.modifiedAt).toBe('2026-03-04T05:06:07.000Z');
    expect(entry).toEqual(await listedEntry(tree.path('a/renamed')));
  });

  it('is a folder with its own id when moved', async () => {
    const id = ownId(tree.path('a/link'));

    const [entry] = value(
      await makeOps().move({ sources: [tree.path('a/link')], destinationFolder: tree.path('b') }),
    );

    expect(entry?.kind).toBe('folder');
    expect(entry?.id).toBe(id);
    expect(entry).toEqual(await listedEntry(tree.path('b/link')));
  });

  it('is a folder with the copy’s own id when copied', async () => {
    const [entry] = value(
      await makeOps().copy({ sources: [tree.path('a/link')], destinationFolder: tree.path('b') }),
    );

    expect(entry?.kind).toBe('folder');
    expect(entry?.id).toBe(ownId(tree.path('b/link')));
    expect(entry?.id).not.toBe(ownId(tree.path('target')));
    expect(entry).toEqual(await listedEntry(tree.path('b/link')));
  });
});

describe('the result of an operation on a link whose target is gone', () => {
  beforeEach(() => {
    tree.folder('target');
    tree.folder('a');
    folderLink(tree.path('target'), tree.path('a/broken'));
    rmSync(tree.path('target'), { recursive: true });
    tree.folder('b');
  });

  /** The link's own kind, size, and time, as `lstat` sees them. */
  function ownValues(path: string) {
    const stat = lstatSync(path, { bigint: true });
    return {
      id: ownId(path),
      kind: 'file',
      size: Number(stat.size),
      modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(),
    };
  }

  it('is the link itself when renamed', async () => {
    const entry = value(await makeOps().rename(tree.path('a/broken'), 'renamed'));

    expect(entry).toMatchObject(ownValues(tree.path('a/renamed')));
    expect(entry).toEqual(await listedEntry(tree.path('a/renamed')));
  });

  it('is the link itself when moved', async () => {
    const [entry] = value(
      await makeOps().move({ sources: [tree.path('a/broken')], destinationFolder: tree.path('b') }),
    );

    expect(entry).toMatchObject(ownValues(tree.path('b/broken')));
    expect(entry).toEqual(await listedEntry(tree.path('b/broken')));
  });

  it('is the copied link itself when copied', async () => {
    const [entry] = value(
      await makeOps().copy({ sources: [tree.path('a/broken')], destinationFolder: tree.path('b') }),
    );

    expect(entry).toMatchObject(ownValues(tree.path('b/broken')));
    expect(entry).toEqual(await listedEntry(tree.path('b/broken')));
  });
});

describe('the hidden value of results', () => {
  /** Counts the reads and reports `secret.txt` as having the hidden and system attributes. */
  function countingReader(): { reader: SystemHiddenReader; reads: string[][] } {
    const reads: string[][] = [];
    const reader: SystemHiddenReader = (folders) => {
      reads.push([...folders]);
      return Promise.resolve(folders.map(() => new Set(['secret.txt'])));
    };
    return { reader, reads };
  }

  it('reads the attributes of the destination once when copying several items', async () => {
    const sources = [tree.file('a/one.txt'), tree.file('a/secret.txt'), tree.folder('a/docs')];
    tree.folder('b');
    const { reader, reads } = countingReader();

    const entries = value(
      await makeOps({ readSystemHidden: reader }).copy({
        sources,
        destinationFolder: tree.path('b'),
      }),
    );

    expect(reads).toEqual([[tree.path('b')]]);
    expect(entries.map((entry) => [entry.name, entry.hidden])).toEqual([
      ['one.txt', false],
      ['secret.txt', true],
      ['docs', false],
    ]);
  });

  it('reads the attributes of the destination once when moving several items', async () => {
    const sources = [tree.file('a/one.txt'), tree.file('a/secret.txt'), tree.file('a/.env')];
    tree.folder('b');
    const { reader, reads } = countingReader();

    const entries = value(
      await makeOps({ readSystemHidden: reader }).move({
        sources,
        destinationFolder: tree.path('b'),
      }),
    );

    expect(reads).toEqual([[tree.path('b')]]);
    expect(entries.map((entry) => [entry.name, entry.hidden])).toEqual([
      ['one.txt', false],
      ['secret.txt', true],
      ['.env', true],
    ]);
  });

  it('reads the attributes of the folder for a rename and a new folder', async () => {
    const source = tree.file('a/one.txt');
    const { reader, reads } = countingReader();
    const ops = makeOps({ readSystemHidden: reader });

    expect(value(await ops.rename(source, 'secret.txt')).hidden).toBe(true);
    expect(value(await ops.createFolder(tree.path('a'), 'docs')).hidden).toBe(false);
    expect(reads).toEqual([[tree.path('a')], [tree.path('a')]]);
  });

  it('counts an item as not hidden and still succeeds when the attributes cannot be read', async () => {
    const source = tree.file('a/secret.txt');
    tree.folder('b');
    const failing: SystemHiddenReader = () => Promise.reject(new Error('attributes unavailable'));

    const [entry] = value(
      await makeOps({ readSystemHidden: failing }).copy({
        sources: [source],
        destinationFolder: tree.path('b'),
      }),
    );

    expect(entry).toMatchObject({ name: 'secret.txt', hidden: false });
  });
});

describe.runIf(process.platform === 'win32')('the hidden value of results on Windows', () => {
  it('is true for a file with the hidden and system attributes, copied or renamed', async () => {
    const source = tree.file('a/desktop.ini');
    setAttributes(source, '+h', '+s');
    tree.folder('b');
    const ops = makeOps();

    const [copied] = value(
      await ops.copy({ sources: [source], destinationFolder: tree.path('b') }),
    );
    const renamed = value(await ops.rename(source, 'settings.ini'));

    expect(copied).toMatchObject({ path: tree.path('b/desktop.ini'), hidden: true });
    expect(renamed).toMatchObject({ path: tree.path('a/settings.ini'), hidden: true });
  });

  it('is false for a file with only the hidden attribute', async () => {
    const source = tree.file('a/hidden-only.txt');
    setAttributes(source, '+h');

    expect(value(await makeOps().rename(source, 'still-shown.txt')).hidden).toBe(false);
  });
});
