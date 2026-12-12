import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export function Tooltip({
  text,
  children,
}: {
  text: string;
  children: (trigger: { 'aria-describedby': string }) => ReactNode;
}) {
  const id = useId();
  const popup = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const show = !dismissed && (hovered || focused);

  useEffect(() => {
    const element = popup.current;
    if (!show || !element) return;
    element.showPopover();
    const document = element.ownerDocument;

    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(true);
      }
    }

    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('keydown', dismiss);
      element.hidePopover();
    };
  }, [show]);

  return (
    <span
      className="tm-tooltip"
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
        if (!focused) setDismissed(false);
      }}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setFocused(false);
        if (!hovered) setDismissed(false);
      }}
    >
      {children({ 'aria-describedby': id })}
      <span
        ref={popup}
        id={id}
        className="tm-tooltip-content"
        role="tooltip"
        popover="manual"
        dir="auto"
      >
        {text}
      </span>
    </span>
  );
}
