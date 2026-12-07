import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PanelService, type PanelLibrary, type PanelLike } from './panelService';
import { JOG_STEP, type PanelAction } from '../../shared/blackmagic';

class FakePanel extends EventEmitter implements PanelLike {
  closed = false;
  leds: unknown[] = [];
  constructor(readonly MODEL: string, readonly PRODUCT_NAME: string) { super(); }
  async setButtonStates(values: unknown[]) { this.leds.push(values); }
  async close() { this.closed = true; }
}

function fixture() {
  let found: Array<{ path: string; model: string }> = [];
  const panels = new Map<string, FakePanel>();
  const busy = new Set<string>();
  const lib: PanelLibrary = {
    list: async () => found,
    open: async (path) => {
      if (busy.has(path)) throw new Error('device busy');
      const info = found.find((f) => f.path === path)!;
      const panel = new FakePanel(info.model, info.model === 'atem-micro-panel' ? 'ATEM Micro Panel' : 'Speed Editor');
      panels.set(path, panel);
      return panel;
    },
  };
  const actions: PanelAction[] = [];
  const service = new PanelService({ onState: () => {}, onAction: (a) => actions.push(a), load: async () => lib, pollMs: 60_000 });
  return { service, panels, actions, busy, plug: (list: typeof found) => { found = list; } };
}

test('panels open when enabled and their buttons become actions', async () => {
  const { service, panels, actions, plug } = fixture();
  plug([{ path: 'hid-1', model: 'davinci-resolve-speed-editor' }]);
  assert.deepEqual(service.getState().devices, [], 'nothing opens while disabled');
  const state = await service.setEnabled(true);
  assert.equal(state.devices.length, 1);
  assert.equal(state.devices[0].name, 'Speed Editor');
  assert.equal(state.devices[0].model, 'speed-editor');
  assert.ok(!JSON.stringify(state).includes('hid-1'), 'HID path stays in main');

  const panel = panels.get('hid-1')!;
  panel.emit('down', { id: 'cam2', type: 'button' });
  panel.emit('down', { id: 'out', type: 'button' });
  panel.emit('down', { id: 'snap', type: 'button' });
  panel.emit('jog', { id: 0, type: 'jog' }, JOG_STEP * 5);
  panel.emit('jog', { id: 0, type: 'jog' }, -JOG_STEP);
  assert.deepEqual(actions, [
    { type: 'scene', index: 1 },
    { type: 'slide', direction: 'next' },
    { type: 'slide', direction: 'next' },
    { type: 'slide', direction: 'next' },
    { type: 'slide', direction: 'prev' },
  ]);

  await service.setEnabled(false);
  assert.equal(panel.closed, true);
  assert.deepEqual(service.getState().devices, []);
});

test('unplugged panels close, busy ones are retried only after a replug', async () => {
  const { service, panels, busy, plug } = fixture();
  plug([{ path: 'a', model: 'davinci-resolve-speed-editor' }, { path: 'b', model: 'atem-micro-panel' }]);
  busy.add('b');
  await service.setEnabled(true);
  assert.equal(service.getState().devices.length, 1);
  assert.match(service.getState().error ?? '', /busy/);
  busy.delete('b');
  await service.scan();
  assert.equal(service.getState().devices.length, 1, 'failed path not retried while still plugged');
  plug([{ path: 'a', model: 'davinci-resolve-speed-editor' }]);
  await service.scan();
  plug([{ path: 'b', model: 'atem-micro-panel' }]);
  await service.scan();
  assert.equal(panels.get('a')!.closed, true);
  assert.deepEqual(service.getState().devices.map((d) => d.model), ['micro-panel']);
  await service.dispose();
});

test('Micro Panel shows ATEM tally and repaints only on change', async () => {
  const { service, panels, plug } = fixture();
  plug([{ path: 'mp', model: 'atem-micro-panel' }]);
  await service.setEnabled(true);
  const tally = {
    status: 'connected' as const,
    inputs: [{ id: 1, shortName: 'CAM1', longName: 'CAM1', kind: 'camera' as const }, { id: 2, shortName: 'CAM2', longName: 'CAM2', kind: 'camera' as const }],
    mixEffects: [{ index: 0, program: 1, preview: 2, inTransition: false, fadeToBlack: false }],
  };
  service.setTally(tally);
  service.setTally(tally);
  await new Promise((r) => setImmediate(r));
  const panel = panels.get('mp')!;
  assert.equal(panel.leds.length, 1);
  const lit = (panel.leds[0] as Array<{ keyId: string; red: boolean; green: boolean }>).filter((l) => l.red || l.green);
  assert.deepEqual(lit, [{ type: 'rgb', keyId: 'program1', red: true, green: false, blue: false }, { type: 'rgb', keyId: 'preview2', red: false, green: true, blue: false }]);
  await service.dispose();
});

test('a missing HID module disables panels with a reason', async () => {
  const service = new PanelService({ onState: () => {}, onAction: () => {}, load: async () => { throw new Error('node-hid failed to load'); } });
  const state = await service.setEnabled(true);
  assert.equal(state.available, false);
  assert.match(state.error ?? '', /node-hid/);
});
