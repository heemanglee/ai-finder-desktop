import { useEffect, useLayoutEffect, useRef } from 'react';
import type { FileEntry } from '../../shared/files';
import { FileIcon } from '../FileIcon';
import { columnFolders, sortEntries } from '../format';
import { Icon } from '../Icon';
import { SearchMark } from '../SearchMark';
import { useBrowserStore, type FolderView } from '../store/browser-store';
import { useViewStore, type SubfolderListing } from '../store/view-store';
import { focusItem, hasCommandKey, itemProps, moveBy } from './item-events';
import { PreviewDetails, usePreview } from './Preview';

/** Arrow keys and Shift-click move through the open folder's column only. */
const CURRENT_COLUMN = 'ul.column:last-of-type';

const EMPTY: SubfolderListing = { entries: [], marks: {} };

/**
 * The column view: one column per folder from the home folder down to the open
 * one, the folders on the way shown gray. Clicking a folder opens it and adds a
 * column, and a selected file gets a preview column at the right end.
 */
export function ColumnView({ view }: { view: FolderView }) {
  const home = useBrowserStore(
    (state) => state.places.find((place) => place.role === 'home')?.path,
  );
  const openFolder = useBrowserStore((state) => state.openFolder);
  const goUp = useBrowserStore((state) => state.goUp);
  const sort = useViewStore((state) => state.sort);
  const selected = useViewStore((state) => state.selected);
  const columns = useViewStore((state) => state.columns);
  const loadColumns = useViewStore((state) => state.loadColumns);
  const { select, open } = useViewStore.getState();
  const wrap = useRef<HTMLDivElement>(null);
  // The folder → opened, whose column takes the keyboard focus once it is drawn.
  const entered = useRef<string | null>(null);

  const current = view.folder.path;
  const chain = columnFolders(current, home);
  // The top of the disk has no step of its own (`/`), but still gets its column.
  if (chain.at(-1)?.path !== current) chain.push({ name: view.folder.name, path: current });
  const upper = chain.slice(0, -1).map((step) => step.path);
  const upperKey = upper.join('\n');

  useEffect(() => {
    // The columns above are read again each time another folder opens (MVP spec "목록 자동 갱신").
    void loadColumns(upperKey ? upperKey.split('\n') : []);
  }, [loadColumns, upperKey, current]);

  const chosen = selected.length === 1 ? selected[0] : undefined;
  const previewed =
    view.entries.find((entry) => entry.path === chosen && entry.kind === 'file') ?? null;
  const preview = usePreview(previewed);

  // Keeps the open column and the preview in sight, scrolled to the right end.
  useLayoutEffect(() => {
    if (wrap.current) wrap.current.scrollLeft = wrap.current.scrollWidth;
  }, [current, previewed, upperKey]);

  // After →, the first item of the new column takes the focus so ↓ and ↑ go on
  // working, or the column itself when the folder is empty.
  useLayoutEffect(() => {
    const target = entered.current;
    entered.current = null;
    if (target !== current) return;
    const column = wrap.current?.querySelector<HTMLElement>(CURRENT_COLUMN);
    const first = column?.querySelector<HTMLElement>('[data-path]');
    (first ?? column)?.focus({ preventScroll: true });
  }, [current]);

  const enter = (folder: FileEntry) => {
    entered.current = folder.path;
    void openFolder(folder.path);
  };

  const onClick = (entry: FileEntry, folderPath: string) => {
    if (entry.kind === 'folder') void openFolder(entry.path);
    else if (folderPath !== current)
      void openFolder(folderPath).then(() => {
        select(entry.path);
      });
  };

  const leave = async () => {
    // ← opens the folder above and selects the folder it came from, as Finder does.
    await goUp();
    if (useBrowserStore.getState().view?.folder.path === current) return;
    select(current);
    focusItem(current);
  };

  return (
    <div className="columns" ref={wrap}>
      {chain.map((step, index) => {
        const last = index === chain.length - 1;
        const listing = last ? view : (columns[step.path] ?? EMPTY);
        const next = chain[index + 1]?.path;
        return (
          <ul
            key={step.path}
            className="column"
            aria-label={step.name}
            tabIndex={last ? -1 : undefined}
            onKeyDown={(event) => {
              // An empty open column holds the focus itself, and ← leaves it.
              if (event.target !== event.currentTarget || hasCommandKey(event)) return;
              if (event.key === 'ArrowLeft') void leave();
            }}
          >
            {sortEntries(listing.entries, sort).map((entry) => {
              const props = itemProps(entry, CURRENT_COLUMN);
              const classes = ['column-item'];
              if (entry.path === next) classes.push('trail');
              if (last && selected.includes(entry.path)) classes.push('chosen');
              return (
                <li
                  key={entry.path}
                  className={classes.join(' ')}
                  {...props}
                  onClick={(event) => {
                    if (entry.kind === 'file' && last) props.onClick(event);
                    else onClick(entry, step.path);
                  }}
                  onKeyDown={(event) => {
                    if (hasCommandKey(event)) return;
                    if (event.key === 'Enter') open(entry);
                    else if (event.key === 'ArrowDown') moveBy(1, event, CURRENT_COLUMN);
                    else if (event.key === 'ArrowUp') moveBy(-1, event, CURRENT_COLUMN);
                    else if (event.key === 'ArrowLeft') void leave();
                    else if (event.key === 'ArrowRight' && entry.kind === 'folder') enter(entry);
                  }}
                >
                  <FileIcon name={entry.name} kind={entry.kind} size={16} />
                  <span className="label">
                    {entry.name}
                    <SearchMark state={listing.marks[entry.path] ?? null} kind={entry.kind} />
                  </span>
                  {entry.kind === 'folder' && <Icon name="disclosure" className="icon chevron" />}
                </li>
              );
            })}
          </ul>
        );
      })}
      {previewed && (
        <div className="preview-column">
          <PreviewDetails
            entry={previewed}
            mark={view.marks[previewed.path] ?? null}
            artSize={96}
            preview={preview}
          />
        </div>
      )}
    </div>
  );
}
