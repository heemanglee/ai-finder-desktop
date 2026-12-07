import type { SidebarPlace } from '../shared/files';
import type { IconName } from './Icon';

/**
 * The icon of each place role. Keyed by string because main may send a role the
 * renderer does not know yet. Such a place looks like a plain folder.
 */
const PLACE_ICONS = new Map<string, IconName>([
  ['home', 'house'],
  ['desktop', 'place-desktop'],
  ['documents', 'place-documents'],
  ['downloads', 'place-downloads'],
  ['trash', 'trash'],
  ['folder', 'folder-line'],
]);

/** Picks a sidebar place's icon by its role, never by its name, which changes with the OS language. */
export function placeIcon(place: Pick<SidebarPlace, 'role'>): IconName {
  return PLACE_ICONS.get(place.role) ?? 'folder-line';
}
