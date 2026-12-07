import { describe, expect, it } from 'vitest';
import { isInTrash, trashFolder } from '../../../src/main/files/trash';

describe('trashFolder', () => {
  it('is .Trash in the home folder on macOS', () => {
    expect(trashFolder('darwin', '/Users/kim')).toBe('/Users/kim/.Trash');
  });

  it('is absent on Windows, whose trash cannot be listed as a folder', () => {
    expect(trashFolder('win32', 'C:\\Users\\kim')).toBeUndefined();
  });
});

describe('isInTrash', () => {
  it('finds the macOS trash and items inside it, ignoring case', () => {
    const home = '/Users/kim';
    expect(isInTrash('/Users/kim/.Trash', 'darwin', home)).toBe(true);
    expect(isInTrash('/Users/kim/.Trash/', 'darwin', home)).toBe(true);
    expect(isInTrash('/Users/kim/.Trash/old/report.pdf', 'darwin', home)).toBe(true);
    expect(isInTrash('/users/KIM/.trash/report.pdf', 'darwin', home)).toBe(true);
  });

  it('does not count paths beside the macOS trash', () => {
    const home = '/Users/kim';
    expect(isInTrash('/Users/kim/.Trash2/a.txt', 'darwin', home)).toBe(false);
    expect(isInTrash('/Users/kim/Documents/.Trash/a.txt', 'darwin', home)).toBe(false);
    expect(isInTrash('/Users/kim/.Trash/../Documents', 'darwin', home)).toBe(false);
    expect(isInTrash('/Volumes/USB/.Trashes/501/a.txt', 'darwin', home)).toBe(false);
  });

  it('finds $Recycle.Bin under any Windows drive, ignoring case and separators', () => {
    const home = 'C:\\Users\\kim';
    expect(isInTrash('C:\\$Recycle.Bin', 'win32', home)).toBe(true);
    expect(isInTrash('C:\\$Recycle.Bin\\S-1-5-21\\$RABC.txt', 'win32', home)).toBe(true);
    expect(isInTrash('d:\\$RECYCLE.BIN\\x', 'win32', home)).toBe(true);
    expect(isInTrash('D:/$Recycle.Bin/x', 'win32', home)).toBe(true);
  });

  it('does not count a $Recycle.Bin below the Windows drive root', () => {
    const home = 'C:\\Users\\kim';
    expect(isInTrash('C:\\Users\\kim\\$Recycle.Bin\\a.txt', 'win32', home)).toBe(false);
    expect(isInTrash('C:\\$Recycle.Bin2\\a.txt', 'win32', home)).toBe(false);
    expect(isInTrash('C:\\Users\\kim\\Documents', 'win32', home)).toBe(false);
  });
});
