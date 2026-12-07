import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IconSprite } from '../../src/renderer/Icon';
import { placeIcon } from '../../src/renderer/place-icon';
import type { PlaceRole, SidebarPlace } from '../../src/shared/files';

describe('placeIcon', () => {
  const roles: [PlaceRole, string][] = [
    ['home', 'house'],
    ['desktop', 'place-desktop'],
    ['documents', 'place-documents'],
    ['downloads', 'place-downloads'],
    ['trash', 'trash'],
    ['folder', 'folder-line'],
  ];

  it.each(roles)('shows the %s place with the %s icon', (role, icon) => {
    expect(placeIcon({ role })).toBe(icon);
  });

  it('picks the icon by role, not by the place name', () => {
    const trash: SidebarPlace = {
      section: 'locations',
      name: 'Trash',
      path: '/Users/me/.Trash',
      role: 'trash',
    };
    const named: SidebarPlace = {
      section: 'favorites',
      name: '휴지통',
      path: '/Users/me/휴지통',
      role: 'folder',
    };

    expect(placeIcon(trash)).toBe('trash');
    expect(placeIcon(named)).toBe('folder-line');
  });

  it('treats a role it does not know as a plain folder', () => {
    expect(placeIcon({ role: 'network' as PlaceRole })).toBe('folder-line');
  });

  it('draws every place icon from a symbol in the sprite', () => {
    const sprite = renderToStaticMarkup(createElement(IconSprite));

    for (const [, icon] of roles) expect(sprite).toContain(`<symbol id="i-${icon}"`);
  });

  it('draws the new place icons as line icons, like the house and trash icons', () => {
    const sprite = renderToStaticMarkup(createElement(IconSprite));
    const symbol = (id: string) =>
      new RegExp(`<symbol id="i-${id}"[^>]*>(.*?)</symbol>`).exec(sprite)?.[1];

    for (const id of ['place-desktop', 'place-documents', 'place-downloads']) {
      // A filled shape would carry the fill class, as the sparkle icon does.
      expect(symbol(id)).toBeTruthy();
      expect(symbol(id)).not.toContain('class="fill"');
      expect(sprite).toMatch(new RegExp(`<symbol id="i-${id}" viewBox="0 0 20 20">`));
    }
  });
});
