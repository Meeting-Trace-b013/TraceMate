import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../ui';

/**
 * A disclosure for account and connection details. Its contents use ordinary
 * Tab order. Escape closes it and returns focus to its trigger; moving focus
 * or pressing the pointer outside it also closes it.
 */
export function WorkspaceMenu({
  label,
  className,
  children,
}: {
  label: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const element = details.current;
    if (!open || !element) return;
    const document = element.ownerDocument;
    function closeOutside(event: PointerEvent) {
      if (
        element &&
        event.target instanceof Node &&
        !element.contains(event.target)
      )
        element.open = false;
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  return (
    <details
      ref={details}
      className={className ? `workspace-menu ${className}` : 'workspace-menu'}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && !event.currentTarget.contains(next))
          event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.stopPropagation();
          event.currentTarget.open = false;
          summary.current?.focus();
        }
      }}
    >
      <summary ref={summary} className="workspace-menu-trigger">
        {label}
        <Icon name="chevron-down" />
      </summary>
      <div className="workspace-menu-panel">{children}</div>
    </details>
  );
}
