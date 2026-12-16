import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/preload/mock';
import { App } from '../../src/renderer/App';
import { Toolbar } from '../../src/renderer/Toolbar';
import type { AppPlatform } from '../../src/shared/api';

function render(component: () => React.ReactNode, platform: AppPlatform) {
  vi.stubGlobal('window', { aiFinder: createMockApi({ platform }) });
  return renderToStaticMarkup(createElement(component));
}

describe('toolbar by platform', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the ⌘ shortcuts in the back and forward tooltips on macOS', () => {
    const html = render(Toolbar, 'darwin');

    expect(html).toContain('aria-label="뒤로" title="뒤로 (⌘[)"');
    expect(html).toContain('aria-label="앞으로" title="앞으로 (⌘])"');
  });

  it('shows the Ctrl shortcuts on Windows, without the Alt keys, under the same names', () => {
    const html = render(Toolbar, 'win32');

    expect(html).toContain('aria-label="뒤로" title="뒤로 (Ctrl+[)"');
    expect(html).toContain('aria-label="앞으로" title="앞으로 (Ctrl+])"');
    expect(html).not.toContain('Alt');
  });

  it('shows the view mode keys in the view button tooltips, by platform (AIF-18)', () => {
    const mac = render(Toolbar, 'darwin');
    const windows = render(Toolbar, 'win32');

    expect(mac).toContain('aria-label="아이콘 보기" title="아이콘 보기 (⌘1)"');
    expect(mac).toContain('aria-label="갤러리 보기" title="갤러리 보기 (⌘4)"');
    expect(windows).toContain('aria-label="목록 보기" title="목록 보기 (Ctrl+2)"');
    expect(windows).toContain('aria-label="계층 보기" title="계층 보기 (Ctrl+3)"');
  });

  it('marks the window with the platform, which leaves room for the Windows window buttons', () => {
    expect(render(App, 'win32')).toContain('data-platform="win32"');
    expect(render(App, 'darwin')).toContain('data-platform="darwin"');
  });
});
