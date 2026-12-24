import type { ReactNode } from 'react';
import { Spinner } from './Icon';
import { WaveLine } from './WaveLine';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'recording';

export function StatusIndicator({
  tone = 'neutral',
  announce = false,
  children,
}: {
  tone?: Tone;
  announce?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className="tm-status-indicator"
      data-tone={tone}
      role={announce ? 'status' : undefined}
    >
      <span className="tm-status-dot" aria-hidden="true" />
      <bdi dir="auto">{children}</bdi>
    </span>
  );
}

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: Tone;
  children: ReactNode;
}) {
  return (
    <bdi dir="auto" className="tm-badge" data-tone={tone}>
      {children}
    </bdi>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  id?: string;
}) {
  return (
    <header className="tm-page-header">
      <div className="tm-page-heading">
        {/* A focus target when the workspace opens a page. */}
        <h1 id={id} tabIndex={-1}>
          <bdi dir="auto">{title}</bdi>
        </h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="tm-page-actions">{actions}</div>}
      <WaveLine className="tm-page-line" />
    </header>
  );
}

type StateProps = {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
};

export function EmptyState({ title, description, action }: StateProps) {
  return (
    <div className="tm-feedback">
      <p className="tm-feedback-title">{title}</p>
      {description && <p>{description}</p>}
      {action && <div className="tm-feedback-action">{action}</div>}
    </div>
  );
}

export function ErrorState({ title, description, action }: StateProps) {
  return (
    <div className="tm-feedback" data-tone="danger">
      <div className="tm-feedback-content" role="alert">
        <p className="tm-feedback-title">{title}</p>
        {description && <p>{description}</p>}
      </div>
      {action && <div className="tm-feedback-action">{action}</div>}
    </div>
  );
}

export function LoadingState({
  title,
  description,
}: Omit<StateProps, 'action'>) {
  return (
    <div className="tm-feedback tm-feedback-loading" role="status">
      <Spinner />
      <div className="tm-feedback-content">
        <p className="tm-feedback-title">{title}</p>
        {description && <p>{description}</p>}
      </div>
    </div>
  );
}
