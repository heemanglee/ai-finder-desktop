import { FileIcon } from './FileIcon';
import { dateLabel, kindLabel, sizeLabel } from './format';
import { Icon } from './Icon';
import { SearchMark } from './SearchMark';
import { useBrowserStore } from './store/browser-store';

// The list view of the current folder, read-only for now. Sorting, selection, expanding
// folders, and the other views come with AIF-18.
const COLUMNS = ['이름', '수정일', '크기', '종류'];

export function FileView() {
  const view = useBrowserStore((state) => state.view);
  if (!view) return null;

  return (
    <>
      {view.summary !== null && (
        <div id="summary" className="summary" title={view.summary}>
          <Icon name="sparkle" />
          <span>{view.summary}</span>
        </div>
      )}
      <div id="view" className="view">
        {view.entries.length > 0 && (
          <table className="list">
            <thead>
              <tr>
                {COLUMNS.map((column, index) => (
                  <th key={column} aria-sort={index === 0 ? 'ascending' : 'none'}>
                    <button type="button">
                      {column}
                      {index === 0 && <span>⌃</span>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.entries.map((entry) => (
                <tr
                  key={entry.id}
                  aria-level={1}
                  aria-expanded={entry.kind === 'folder' ? false : undefined}
                >
                  <td>
                    <div className="name-cell">
                      {entry.kind === 'folder' ? (
                        <button
                          type="button"
                          className="disclosure"
                          aria-label={`${entry.name} 펼치기`}
                          title={`${entry.name} 펼치기`}
                          aria-expanded={false}
                          tabIndex={-1}
                        >
                          <Icon name="disclosure" />
                        </button>
                      ) : (
                        <span className="disclosure-spacer"></span>
                      )}
                      <FileIcon name={entry.name} kind={entry.kind} size={16} />
                      <span className="label">{entry.name}</span>
                      <SearchMark state={view.marks[entry.path] ?? null} kind={entry.kind} />
                    </div>
                  </td>
                  <td>{dateLabel(entry)}</td>
                  <td>{sizeLabel(entry)}</td>
                  <td>{kindLabel(entry)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p id="empty">{view.entries.length ? '' : '빈 폴더입니다.'}</p>
    </>
  );
}
