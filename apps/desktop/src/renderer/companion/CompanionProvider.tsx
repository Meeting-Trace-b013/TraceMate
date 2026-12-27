import { Component, useState, type ReactNode } from 'react';
import { Companion } from './Companion';
import { CompanionContext, createCompanionHub } from './link';
import {
  companionPreferences,
  useCompanionPreferences,
  type CompanionPreferenceStore,
} from './preferences';

/**
 * Puts BLIP beside the workspace and gives the views inside a way to tell it
 * what happens. Turned off, nothing of BLIP is on the page or running.
 */
export function CompanionProvider({
  children,
  preferences = companionPreferences,
}: {
  children: ReactNode;
  preferences?: CompanionPreferenceStore;
}) {
  const [hub] = useState(createCompanionHub);
  const { enabled } = useCompanionPreferences(preferences);
  return (
    <CompanionContext value={hub}>
      {children}
      {enabled && (
        <CompanionBoundary>
          <Companion hub={hub} preferences={preferences} />
        </CompanionBoundary>
      )}
    </CompanionContext>
  );
}

/** A fault in BLIP removes BLIP. It never takes the workspace with it. */
class CompanionBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
