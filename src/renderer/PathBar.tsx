import type { MouseEvent } from 'react';
import { FileIcon } from './FileIcon';
import { pathSteps } from './format';
import { Icon } from './Icon';
import { placeIcon } from './place-icon';
import { useBrowserStore } from './store/browser-store';

/**
 * Shows the full name of a step cut with an ellipsis. Only the steps before the
 * current folder shrink when the path does not fit (see .pathbar in finder.css).
 */
function showFullNameWhenCut(event: MouseEvent<HTMLButtonElement>, name: string) {
  const label = event.currentTarget.querySelector(':scope > span:last-child');
  if (label && label.scrollWidth > label.clientWidth) event.currentTarget.title = name;
  else event.currentTarget.removeAttribute('title');
}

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
      <button
        key={step.path}
        type="button"
        onClick={() => void openFolder(step.path)}
        onMouseEnter={(event) => {
          showFullNameWhenCut(event, step.name);
        }}
      >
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
