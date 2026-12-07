import type { SidebarPlace } from '../shared/files';
import { Icon, type IconName } from './Icon';
import { useBrowserStore } from './store/browser-store';

const SECTIONS: { section: SidebarPlace['section']; title: string }[] = [
  { section: 'favorites', title: '즐겨찾기' },
  { section: 'locations', title: '위치' },
];

/**
 * Favorites use the folder outline. SidebarPlace has no kind, so locations are
 * told apart by name, as the prototype shows them (홈, 휴지통).
 */
export function placeIcon(place: SidebarPlace): IconName {
  if (place.section === 'favorites') return 'folder-line';
  return place.name === '휴지통' ? 'trash' : 'house';
}

export function Sidebar() {
  const places = useBrowserStore((state) => state.places);
  const current = useBrowserStore((state) => state.view?.folder.path);
  const openFolder = useBrowserStore((state) => state.openFolder);

  return (
    <div id="places">
      {SECTIONS.map(({ section, title }) => {
        const items = places.filter((place) => place.section === section);
        if (!items.length) return null;
        return [
          <h2 key={`${section}-title`}>{title}</h2>,
          ...items.map((place) => {
            const active = place.path === current;
            return (
              <button
                key={place.path}
                type="button"
                className={active ? 'place active' : 'place'}
                aria-current={active ? 'location' : undefined}
                onClick={() => void openFolder(place.path)}
              >
                <Icon name={placeIcon(place)} />
                <span>{place.name}</span>
              </button>
            );
          }),
        ];
      })}
    </div>
  );
}
