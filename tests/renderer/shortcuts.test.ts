import { describe, expect, it } from 'vitest';
import { shortcutAction, shortcutLabel } from '../../src/renderer/shortcuts';

const press = (
  key: string,
  modifiers: Partial<Record<'meta' | 'ctrl' | 'alt' | 'shift', boolean>>,
) => ({
  key,
  metaKey: modifiers.meta ?? false,
  ctrlKey: modifiers.ctrl ?? false,
  altKey: modifiers.alt ?? false,
  shiftKey: modifiers.shift ?? false,
});

describe('shortcutAction on macOS', () => {
  it('takes ⌘[ ⌘] ⌘↑ for back, forward, and up', () => {
    expect(shortcutAction(press('[', { meta: true }), 'darwin')).toBe('back');
    expect(shortcutAction(press(']', { meta: true }), 'darwin')).toBe('forward');
    expect(shortcutAction(press('ArrowUp', { meta: true }), 'darwin')).toBe('up');
  });

  it('ignores Ctrl and the Windows Alt+arrow keys', () => {
    expect(shortcutAction(press('[', { ctrl: true }), 'darwin')).toBeNull();
    expect(shortcutAction(press('ArrowLeft', { alt: true }), 'darwin')).toBeNull();
    expect(shortcutAction(press('ArrowUp', { alt: true }), 'darwin')).toBeNull();
  });

  it('ignores other modifiers held with ⌘ and keys without one', () => {
    expect(shortcutAction(press('[', { meta: true, shift: true }), 'darwin')).toBeNull();
    expect(shortcutAction(press('[', { meta: true, alt: true }), 'darwin')).toBeNull();
    expect(shortcutAction(press('[', { meta: true, ctrl: true }), 'darwin')).toBeNull();
    expect(shortcutAction(press('[', {}), 'darwin')).toBeNull();
    expect(shortcutAction(press('ArrowUp', {}), 'darwin')).toBeNull();
  });
});

describe('shortcutAction on Windows', () => {
  it('takes Ctrl in place of ⌘', () => {
    expect(shortcutAction(press('[', { ctrl: true }), 'win32')).toBe('back');
    expect(shortcutAction(press(']', { ctrl: true }), 'win32')).toBe('forward');
    expect(shortcutAction(press('ArrowUp', { ctrl: true }), 'win32')).toBe('up');
  });

  it('also takes the Explorer Alt+← Alt+→ Alt+↑ keys', () => {
    expect(shortcutAction(press('ArrowLeft', { alt: true }), 'win32')).toBe('back');
    expect(shortcutAction(press('ArrowRight', { alt: true }), 'win32')).toBe('forward');
    expect(shortcutAction(press('ArrowUp', { alt: true }), 'win32')).toBe('up');
  });

  it('ignores the Windows key, which stands for ⌘ in a browser, and mixed modifiers', () => {
    expect(shortcutAction(press('[', { meta: true }), 'win32')).toBeNull();
    expect(shortcutAction(press('ArrowLeft', { alt: true, ctrl: true }), 'win32')).toBeNull();
    expect(shortcutAction(press('ArrowLeft', { alt: true, shift: true }), 'win32')).toBeNull();
    expect(shortcutAction(press('ArrowLeft', {}), 'win32')).toBeNull();
  });
});

describe('shortcutLabel', () => {
  it('writes ⌘ on macOS and Ctrl on Windows', () => {
    expect(shortcutLabel('[', 'darwin')).toBe('⌘[');
    expect(shortcutLabel('[', 'win32')).toBe('Ctrl+[');
  });
});
