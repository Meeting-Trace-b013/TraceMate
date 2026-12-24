import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';

/** How far the pointer's pull reaches in the closed sidebar, in pixels. */
const reach = 44;
/** How much the nearest icon grows, and the room each grown icon needs. */
const growth = 0.36;
const room = 17;
/** Space kept beyond the open row when it is scrolled into view. */
const margin = 16;

/**
 * The workspace navigation with one white tab that slides to the open page
 * (FE-09). The leading edge arrives first, so the tab stretches on its way.
 *
 * `rows` is drawn twice. The first copy is the real navigation. The second
 * sits inside the tab in dark ink and is hidden from assistive technology,
 * so a label changes colour exactly where the tab covers it. The tab follows
 * the row marked `aria-current="page"`; nothing here decides what is open.
 */
export function NavSlider({
  closed,
  rows,
}: {
  /** Only icons show, so the pointer enlarges them and names them. */
  closed: boolean;
  rows: (copy: boolean) => ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const tab = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const place = useRef<{ top: number; height: number } | null>(null);
  const [named, setNamed] = useState('');

  const items = () => [
    ...(track.current?.querySelectorAll<HTMLElement>(
      '.workspace-nav-rows .workspace-nav-item',
    ) ?? []),
  ];

  const settle = useCallback((slide: boolean) => {
    const box = tab.current;
    const row = track.current?.querySelector<HTMLElement>(
      '[aria-current="page"]',
    );
    if (!box) return;
    box.hidden = !row;
    if (!row) {
      place.current = null;
      return;
    }
    const top = row.offsetTop;
    const height = row.offsetHeight;
    const before = place.current;
    if (before && before.top === top && before.height === height) return;
    box.dataset.move =
      !slide || !before ? 'none' : top < before.top ? 'up' : 'down';
    box.style.setProperty('--tab-start', `${top}px`);
    box.style.setProperty('--tab-end', `${-(top + height)}px`);
    place.current = { top, height };
    // In a short window the open row must not wait below the fold.
    const view = track.current?.parentElement;
    if (!slide || !view) return;
    if (top + height > view.scrollTop + view.clientHeight)
      view.scrollTop = top + height - view.clientHeight + margin;
    else if (top < view.scrollTop) view.scrollTop = top - margin;
  }, []);

  // A page change slides the tab.
  useLayoutEffect(() => settle(true));

  // A change of size, such as the sidebar opening, carries it along.
  useEffect(() => {
    const element = track.current;
    if (!element || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => settle(false));
    observer.observe(element);
    return () => observer.disconnect();
  }, [settle]);

  function rest(): void {
    for (const item of [...items(), tab.current]) {
      item?.style.removeProperty('transform');
    }
    setNamed('');
  }

  useEffect(rest, [closed]);

  /** Names the item beside the sidebar, whose labels are hidden. */
  function name(item: HTMLElement): void {
    const sidebar = item.closest('.workspace-sidebar');
    if (!sidebar || !tip.current) return;
    const box = item.getBoundingClientRect();
    const middle =
      box.top + box.height / 2 - sidebar.getBoundingClientRect().top;
    tip.current.style.setProperty('--tip-middle', `${middle}px`);
    setNamed(item.dataset.name ?? '');
  }

  function pull(event: PointerEvent): void {
    const element = track.current;
    if (!closed || !element || event.pointerType === 'touch') return;
    const reduced = element.ownerDocument.defaultView?.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    const y = event.clientY - element.getBoundingClientRect().top;
    const all = items();
    const pulls = all.map((item) => {
      const middle = item.offsetTop + item.offsetHeight / 2;
      return Math.exp(-(((y - middle) / reach) ** 2));
    });
    const total = pulls.reduce((sum, value) => sum + value * room, 0);
    let used = 0;
    let nearest = 0;
    all.forEach((item, index) => {
      const value = pulls[index] ?? 0;
      if (value > (pulls[nearest] ?? 0)) nearest = index;
      const shift = used + (value * room) / 2 - total / 2;
      used += value * room;
      if (reduced) return;
      const transform = `translateY(${shift.toFixed(1)}px) scale(${(1 + growth * value).toFixed(3)})`;
      item.style.transform = transform;
      if (item.getAttribute('aria-current') === 'page' && tab.current)
        tab.current.style.transform = transform;
    });
    const item = all[nearest];
    if (item && (pulls[nearest] ?? 0) > 0.5) name(item);
    else setNamed('');
  }

  return (
    <>
      <nav
        className="workspace-navigation"
        aria-label="Workspace"
        onPointerMove={pull}
        onPointerLeave={rest}
        onFocus={(event) => {
          if (closed && event.target.matches(':focus-visible'))
            name(event.target);
        }}
        onBlur={() => setNamed('')}
      >
        <div ref={track} className="workspace-nav-track">
          <div className="workspace-nav-rows">{rows(false)}</div>
          <div className="workspace-nav-rail" aria-hidden="true">
            <div ref={tab} className="workspace-nav-tab">
              <div className="workspace-nav-window">
                <div className="workspace-nav-copy">{rows(true)}</div>
              </div>
            </div>
          </div>
        </div>
      </nav>
      <span
        ref={tip}
        className="workspace-nav-tip"
        data-shown={named !== '' || undefined}
        aria-hidden="true"
        dir="auto"
      >
        {named}
      </span>
    </>
  );
}
