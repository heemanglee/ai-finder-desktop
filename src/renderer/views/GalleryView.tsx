import { FileIcon } from '../FileIcon';
import { sortEntries } from '../format';
import type { FolderView } from '../store/browser-store';
import { stageEntry, useViewStore } from '../store/view-store';
import { hasCommandKey, itemProps, moveBy } from './item-events';
import { PreviewArt, PreviewDetails, usePreview } from './Preview';

/**
 * The gallery view: a large preview of a selected item (the first item when
 * none is) on a stage, and a strip of all items below it. The strip marks the
 * selected items, which always include the one on the stage.
 */
export function GalleryView({ view }: { view: FolderView }) {
  const sort = useViewStore((state) => state.sort);
  const selected = useViewStore((state) => state.selected);
  const focus = useViewStore((state) => state.focus);
  const open = useViewStore((state) => state.open);

  const items = sortEntries(view.entries, sort);
  const shown = stageEntry(items, selected, focus);
  const preview = usePreview(shown);
  if (!shown) return null;

  const chosen = (path: string) =>
    selected.length ? selected.includes(path) : path === shown.path;

  return (
    <div className="gallery">
      <div className="stage">
        <div className="stage-art">
          {/* A thumbnail fills the stage's 220 px square (.stage-art). */}
          <PreviewArt entry={shown} preview={preview} size={168} imageSize={220} />
        </div>
        <PreviewDetails
          className="stage-info"
          entry={shown}
          mark={view.marks[shown.path] ?? null}
          artSize={0}
          preview={preview}
        />
      </div>
      <ul className="strip" aria-label="항목" style={{ margin: 0, listStyle: 'none' }}>
        {items.map((entry) => (
          <li
            key={entry.path}
            className={chosen(entry.path) ? 'strip-item chosen' : 'strip-item'}
            aria-label={entry.name}
            {...itemProps(entry)}
            onKeyDown={(event) => {
              if (hasCommandKey(event)) return;
              if (event.key === 'Enter') open(entry);
              else if (event.key === 'ArrowRight') moveBy(1, event);
              else if (event.key === 'ArrowLeft') moveBy(-1, event);
            }}
          >
            <FileIcon name={entry.name} kind={entry.kind} size={40} />
            <span className="label">{entry.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
