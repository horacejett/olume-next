import { WindowBehaviorSection } from '../../../src/renderer/components/settings/WindowBehaviorSection';
import { mountPage, subscription } from '../../ui-page/harness';

mountPage({
  host: ({ data }) => ({
    windowBehavior: {
      getLoginItem: async () => ({ available: true, enabled: false, requiresApproval: false }),
      getMenubarState: async () => ({ enabled: false, available: true }),
      getWindowsCloseBehavior: async () => 'tray',
      getLinuxCloseBehavior: async () => 'minimize',
    },
    deviceLink: {
      getState: async () => ({ keepAwake: false, hasBattery: data.battery === true }),
      onKeepAwakeChanged: subscription('power'),
      setKeepAwake: async (value: boolean, source?: string) => {
        const key = source === 'battery' ? 'keepAwakeOnBattery' : 'keepAwake';
        document.body.dataset.lastSupply = source ?? 'default';
        return { [key]: value };
      },
    },
  }),
  render: () => (
    <section className="mx-auto max-w-xl px-5 py-6">
      <WindowBehaviorSection />
    </section>
  ),
});
