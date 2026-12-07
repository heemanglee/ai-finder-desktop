import type { EntryKind } from '../shared/files';
import { documentKind } from './format';

/**
 * The prototype's file icon: a blue folder, or a page with a folded corner and a
 * colored band for the document kind. From 40px up the band shows the kind, such as MD.
 */
export function FileIcon({ name, kind, size }: { name: string; kind: EntryKind; size: number }) {
  if (kind === 'folder') {
    return (
      <span className="file-icon" style={{ width: size, height: size }} aria-hidden="true">
        <svg viewBox="0 0 20 16">
          <use href="#i-folder" />
        </svg>
      </span>
    );
  }
  const { badge, tone } = documentKind(name);
  return (
    <span className="file-icon" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 16 20">
        <path
          className="doc-page"
          d="M3 1.3h7.2l3.8 3.8v12.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2.3a1 1 0 0 1 1-1Z"
        />
        <path className="doc-fold" d="M10.2 1.3v3.8H14" />
        <rect
          x="2"
          y="12.4"
          width="12"
          height="4.4"
          rx="0.6"
          style={{ fill: `var(--color-doc-${tone})` }}
        />
        {size >= 40 && (
          <text className="doc-label" x="8" y="15.8">
            {badge}
          </text>
        )}
      </svg>
    </span>
  );
}
