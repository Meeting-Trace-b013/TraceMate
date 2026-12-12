import type { ComponentPropsWithRef } from 'react';
import { Icon, Spinner, type IconName } from './Icon';

type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  loading?: boolean;
  icon?: IconName;
};

export function Button({
  type = 'button',
  variant = 'secondary',
  loading = false,
  icon,
  className,
  onClick,
  children,
  ...props
}: ButtonProps) {
  const unavailable =
    loading ||
    props['aria-disabled'] === true ||
    props['aria-disabled'] === 'true';

  return (
    <button
      {...props}
      type={type}
      className={className ? `tm-button ${className}` : 'tm-button'}
      data-variant={variant}
      aria-busy={loading || props['aria-busy']}
      aria-disabled={unavailable || undefined}
      onClick={(event) => {
        if (unavailable) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    >
      {loading ? <Spinner /> : icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

type IconButtonProps = Omit<
  ButtonProps,
  'children' | 'aria-label' | 'aria-labelledby' | 'icon'
> & {
  icon: IconName;
  label: string;
};

export function IconButton({ label, className, ...props }: IconButtonProps) {
  return (
    <Button
      {...props}
      aria-label={label}
      className={className ? `tm-icon-button ${className}` : 'tm-icon-button'}
    />
  );
}
