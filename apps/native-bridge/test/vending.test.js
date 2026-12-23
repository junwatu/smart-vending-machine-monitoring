import assert from 'node:assert/strict';
import test from 'node:test';
import { DemoStore } from '../src/demo-store.js';
import { salePayload, restockPayload, telemetryPayload } from '../src/vending-service.js';
import { createVendingServer, isAllowedOrigin } from '../src/server.js';

const NOW = () => new Date('2026-01-01T12:00:00Z');
const S1 = '5b5207cb-92ab-491e-b410-132535258ba1';
const S2 = '6b5207cb-92ab-491e-b410-132535258ba2';
const R1 = '7b5207cb-92ab-491e-b410-132535258ba1';
const R2 = '8b5207cb-92ab-491e-b410-132535258ba2';
const slotOf = (fleet, id) => fleet.machines.flatMap(m => m.slots).find(s => s.id === id);

test('payload validation', () => {
  assert.deepEqual(salePayload({ saleId: S1.toUpperCase(), slotId: 'L01-1' }), { saleId: S1, slotId: 'L01-1' });
  assert.throws(() => salePayload({ saleId: 'nope', slotId: 'L01-1' }), /UUID/);
  assert.throws(() => salePayload({ saleId: S1, slotId: 'L09-1' }), /slot/);
  assert.throws(() => salePayload({ saleId: S1, slotId: 'L01-7' }), /slot/);
  assert.deepEqual(restockPayload({ restockId: R1, slotId: 'C02-3', qty: 4 }), { restockId: R1, slotId: 'C02-3', qty: 4 });
  assert.throws(() => restockPayload({ restockId: R1, slotId: 'C02-3', qty: 0 }), /qty/);
  assert.deepEqual(telemetryPayload({ machineId: 'S04', temperature: 5.5 }), { machineId: 'S04', temperature: 5.5, doorOpen: false });
  assert.throws(() => telemetryPayload({ machineId: 'S04', temperature: '5' }), /temperature/);
  assert.throws(() => telemetryPayload({ machineId: 'S04', temperature: 5, timestamp: '2026-01-01T12:00:00' }), /time zone/);
});

test('seed layout: 12 machines, 72 slots, a few low and sold-out slots, one warm machine', async () => {
  const fleet = await new DemoStore({ now: NOW }).request('snapshot');
  assert.equal(fleet.machines.length, 12);
  assert.equal(fleet.machines.flatMap(m => m.slots).length, 72);
  assert.ok(fleet.stats.soldOutSlots > 0);
  assert.ok(fleet.stats.lowSlots > 0);
  assert.equal(fleet.stats.hotMachines, 1);
  assert.equal(fleet.machines.find(m => m.hot).id, 'C02');
  assert.equal(fleet.stats.reporting, 12);
  assert.deepEqual(Object.keys(fleet.stats).sort(), ['hotMachines', 'lowSlots', 'machines', 'reporting', 'revenueTodayCents', 'salesToday', 'salesTodayTruncated', 'soldOutSlots']);
});

test('a sale is idempotent, decrements once, and sold-out slots conflict', async () => {
  const store = new DemoStore({ now: NOW });
  const first = await store.request('sell', { saleId: S1, slotId: 'L01-2' });
  assert.equal(first.replayed, false);
  assert.equal(first.sale.priceCents, 100);
  assert.equal(first.slot.qty, 9);
  const retry = await store.request('sell', { saleId: S1, slotId: 'L01-2' });
  assert.equal(retry.replayed, true);
  assert.equal(slotOf(await store.request('snapshot'), 'L01-2').qty, 9, 'a retry must not decrement twice');
  await assert.rejects(store.request('sell', { saleId: S1, slotId: 'L01-3' }), /different slot/);
  const empty = slotOf(await store.request('snapshot'), 'L02-1');
  assert.equal(empty.soldOut, true);
  await assert.rejects(store.request('sell', { saleId: S2, slotId: 'L02-1' }), /sold out/);
  const fleet = await store.request('snapshot');
  assert.equal(fleet.stats.salesToday, 1);
  assert.equal(fleet.stats.revenueTodayCents, 100);
});

test('selling down to par and to zero records low_stock and sold_out events', async () => {
  const store = new DemoStore({ now: NOW });
  for (let i = 0; i < 10; i++) await store.request('sell', { saleId: crypto.randomUUID(), slotId: 'L01-1' });
  const types = (await store.request('events')).filter(e => e.slotId === 'L01-1').map(e => e.type);
  assert.ok(types.includes('low_stock'));
  assert.equal(types[0], 'sold_out');
  assert.equal(types.filter(t => t === 'sale').length, 10);
});

test('restock is idempotent and respects capacity', async () => {
  const store = new DemoStore({ now: NOW });
  const done = await store.request('restock', { restockId: R1, slotId: 'L02-1', qty: 10 });
  assert.equal(done.restock.qtyAfter, 10);
  assert.equal((await store.request('restock', { restockId: R1, slotId: 'L02-1', qty: 10 })).replayed, true);
  assert.equal(slotOf(await store.request('snapshot'), 'L02-1').qty, 10);
  await assert.rejects(store.request('restock', { restockId: R1, slotId: 'L02-1', qty: 5 }), /different restock/);
  await assert.rejects(store.request('restock', { restockId: R2, slotId: 'L02-1', qty: 1 }), /already full/);
  await store.request('sell', { saleId: S1, slotId: 'L02-1' });
  await assert.rejects(store.request('restock', { restockId: R2, slotId: 'L02-1', qty: 2 }), /add at most 1/);
});

