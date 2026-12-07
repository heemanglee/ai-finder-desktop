import { FileIcon } from './FileIcon';
import { pathSteps } from './format';
import { Icon } from './Icon';
import { placeIcon } from './Sidebar';
import { useBrowserStore } from './store/browser-store';

/** The folders from the top down to the current one. Each step opens its folder. */
export function PathBar() {
  const path = useBrowserStore((state) => state.view?.folder.path);
  const places = useBrowserStore((state) => state.places);
  const openFolder = useBrowserStore((state) => state.openFolder);
  if (!path) return null;

  return pathSteps(path).map((step, index) => {
    const location = places.find(
      (place) => place.section === 'locations' && place.path === step.path,
    );
    return [
      index > 0 && <Icon key={`${step.path}-sep`} name="forward" className="icon sep" />,
      <button key={step.path} type="button" onClick={() => void openFolder(step.path)}>
        {location ? (
          <Icon name={placeIcon(location)} />
        ) : (
          <FileIcon name={step.name} kind="folder" size={14} />
        )}
        <span>{step.name}</span>
      </button>,
    ];
  });
}
