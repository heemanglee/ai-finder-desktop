import { Fragment, useEffect, useLayoutEffect, useRef } from 'react';
import { aiFinder } from './api';
import { Icon } from './Icon';
import { itemShortcut, menuPosition, shownGroups } from './menu/menu-model';
import { useMenuStore } from './store/menu-store';

/**
 * The right-click menu (`#menu` in the prototype). Every item has a 16px icon
 * slot so the labels line up, and groups are split by a line. A click outside
 * the menu, another right-click, or Esc closes it.
 */
export function ContextMenu() {
  const menu = useMenuStore((state) => state.menu);
  const closeMenu = useMenuStore((state) => state.closeMenu);
  const ref = useRef<HTMLDivElement>(null);

  // Placed after drawing, when its size is known, so it stays inside the window.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!menu || !node) return;
    const { left, top } = menuPosition(
      menu,
      { width: node.offsetWidth, height: node.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    node.style.left = `${String(left)}px`;
    node.style.top = `${String(top)}px`;
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    // The path at the time of the click decides, not `event.target.closest`: a click
    // can redraw what it landed on and take it out of the document (prototype note).
    const outside = (event: Event) =>
      !event.composedPath().some((node) => node instanceof Element && node.id === 'menu');
    const onPointer = (event: Event) => {
      if (outside(event)) closeMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    document.addEventListener('click', onPointer);
    // Capture runs before the right-click that opens the next menu.
    document.addEventListener('contextmenu', onPointer, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onPointer);
      document.removeEventListener('contextmenu', onPointer, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu, closeMenu]);

  if (!menu) return null;
  const { platform } = aiFinder();

  return (
    <div id="menu" role="menu" ref={ref} style={{ left: menu.x, top: menu.y }}>
      {shownGroups(menu.groups).map((group, index) => (
        <Fragment key={index}>
          {index > 0 && <hr />}
          {group.map((item) => {
            const shortcut = itemShortcut(item, platform);
            return (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={!item.action}
                title={item.hint}
                onClick={() => {
                  closeMenu();
                  item.action?.();
                }}
              >
                <span className="menu-icon">{item.icon && <Icon name={item.icon} />}</span>
                <span>{item.label}</span>
                {shortcut && <span className="menu-shortcut">{shortcut}</span>}
              </button>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}
