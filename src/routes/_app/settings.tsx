import { createFileRoute } from '@tanstack/react-router';
import { SettingsAccountSection } from '@/components/settings/account-security-section';
import { SettingsAppearanceSection } from '@/components/settings/appearance-section';
import { SettingsBabySection } from '@/components/settings/baby-profile-section';
import { SettingsBackupDataSection } from '@/components/settings/backup-data-section';
import { CaregiversSection } from '@/components/settings/caregivers-section';
import { SettingsNotificationsSection } from '@/components/settings/notifications-section';
import { SettingsOfflineSection } from '@/components/settings/offline-section';
import { SettingsPwaInstallSection } from '@/components/settings/pwa-install-section';

export const Route = createFileRoute('/_app/settings')({
  component: SettingsPage,
});

function SettingsPage() {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold md:tracking-tight">偏好与账号</h1>
      <SettingsBabySection />
      <CaregiversSection />
      <SettingsNotificationsSection />
      <SettingsBackupDataSection />
      <SettingsAppearanceSection />
      <SettingsPwaInstallSection />
      <SettingsOfflineSection />
      <SettingsAccountSection />
    </div>
  );
}
