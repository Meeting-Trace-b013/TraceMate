import { useContext } from 'react';
import { createPortal } from 'react-dom';
import { IconButton, type IconName } from '../ui';
import { PageStripContext } from './page-strip';

export interface StripAction {
  icon: IconName;
  label: string;
  onSelect: () => void;
  primary?: boolean;
  loading?: boolean;
  disabled?: boolean;
}

/**
 * Puts a page's main actions in the sidebar's strip as icons (FE-09). They
 * repeat buttons of the page header, which stay the way to reach them when
 * the sidebar is closed or the window is narrow.
 */
export function PageStrip({ actions }: { actions: StripAction[] }) {
  const strip = useContext(PageStripContext);
  if (!strip) return null;
  return createPortal(
    actions.map(({ label, onSelect, primary, ...action }) => (
      <IconButton
        key={label}
        {...action}
        label={label}
        title={label}
        variant={primary ? 'primary' : 'secondary'}
        onClick={onSelect}
      />
    )),
    strip,
  );
}
