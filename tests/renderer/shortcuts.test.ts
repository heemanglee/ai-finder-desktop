import { describe, expect, it } from 'vitest';
import {
  clickSelectMode,
  isSaveKey,
  shortcutAction,
  shortcutLabel,
} from '../../src/renderer/shortcuts';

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

describe('view mode keys (AIF-18)', () => {
  it('takes ⌘1~⌘4 on macOS and Ctrl+1~Ctrl+4 on Windows, in toolbar order', () => {
    const modes = ['icons', 'list', 'columns', 'gallery'];
    modes.forEach((view, index) => {
      const key = String(index + 1);
      expect(shortcutAction(press(key, { meta: true }), 'darwin')).toEqual({ view });
      expect(shortcutAction(press(key, { ctrl: true }), 'win32')).toEqual({ view });
    });
  });

  it('ignores the number keys with the other system key, Alt, or no modifier', () => {
    expect(shortcutAction(press('1', { ctrl: true }), 'darwin')).toBeNull();
    expect(shortcutAction(press('1', { meta: true }), 'win32')).toBeNull();
    expect(shortcutAction(press('1', { alt: true }), 'win32')).toBeNull();
    expect(shortcutAction(press('1', {}), 'darwin')).toBeNull();
    expect(shortcutAction(press('5', { meta: true }), 'darwin')).toBeNull();
  });
});

describe('clickSelectMode (AIF-18)', () => {
  const click = (modifiers: Partial<Record<'meta' | 'ctrl' | 'shift', boolean>>) => ({
    metaKey: modifiers.meta ?? false,
    ctrlKey: modifiers.ctrl ?? false,
    shiftKey: modifiers.shift ?? false,
  });

  it('adds items with ⌘-click on macOS and Ctrl-click on Windows', () => {
    expect(clickSelectMode(click({ meta: true }), 'darwin')).toBe('toggle');
    expect(clickSelectMode(click({ ctrl: true }), 'win32')).toBe('toggle');
    expect(clickSelectMode(click({ ctrl: true }), 'darwin')).toBe('only');
    expect(clickSelectMode(click({ meta: true }), 'win32')).toBe('only');
  });

  it('selects a range with Shift-click on both systems, and one item with a plain click', () => {
    expect(clickSelectMode(click({ shift: true }), 'darwin')).toBe('range');
    expect(clickSelectMode(click({ shift: true }), 'win32')).toBe('range');
    expect(clickSelectMode(click({}), 'darwin')).toBe('only');
  });
});

describe('isSaveKey (AIF-23)', () => {
  const keyPress = (key: string, modifiers: Partial<KeyboardEvent> = {}) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
  });

  it('is ⌘S on macOS and Ctrl+S on Windows', () => {
    expect(isSaveKey(keyPress('s', { metaKey: true }), 'darwin')).toBe(true);
    expect(isSaveKey(keyPress('s', { ctrlKey: true }), 'darwin')).toBe(false);
    expect(isSaveKey(keyPress('s', { ctrlKey: true }), 'win32')).toBe(true);
    expect(isSaveKey(keyPress('s', { metaKey: true }), 'win32')).toBe(false);
  });

  it('works with a Korean input source and ignores other keys and modifiers', () => {
    expect(isSaveKey(keyPress('ㄴ', { metaKey: true, code: 'KeyS' }), 'darwin')).toBe(true);
    expect(isSaveKey(keyPress('s'), 'darwin')).toBe(false);
    expect(isSaveKey(keyPress('s', { metaKey: true, shiftKey: true }), 'darwin')).toBe(false);
    expect(isSaveKey(keyPress('a', { metaKey: true, code: 'KeyA' }), 'darwin')).toBe(false);
  });
});
