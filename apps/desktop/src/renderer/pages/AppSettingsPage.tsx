import { CompanionSettings } from '../companion';
import { PageHeader } from '../ui';

/**
 * Settings of this computer, for every role. A project's own settings are the
 * Leader's and live in the project (`ProjectSettingsPage`).
 */
export function AppSettingsPage() {
  return (
    <>
      <PageHeader
        title="App settings"
        description="Choices for this computer. They change nothing for your team."
      />
      <CompanionSettings />
    </>
  );
}
