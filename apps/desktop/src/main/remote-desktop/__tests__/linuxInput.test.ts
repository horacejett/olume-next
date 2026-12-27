import { expect, it } from 'vitest';

it('converts scaled Electron display bounds to X11 pixel bounds for RandR', async () => {
  const { x11PhysicalBounds, resolveX11PhysicalBounds } = await import('../linuxInput');
  const displays = [
    { id: 1, scaleFactor: 2, bounds: { x: 0, y: 0, width: 960, height: 540 } },
    { id: 2, scaleFactor: 2, bounds: { x: 960, y: 0, width: 1920, height: 1080 } },
  ];
  expect(x11PhysicalBounds(displays, '2')).toEqual({ x: 1920, y: 0, width: 3840, height: 2160 });
  expect(() =>
    x11PhysicalBounds([displays[0], { ...displays[1], scaleFactor: 1 }], '2'),
  ).toThrow('DESKTOP_INPUT_UNSUPPORTED');

  const mixedAbutted = [
    { id: 1, scaleFactor: 1, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } },
    { id: 2, scaleFactor: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  ];
  const randrMixed = [
    { name: 'HDMI-1', primary: false, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { name: 'eDP-1', primary: true, bounds: { x: 1920, y: 0, width: 3840, height: 2160 } },
  ];
  await expect(
    resolveX11PhysicalBounds(mixedAbutted, '2', {
      primaryDisplayId: 2,
      readOutputs: async () => randrMixed,
    }),
  ).resolves.toEqual({ x: 1920, y: 0, width: 3840, height: 2160 });
  await expect(
    resolveX11PhysicalBounds(mixedAbutted, '1', {
      primaryDisplayId: 2,
      readOutputs: async () => randrMixed,
    }),
  ).resolves.toEqual({ x: 0, y: 0, width: 1920, height: 1080 });

  const sameResMixed = [
    { id: 10, scaleFactor: 1, bounds: { x: 0, y: 0, width: 3840, height: 2160 } },
    { id: 20, scaleFactor: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
  ];
  const randrSameRes = [
    { name: 'DP-1', primary: false, bounds: { x: 0, y: 0, width: 3840, height: 2160 } },
    { name: 'DP-2', primary: false, bounds: { x: 3840, y: 0, width: 3840, height: 2160 } },
  ];
  await expect(
    resolveX11PhysicalBounds(sameResMixed, '20', { readOutputs: async () => randrSameRes }),
  ).rejects.toThrow('DESKTOP_INPUT_UNSUPPORTED');
  await expect(
    resolveX11PhysicalBounds(
      [
        { ...sameResMixed[0], label: 'DP-1' },
        { ...sameResMixed[1], label: 'DP-2' },
      ],
      '20',
      { readOutputs: async () => randrSameRes },
    ),
  ).resolves.toEqual({ x: 3840, y: 0, width: 3840, height: 2160 });
  await expect(
    resolveX11PhysicalBounds(sameResMixed, '20', {
      primaryDisplayId: 20,
      readOutputs: async () => [randrSameRes[0], { ...randrSameRes[1], primary: true }],
    }),
  ).resolves.toEqual({ x: 3840, y: 0, width: 3840, height: 2160 });

  const threeMonitorReversedDip = [
    { id: 101, scaleFactor: 2, label: 'Built-in Retina', bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 102, scaleFactor: 1, label: 'Studio Left', bounds: { x: 3840, y: 0, width: 1920, height: 1080 } },
    { id: 103, scaleFactor: 1, label: 'Studio Right', bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
  ];
  const randrThreeMonitor = [
    { name: 'eDP-1', primary: true, bounds: { x: 0, y: 0, width: 3840, height: 2160 } },
    { name: 'DP-2', primary: false, bounds: { x: 3840, y: 0, width: 1920, height: 1080 } },
    { name: 'DP-3', primary: false, bounds: { x: 5760, y: 0, width: 1920, height: 1080 } },
  ];
  await expect(
    resolveX11PhysicalBounds(threeMonitorReversedDip, '101', {
      primaryDisplayId: 101,
      readOutputs: async () => randrThreeMonitor,
    }),
  ).resolves.toEqual({ x: 0, y: 0, width: 3840, height: 2160 });
  await expect(
    resolveX11PhysicalBounds(threeMonitorReversedDip, '102', {
      primaryDisplayId: 101,
      readOutputs: async () => randrThreeMonitor,
    }),
  ).rejects.toThrow('DESKTOP_INPUT_UNSUPPORTED');
  await expect(
    resolveX11PhysicalBounds(threeMonitorReversedDip, '103', {
      primaryDisplayId: 101,
      readOutputs: async () => randrThreeMonitor,
    }),
  ).rejects.toThrow('DESKTOP_INPUT_UNSUPPORTED');
  const threeMonitorLabeled = [
    { ...threeMonitorReversedDip[0], label: 'eDP-1' },
    { ...threeMonitorReversedDip[1], label: 'DP-2' },
    { ...threeMonitorReversedDip[2], label: 'DP-3' },
  ];
  await expect(
    resolveX11PhysicalBounds(threeMonitorLabeled, '102', {
      primaryDisplayId: 101,
      readOutputs: async () => randrThreeMonitor,
    }),
  ).resolves.toEqual({ x: 3840, y: 0, width: 1920, height: 1080 });
  await expect(
    resolveX11PhysicalBounds(threeMonitorLabeled, '103', {
      primaryDisplayId: 101,
      readOutputs: async () => randrThreeMonitor,
    }),
  ).resolves.toEqual({ x: 5760, y: 0, width: 1920, height: 1080 });

  const fractionalMixed = [
    { id: 30, scaleFactor: 1.25, bounds: { x: 0, y: 0, width: 1093, height: 614 } },
    { id: 31, scaleFactor: 2, bounds: { x: 1093, y: 0, width: 1920, height: 1080 } },
  ];
  const randrFractional = [
    { name: 'HDMI-1', primary: false, bounds: { x: 0, y: 1392, width: 1366, height: 768 } },
    { name: 'DP-1', primary: true, bounds: { x: 1366, y: 0, width: 3840, height: 2160 } },
  ];
  await expect(
    resolveX11PhysicalBounds(fractionalMixed, '30', {
      primaryDisplayId: 31,
      readOutputs: async () => randrFractional,
    }),
  ).resolves.toEqual({ x: 0, y: 1392, width: 1366, height: 768 });

  await expect(
    resolveX11PhysicalBounds(mixedAbutted, '2', {
      readOutputs: async () => {
        throw new Error('xrandr unavailable');
      },
    }),
  ).rejects.toThrow('DESKTOP_INPUT_UNSUPPORTED');
  await expect(
    resolveX11PhysicalBounds(mixedAbutted, '2', { readOutputs: async () => [randrMixed[0]] }),
  ).rejects.toThrow('DESKTOP_INPUT_UNSUPPORTED');
});
