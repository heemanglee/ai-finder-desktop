import type { SidebarPlace } from '../shared/files';
import { Icon } from './Icon';
import { placeIcon } from './place-icon';
import { useBrowserStore } from './store/browser-store';

const SECTIONS: { section: SidebarPlace['section']; title: string }[] = [
  { section: 'favorites', title: '즐겨찾기' },
  { section: 'locations', title: '위치' },
];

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