test('telemetry raises and clears temperature alerts, and a resent reading overwrites', async () => {
  const store = new DemoStore({ now: NOW });
  const at = (m) => new Date(NOW().getTime() + m * 60_000).toISOString();
  assert.equal((await store.request('telemetry', { machineId: 'L01', temperature: 9.1, timestamp: at(1) })).transition, 'temp_alert');
  assert.equal((await store.request('telemetry', { machineId: 'L01', temperature: 9.5, timestamp: at(2) })).transition, null);
  assert.equal((await store.request('telemetry', { machineId: 'L01', temperature: 5.0, timestamp: at(3) })).transition, 'temp_ok');
  await store.request('telemetry', { machineId: 'L01', temperature: 5.0, timestamp: at(3) });
  const history = await store.request('telemetry_history', { machineId: 'L01', hours: 1 });
  assert.equal(history.points.length, 4, 'seed reading + three distinct timestamps');
  assert.deepEqual(history.summary, { min: 4, max: 9.5, avg: 6.9 });
  const alerts = (await store.request('events')).filter(e => e.machineId === 'L01').map(e => e.type);
  assert.deepEqual(alerts, ['temp_ok', 'temp_alert']);
  await assert.rejects(store.request('telemetry', { machineId: 'L01', temperature: 4, timestamp: '2025-01-01T00:00:00Z' }), /last 7 days/);
});

test('the simulator sells, reports telemetry for every machine, and records fleet history', async () => {
  const store = new DemoStore({ now: NOW });
  const before = (await store.request('snapshot')).stats;
  const result = await store.request('simulate');
  assert.ok(result.sales >= 1 && result.sales <= 3);
  const after = (await store.request('snapshot')).stats;
  assert.equal(after.salesToday, before.salesToday + result.sales);
  const history = await store.request('history', { hours: 24 });
  assert.equal(history.points.length, 2);
  assert.deepEqual(Object.keys(history.points[0]).sort(), ['hotMachines', 'lowSlots', 'stockUnits', 'timestamp']);
});

test('loopback origin aliases are allowed, external origins are not', () => {
  const configured = 'http://127.0.0.1:3004';
  assert.equal(isAllowedOrigin(undefined, configured), true);
  assert.equal(isAllowedOrigin('http://localhost:5173', configured), true);
  assert.equal(isAllowedOrigin('https://evil.example.com', configured), false);
  assert.equal(isAllowedOrigin('http://192.168.1.10:3004', configured), false);
});

test('HTTP status codes', async t => {
  const { server, service } = createVendingServer(new DemoStore({ now: NOW }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await service.close(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, payload, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) });

  assert.equal((await fetch(`${base}/api/fleet`)).status, 200);
  assert.equal((await post('/api/sales', { saleId: S1, slotId: 'L01-1' })).status, 201);
  assert.equal((await post('/api/sales', { saleId: S1, slotId: 'L01-1' })).status, 200);
  assert.equal((await post('/api/sales', { saleId: S1, slotId: 'L01-2' })).status, 409);
  assert.equal((await post('/api/sales', { saleId: S2, slotId: 'L02-1' })).status, 409);
  assert.equal((await post('/api/sales', { saleId: 'x', slotId: 'L01-1' })).status, 400);
  assert.equal((await post('/api/restocks', { restockId: R1, slotId: 'L01-1', qty: 1 })).status, 201);
  assert.equal((await post('/api/restocks', { restockId: R1, slotId: 'L01-1', qty: 1 })).status, 200);
  assert.equal((await post('/api/restocks', { restockId: R2, slotId: 'L01-1', qty: 5 })).status, 409);
  assert.equal((await post('/api/restocks', { restockId: R2, slotId: 'L01-3', qty: 9 })).status, 400);
  assert.equal((await post('/api/telemetry', { machineId: 'S01', temperature: 4.2 })).status, 201);
  assert.equal((await fetch(`${base}/api/machines/S01/telemetry?hours=1`)).status, 200);
  assert.equal((await fetch(`${base}/api/machines/X99/telemetry?hours=1`)).status, 400);
  assert.equal((await post('/api/sales', {}, { Origin: 'https://evil.example.com' })).status, 403);
  assert.equal((await fetch(`${base}/api/sales`, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(`${base}/api/history?hours=0`)).status, 400);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});

test('events are sorted by timestamp, newest first, whatever order they were added in', async () => {
  const store = new DemoStore({ now: NOW });
  await store.request('telemetry', { machineId: 'S02', temperature: 9.3, timestamp: new Date(NOW().getTime() + 60_000).toISOString() });
  await store.request('sell', { saleId: S1, slotId: 'L01-2' });
  const events = await store.request('events');
  assert.equal(events[0].type, 'temp_alert');
  const times = events.map(e => Date.parse(e.timestamp));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
});
