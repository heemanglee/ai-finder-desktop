import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Temporary diagnostic for AIF-73, removed in the next commit.
it('AIF-73 diagnostic: when file times move', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aif-diag-'));
  const f = join(dir, 't.txt');
  try {
    let same = 0;
    for (let i = 0; i < 300; i++) {
      writeFileSync(f, 'aa');
      const a = statSync(f, { bigint: true });
      writeFileSync(f, 'bb');
      const b = statSync(f, { bigint: true });
      if (a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs) same++;
    }
    const rounds: { onWrite: boolean; onClose: boolean; fstatOnWrite: boolean }[] = [];
    for (let i = 0; i < 10; i++) {
      writeFileSync(f, 'aa');
      await new Promise((r) => setTimeout(r, 30));
      const fd = openSync(f, 'r+');
      const before = fstatSync(fd, { bigint: true });
      writeSync(fd, 'bb', 0);
      const viaPath = statSync(f, { bigint: true });
      const viaFd = fstatSync(fd, { bigint: true });
      await new Promise((r) => setTimeout(r, 30));
      closeSync(fd);
      const afterClose = statSync(f, { bigint: true });
      rounds.push({
        onWrite: viaPath.mtimeNs !== before.mtimeNs || viaPath.ctimeNs !== before.ctimeNs,
        fstatOnWrite: viaFd.mtimeNs !== before.mtimeNs,
        onClose: afterClose.mtimeNs !== viaPath.mtimeNs || afterClose.ctimeNs !== viaPath.ctimeNs,
      });
    }
    console.log(
      JSON.stringify({
        diag: 'AIF-73',
        platform: process.platform,
        sameBothTimes: same,
        of: 300,
        rounds,
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(true).toBe(true);
});
