import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';

export function Label({ className, ...props }: ComponentPropsWithRef<'label'>) {
  return (
    <label
      {...props}
      className={className ? `tm-label ${className}` : 'tm-label'}
    />
  );
}

type FieldControlProps = {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  required?: boolean;
};

export function FormField({
  id,
  label,
  description,
  error,
  required,
  children,
}: {
  id?: string;
  label: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const fallbackId = useId();
  const controlId = id ?? fallbackId;
  const descriptionId = description ? `${controlId}-description` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [descriptionId, errorId].filter(Boolean).join(' ');

  return (
    <div className="tm-field">
      <Label htmlFor={controlId}>{label}</Label>
      {children({
        id: controlId,
        required,
        'aria-describedby': describedBy || undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {description && (
        <p id={descriptionId} className="tm-field-description">
          {description}
        </p>
      )}
      {error && (
        <p id={errorId} className="tm-field-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function Input({
  className,
  dir = 'auto',
  ...props
}: ComponentPropsWithRef<'input'>) {
  return (
    <input
      {...props}
      dir={dir}
      className={className ? `tm-input ${className}` : 'tm-input'}
    />
  );
}

export function Select({
  className,
  ...props
}: ComponentPropsWithRef<'select'>) {
  return (
    <select
      {...props}
      className={className ? `tm-select ${className}` : 'tm-select'}
    />
  );
}

type CheckboxProps = Omit<
  ComponentPropsWithRef<'input'>,
  'type' | 'children'
> & {
  children: ReactNode;
};

export function Checkbox({ children, className, ...props }: CheckboxProps) {
  return (
    <label className={className ? `tm-checkbox ${className}` : 'tm-checkbox'}>
      <input {...props} type="checkbox" />
      <bdi dir="auto">{children}</bdi>
    </label>
  );
}
