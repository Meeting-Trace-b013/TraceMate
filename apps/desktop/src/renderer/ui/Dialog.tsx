import {
  useId,
  useEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { IconButton } from './Button';

export function Dialog({
  open,
  title,
  description,
  children,
  onDismiss,
  dismissDisabled = false,
  initialFocus,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  onDismiss: () => void;
  dismissDisabled?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const trigger = element.ownerDocument.activeElement;
    element.showModal();
    (initialFocus?.current ?? closeButton.current)?.focus();

    return () => {
      if (element.open) element.close();
      if (
        trigger?.isConnected &&
        'focus' in trigger &&
        typeof trigger.focus === 'function'
      )
        trigger.focus();
    };
  }, [initialFocus, open]);

  return (
    <dialog
      ref={dialog}
      className="tm-dialog"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (!dismissDisabled) onDismiss();
      }}
      onClose={(event) => {
        if (open && !event.currentTarget.open) onDismiss();
      }}
    >
      <header className="tm-dialog-header">
        <h2 id={titleId}>
          <bdi dir="auto">{title}</bdi>
        </h2>
        <IconButton
          ref={closeButton}
          label="Close dialog"
          icon="close"
          variant="ghost"
          aria-disabled={dismissDisabled}
          onClick={onDismiss}
        />
      </header>
      {description && (
        <p id={descriptionId} className="tm-dialog-description">
          {description}
        </p>
      )}
      <div className="tm-dialog-content">{children}</div>
    </dialog>
  );
}
