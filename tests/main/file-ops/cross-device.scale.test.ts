import { mkdtempSync, rmSync, writeSync, openSync, closeSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileOps } from '../../../src/main/file-ops/file-ops';
import { value } from './helpers';

/**
 * Time of a real move of a large file to another drive, which reads the
 * original again and the copy before removing the original (AIF-73). It needs
 * a folder on another drive than the temporary folder, so it runs only with
 * AIF_MOVE_SCALE_DIR set to one, for example a disk image mounted in a
 * temporary folder. AIF_MOVE_SCALE_MB sets the size (default 1024).
 */
const otherDrive = process.env.AIF_MOVE_SCALE_DIR;
const sizeMb = Number(process.env.AIF_MOVE_SCALE_MB ?? '1024');
const rounds = 3;

function writeLargeFile(path: string): void {
  const chunk = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 31 + 7) % 251;
  const fd = openSync(path, 'w');
  try {
    for (let i = 0; i < sizeMb; i++) writeSync(fd, chunk);
  } finally {
    closeSync(fd);
  }
}

describe.skipIf(!otherDrive)('FileOps.move of a large file to another drive', () => {
  it(`moves ${String(sizeMb)} MB`, { timeout: 30 * 60 * 1000 }, async () => {
    const ops = new FileOps({
      platform: process.platform,
      trashItem: () => Promise.reject(new Error('not used')),
      openPath: () => Promise.resolve(''),
    });
    const source = mkdtempSync(join(tmpdir(), 'aif-move-scale-'));
    const destination = mkdtempSync(join(otherDrive ?? '', 'aif-move-scale-'));
    const times: number[] = [];
    try {
      for (let round = 0; round < rounds; round++) {
        const file = join(source, `large-${String(round)}.bin`);
        writeLargeFile(file);
        const started = performance.now();
        value(await ops.move({ sources: [file], destinationFolder: destination }));
        times.push(Math.round(performance.now() - started));
        expect(existsSync(file)).toBe(false);
        const moved = join(destination, `large-${String(round)}.bin`);
        expect(statSync(moved).size).toBe(sizeMb * 1024 * 1024);
        rmSync(moved);
      }
    } finally {
      rmSync(source, { recursive: true, force: true });
      rmSync(destination, { recursive: true, force: true });
    }
    console.log(JSON.stringify({ case: 'AIF-73 cross-drive move', sizeMb, moveMs: times }));
  });
});
