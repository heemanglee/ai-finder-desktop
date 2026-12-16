import type { ReactNode } from 'react';
import type { FileEntry } from '../../shared/files';
import type { ItemSearchState } from '../../shared/search-scope';
import { FileIcon } from '../FileIcon';
import { dateLabel, kindLabel, sizeLabel, sortEntries, type SortKey } from '../format';
import { Icon } from '../Icon';
import { SearchMark } from '../SearchMark';
import type { FolderView } from '../store/browser-store';
import { useViewStore } from '../store/view-store';
import { focusItem, hasCommandKey, itemProps, moveBy } from './item-events';

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: 'name', label: '이름' },
  { key: 'date', label: '수정일' },
  { key: 'size', label: '크기' },
  { key: 'kind', label: '종류' },
];

interface RowProps {
  entry: FileEntry;
  mark: ItemSearchState;
  /** 0 for the open folder's items, one more for each expanded folder below it. */
  depth: number;
  /** Whether a folder row is expanded. Undefined for files. */
  open: boolean | undefined;
  chosen: boolean;
}

function ListRow({ entry, mark, depth, open, chosen }: RowProps) {
  const { setExpanded, open: openItem } = useViewStore.getState();
  const toggle = (expand: boolean) => {
    void setExpanded(entry, expand).then(() => {
      focusItem(entry.path);
    });
  };

  return (
    <tr
      className={chosen ? 'chosen' : undefined}
      aria-level={depth + 1}
      aria-expanded={open}
      {...itemProps(entry)}
      onKeyDown={(event) => {
        if (hasCommandKey(event)) return;
        if (event.key === 'Enter') openItem(entry);
        else if (event.key === 'ArrowRight' && open === false) toggle(true);
        else if (event.key === 'ArrowLeft' && open === true) toggle(false);
        else if (event.key === 'ArrowDown') moveBy(1, event);
        else if (event.key === 'ArrowUp') moveBy(-1, event);
      }}
    >
      <td>
        <div className="name-cell" style={{ paddingLeft: depth * 16 }}>
          {open === undefined ? (
            <span className="disclosure-spacer"></span>
          ) : (
            <button
              type="button"
              className="disclosure"
              aria-label={`${entry.name} ${open ? '접기' : '펼치기'}`}
              title={`${entry.name} ${open ? '접기' : '펼치기'}`}
              aria-expanded={open}
              tabIndex={-1}
              onClick={() => {
                toggle(!open);
              }}
            >
              <Icon name="disclosure" />
            </button>
          )}
          <FileIcon name={entry.name} kind={entry.kind} size={16} />
          <span className="label">{entry.name}</span>
          <SearchMark state={mark} kind={entry.kind} />
        </div>
      </td>
      <td>{dateLabel(entry)}</td>
      <td>{sizeLabel(entry)}</td>
      <td>{kindLabel(entry)}</td>
    </tr>
  );
}

/**
 * The list view: a table sorted by the chosen column. Folders expand in place
 * with their items indented 16px a level, sorted by the same rule.
 */
export function ListView({ view }: { view: FolderView }) {
  const sort = useViewStore((state) => state.sort);
  const sortBy = useViewStore((state) => state.sortBy);
  const selected = useViewStore((state) => state.selected);
  const expanded = useViewStore((state) => state.expanded);

  const rows = (
    entries: FileEntry[],
    marks: Record<string, ItemSearchState>,
    depth: number,
  ): ReactNode[] =>
    sortEntries(entries, sort).flatMap((entry) => {
      const listing = entry.kind === 'folder' ? expanded[entry.path] : undefined;
      return [
        <ListRow
          key={entry.path}
          entry={entry}
          mark={marks[entry.path] ?? null}
          depth={depth}
          open={entry.kind === 'folder' ? listing !== undefined : undefined}
          chosen={selected.includes(entry.path)}
        />,
        ...(listing ? rows(listing.entries, listing.marks, depth + 1) : []),
      ];
    });

  return (
    <table className="list">
      <thead>
        <tr>
          {COLUMNS.map(({ key, label }) => {
            const sorted = sort.key === key;
            return (
              <th key={key} aria-sort={sorted ? sort.direction : 'none'}>
                <button
                  type="button"
                  onClick={() => {
                    sortBy(key);
                  }}
                >
                  {label}
                  {sorted && <span>{sort.direction === 'ascending' ? '⌃' : '⌄'}</span>}
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>{rows(view.entries, view.marks, 0)}</tbody>
    </table>
  );
}
