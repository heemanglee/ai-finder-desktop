import { FileIcon } from '../FileIcon';
import { sortEntries } from '../format';
import { SearchMark } from '../SearchMark';
import type { FolderView } from '../store/browser-store';
import { useViewStore } from '../store/view-store';
import { hasCommandKey, itemProps, moveBy } from './item-events';

/** The icon view: a grid of 56px icons with the name below. Arrow keys move one item at a time. */
export function IconView({ view }: { view: FolderView }) {
  const sort = useViewStore((state) => state.sort);
  const selected = useViewStore((state) => state.selected);
  const open = useViewStore((state) => state.open);

  return (
    <ul className="icons" aria-label="항목">
      {sortEntries(view.entries, sort).map((entry) => (
        <li
          key={entry.path}
          className={selected.includes(entry.path) ? 'tile chosen' : 'tile'}
          aria-label={entry.name}
          {...itemProps(entry)}
          onKeyDown={(event) => {
            if (hasCommandKey(event)) return;
            if (event.key === 'Enter') open(entry);
            else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') moveBy(1, event);
            else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') moveBy(-1, event);
          }}
        >
          <span className="art">
            <FileIcon name={entry.name} kind={entry.kind} size={56} />
          </span>
          <span className="caption">
            {entry.name}
            <SearchMark state={view.marks[entry.path] ?? null} kind={entry.kind} />
          </span>
        </li>
      ))}
    </ul>
  );
}
