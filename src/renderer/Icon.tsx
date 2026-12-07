// Icons are SVG symbols copied from docs/prototypes/finder/index.html.
// The sprite is rendered once, and each icon refers to a symbol by id.
// The place-desktop, place-documents, and place-downloads symbols are not in the
// prototype (AIF-15). They are line icons drawn like the house and trash icons.

export type IconName =
  | 'back'
  | 'forward'
  | 'disclosure'
  | 'view-icons'
  | 'view-list'
  | 'view-columns'
  | 'view-gallery'
  | 'panel'
  | 'house'
  | 'place-desktop'
  | 'place-documents'
  | 'place-downloads'
  | 'folder-line'
  | 'trash'
  | 'sparkle'
  | 'clock'
  | 'compose'
  | 'arrow-up'
  | 'close'
  | 'check'
  | 'open'
  | 'reveal'
  | 'clip'
  | 'warn'
  | 'folder';

export function IconSprite() {
  return (
    <svg className="sprite" aria-hidden="true">
      <symbol id="i-back" viewBox="0 0 20 20">
        <path d="M12.5 4 6.5 10l6 6" />
      </symbol>
      <symbol id="i-forward" viewBox="0 0 20 20">
        <path d="M7.5 4l6 6-6 6" />
      </symbol>
      <symbol id="i-disclosure" viewBox="0 0 20 20">
        <path d="M8 5.5 12.5 10 8 14.5" />
      </symbol>
      <symbol id="i-view-icons" viewBox="0 0 20 20">
        <rect x="3" y="3" width="5.5" height="5.5" rx="1.4" />
        <rect x="11.5" y="3" width="5.5" height="5.5" rx="1.4" />
        <rect x="3" y="11.5" width="5.5" height="5.5" rx="1.4" />
        <rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1.4" />
      </symbol>
      <symbol id="i-view-list" viewBox="0 0 20 20">
        <path d="M7.5 5.5h9M7.5 10h9M7.5 14.5h9" />
        <circle cx="4" cy="5.5" r=".6" />
        <circle cx="4" cy="10" r=".6" />
        <circle cx="4" cy="14.5" r=".6" />
      </symbol>
      <symbol id="i-view-columns" viewBox="0 0 20 20">
        <rect x="2.5" y="3.5" width="15" height="13" rx="2.2" />
        <path d="M7.5 3.5v13M12.5 3.5v13" />
      </symbol>
      <symbol id="i-view-gallery" viewBox="0 0 20 20">
        <rect x="2.5" y="3" width="15" height="9.5" rx="2" />
        <path d="M3 16h3M8.5 16h3M14 16h3" />
      </symbol>
      <symbol id="i-panel" viewBox="0 0 20 20">
        <rect x="2.5" y="3.5" width="15" height="13" rx="2.6" />
        <path d="M12.5 3.5v13" />
      </symbol>
      <symbol id="i-house" viewBox="0 0 20 20">
        <path d="M3.5 9.5 10 4l6.5 5.5M5.5 8v8h9V8M8.5 16v-4.5h3V16" />
      </symbol>
      <symbol id="i-place-desktop" viewBox="0 0 20 20">
        <rect x="2.5" y="3.5" width="15" height="10" rx="1.6" />
        <path d="M10 13.5v3M6.5 16.5h7" />
      </symbol>
      <symbol id="i-place-documents" viewBox="0 0 20 20">
        <path d="M11.5 2.5H6A1.5 1.5 0 0 0 4.5 4v12A1.5 1.5 0 0 0 6 17.5h8a1.5 1.5 0 0 0 1.5-1.5V6.5Z" />
        <path d="M11.5 2.5v4h4" />
      </symbol>
      <symbol id="i-place-downloads" viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="7" />
        <path d="M10 6.5v6.5M7 10.2l3 3 3-3" />
      </symbol>
      <symbol id="i-folder-line" viewBox="0 0 20 20">
        <path d="M2.5 6A1.5 1.5 0 0 1 4 4.5h3.6l1.6 1.8H16a1.5 1.5 0 0 1 1.5 1.5v7.2A1.5 1.5 0 0 1 16 16.5H4A1.5 1.5 0 0 1 2.5 15Z" />
      </symbol>
      <symbol id="i-trash" viewBox="0 0 20 20">
        <path d="M3.5 6h13M8 6V4.2h4V6M5.2 6l.9 10.3h7.8l.9-10.3M8.5 9v4.6M11.5 9v4.6" />
      </symbol>
      <symbol id="i-sparkle" viewBox="0 0 20 20">
        <path
          className="fill"
          d="M10 2c.6 4.6 3.4 7.4 8 8-4.6.6-7.4 3.4-8 8-.6-4.6-3.4-7.4-8-8 4.6-.6 7.4-3.4 8-8Z"
        />
      </symbol>
      <symbol id="i-clock" viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="7" />
        <path d="M10 6v4.2l2.8 1.8" />
      </symbol>
      <symbol id="i-compose" viewBox="0 0 20 20">
        <path d="M9 4.5H5A1.5 1.5 0 0 0 3.5 6v9A1.5 1.5 0 0 0 5 16.5h9a1.5 1.5 0 0 0 1.5-1.5v-4" />
        <path d="m14.2 3.6 2.2 2.2-6.6 6.6-2.9.7.7-2.9Z" />
      </symbol>
      <symbol id="i-arrow-up" viewBox="0 0 20 20">
        <path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9" />
      </symbol>
      <symbol id="i-close" viewBox="0 0 20 20">
        <path d="m6.5 6.5 7 7m0-7-7 7" />
      </symbol>
      <symbol id="i-check" viewBox="0 0 20 20">
        <path d="m5.5 10.5 3 3 6-7" />
      </symbol>
      <symbol id="i-open" viewBox="0 0 20 20">
        <path d="M8 5h7v7M15 5l-9 9" />
      </symbol>
      <symbol id="i-reveal" viewBox="0 0 20 20">
        <path d="M2.5 6A1.5 1.5 0 0 1 4 4.5h3.6l1.6 1.8H16a1.5 1.5 0 0 1 1.5 1.5v7.2A1.5 1.5 0 0 1 16 16.5H4A1.5 1.5 0 0 1 2.5 15Z" />
        <path d="M8 11.5h4.5M10.5 9.5l2 2-2 2" />
      </symbol>
      <symbol id="i-clip" viewBox="0 0 20 20">
        <path d="m14.5 9.5-5.2 5.2a3 3 0 0 1-4.2-4.2l6-6a2 2 0 0 1 2.8 2.8l-5.8 5.8a1 1 0 0 1-1.4-1.4l5-5" />
      </symbol>
      <symbol id="i-warn" viewBox="0 0 20 20">
        <path d="M8.7 3.6a1.5 1.5 0 0 1 2.6 0l6.1 10.8a1.5 1.5 0 0 1-1.3 2.2H3.9a1.5 1.5 0 0 1-1.3-2.2Z" />
        <path d="M10 8v3.4M10 13.9v.1" />
      </symbol>
      <symbol id="i-folder" viewBox="0 0 20 16">
        <path className="folder-tab" d="M1 3a2 2 0 0 1 2-2h4.4l1.9 2H17a2 2 0 0 1 2 2v1H1Z" />
        <rect className="folder-body" x="1" y="4" width="18" height="11" rx="2" />
        <rect className="folder-highlight" x="1" y="4" width="18" height="1.3" rx=".6" />
      </symbol>
    </svg>
  );
}

export function Icon({ name, className = 'icon' }: { name: IconName; className?: string }) {
  return (
    <svg className={className} aria-hidden="true">
      <use href={`#i-${name}`} />
    </svg>
  );
}
