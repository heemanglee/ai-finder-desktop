// Name rules the OS enforces beyond `ipcInput` in src/shared/ipc-schemas.ts,
// which already trims the name and rejects empty names, path separators,
// "." and "..". Checking them before touching the disk lets main answer
// `invalid-name` instead of a vague OS error.

/** Characters Windows does not allow in a file or folder name. */
const WINDOWS_FORBIDDEN = /[<>:"|?*]/;

function hasControlCharacter(name: string): boolean {
  for (let i = 0; i < name.length; i++) if (name.charCodeAt(i) < 0x20) return true;
  return false;
}

/** Device names Windows reserves, with or without an extension (`CON`, `nul.txt`, `COM1`). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.[^.]*)?$/i;

/**
 * Why the OS would refuse `name` as a file or folder name, or undefined when it
 * is fine. `platform` is a parameter so tests can check every OS on one machine.
 */
export function nameProblem(name: string, platform: NodeJS.Platform): string | undefined {
  if (name.length === 0) return 'The name is empty.';
  if (name === '.' || name === '..') return 'The name cannot be "." or "..".';
  if (/[/\\]/.test(name)) return 'The name cannot contain "/" or "\\".';
  if (name.includes('\u0000')) return 'The name cannot contain a null character.';
  if (platform === 'darwin' && name.includes(':')) {
    // Finder shows ":" as "/" and does not let users type it.
    return 'The name cannot contain ":" on macOS.';
  }
  if (platform === 'win32') {
    if (WINDOWS_FORBIDDEN.test(name) || hasControlCharacter(name))
      return 'The name cannot contain < > : " | ? * or control characters on Windows.';
    if (/[. ]$/.test(name)) return 'The name cannot end with a dot or a space on Windows.';
    if (WINDOWS_RESERVED.test(name)) return `"${name}" is a device name reserved by Windows.`;
  }
  return undefined;
}

/**
 * The name of the n-th copy of `name` (n ≥ 1), as the prototype and the mock
 * preload name it: `보고서 복사본 1.pdf`. The extension stays at the end, and a
 * folder or a name starting with a dot has no extension.
 */
export function copyName(name: string, folder: boolean, n: number): string {
  const dot = folder ? -1 : name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  return `${base} 복사본 ${String(n)}${extension}`;
}
