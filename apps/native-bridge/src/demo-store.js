import { randomUUID } from 'node:crypto';

function fail(name, message) { throw Object.assign(new Error(message), { name }); }

// Mirrors the constants in python/vending.py. Slot N of every machine holds product N.
export const PRODUCTS = [
  { id: 'COLA', name: 'Cola', priceCents: 150, chilled: true },
  { id: 'WATER', name: 'Water', priceCents: 100, chilled: true },
  { id: 'JUICE', name: 'Orange juice', priceCents: 200, chilled: true },
  { id: 'COFFEE', name: 'Iced coffee', priceCents: 250, chilled: true },
  { id: 'CHIPS', name: 'Chips', priceCents: 120, chilled: false },
  { id: 'CANDY', name: 'Candy bar', priceCents: 110, chilled: false },
];
const SITES = { L: 'Lobby', C: 'Campus', S: 'Station' };
export const MACHINE_IDS = ['L', 'C', 'S'].flatMap(s => [1, 2, 3, 4].map(n => `${s}0${n}`));
export const SLOT_CAPACITY = 10;
export const PAR_LEVEL = 3;
export const TEMP_TARGET = 4.0;
export const TEMP_MAX = 8.0;

export function seedQty(machineIndex, slotNumber) {
  const marker = (machineIndex * 6 + slotNumber) % 7;
  return marker === 0 ? 0 : marker === 3 ? 2 : SLOT_CAPACITY;
}

const round1 = v => Math.round(v * 10) / 10;

// Same order as the native query: ORDER BY timestamp DESC LIMIT 100.
function newestFirst(events) {
  return [...events].reverse().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 100);
}

// Explicit preview mode. Nothing in this class connects to GridDB or persists.
// Response shapes and retry rules match python/vending.py, so the dashboard and
// API behave the same in demo and native mode.
export class DemoStore {
  #machines = [];
  #slots = new Map();
  #sales = new Map();
  #restocks = new Map();
  #events = [];
  #fleet = [];
  #telemetry = new Map(); // machineId -> Map(timestampIso -> reading), time-ordered on read
  #sim = new Map();

  constructor({ now = () => new Date(), random = Math.random } = {}) {
    this.now = now;
    this.random = random;
    MACHINE_IDS.forEach((id, index) => {
      this.#machines.push({ id, site: SITES[id[0]], location: `${SITES[id[0]]} #${id[2]}`, enabled: true });
      PRODUCTS.forEach((product, i) => {
        const slotId = `${id}-${i + 1}`;
        this.#slots.set(slotId, { id: slotId, machineId: id, productId: product.id, qty: seedQty(index, i + 1), capacity: SLOT_CAPACITY, parLevel: PAR_LEVEL, enabled: true });
      });
      this.#telemetry.set(id, new Map());
    });
    // One warm machine so the alert state is visible on first load.
    const start = this.now();
    for (const id of MACHINE_IDS) {
      const temperature = id === 'C02' ? 9.4 : TEMP_TARGET;
      this.#putReading(id, { timestamp: start.toISOString(), temperature, doorOpen: false });
      this.#sim.set(id, { temp: temperature, fault: id === 'C02' });
    }
    this.#events.push({ id: `C02_${start.getTime()}_temp_alert`, timestamp: start.toISOString(), type: 'temp_alert', machineId: 'C02', slotId: '', detail: '9.4 °C' });
    this.#recordFleet();
  }

  async request(operation, payload = {}) {
    switch (operation) {
      case 'health': return { status: 'ok', mode: 'demo', database: 'not-connected' };
      case 'snapshot': return this.snapshot();
      case 'events': return structuredClone(newestFirst(this.#events));
      case 'history': return this.#window(this.#fleet, payload.hours);
      case 'telemetry_history': return this.telemetryHistory(payload);
      case 'sell': return this.sell(payload);
      case 'restock': return this.restock(payload);
      case 'telemetry': return this.telemetry(payload);
      case 'simulate': return this.simulate();
      default: fail('ValueError', 'Unsupported demo operation');
    }
  }

  #window(series, hours) {
    const cutoff = this.now().getTime() - hours * 3_600_000;
    const points = series.filter(p => new Date(p.timestamp).getTime() > cutoff).slice(-1000);
    return { points: structuredClone(points), limit: 1000, possiblyTruncated: points.length === 1000 };
  }

  #readings(machineId) {
    return [...this.#telemetry.get(machineId).values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }

  #latest(machineId) { return this.#readings(machineId).at(-1) ?? null; }

  #putReading(machineId, reading) {
    const series = this.#telemetry.get(machineId);
    series.set(reading.timestamp, reading);
    if (series.size > 5000) series.delete(series.keys().next().value);
  }

  #event(id, timestamp, type, machineId, slotId, detail) {
    this.#events.push({ id, timestamp, type, machineId, slotId, detail });
    if (this.#events.length > 5000) this.#events.shift();
  }

  // ---- reads -----------------------------------------------------------

  snapshot() {
    const now = this.now();
    const day = now.toISOString().slice(0, 10);
    const products = Object.fromEntries(PRODUCTS.map(p => [p.id, p]));
    const salesToday = [...this.#sales.values()].filter(s => s.soldAt.startsWith(day));
    const stale = now.getTime() - 10 * 60_000;
    const machines = this.#machines.map(machine => {
      const reading = this.#latest(machine.id);
      const slots = [...this.#slots.values()].filter(s => s.machineId === machine.id).map(s => ({
        id: s.id, productId: s.productId, name: products[s.productId].name, priceCents: products[s.productId].priceCents,
        qty: s.qty, capacity: s.capacity, parLevel: s.parLevel, enabled: s.enabled,
        low: s.qty > 0 && s.qty <= s.parLevel, soldOut: s.qty === 0,
      }));
      const sales = salesToday.filter(s => s.machineId === machine.id);
      return {
        ...machine,
        temperature: reading?.temperature ?? null,
        doorOpen: reading?.doorOpen ?? false,
        lastSeen: reading?.timestamp ?? null,
        hot: Boolean(reading && reading.temperature > TEMP_MAX),
        stockUnits: slots.reduce((a, s) => a + s.qty, 0),
        capacityUnits: slots.reduce((a, s) => a + s.capacity, 0),
        lowSlots: slots.filter(s => s.low).length,
        soldOutSlots: slots.filter(s => s.soldOut).length,
        salesToday: sales.length,
        revenueTodayCents: sales.reduce((a, s) => a + s.priceCents, 0),
        slots,
      };
    });
    return structuredClone({
      mode: 'demo',
      generatedAt: now.toISOString(),
      tempMax: TEMP_MAX,
      machines,
      stats: {
        machines: machines.length,
        reporting: machines.filter(m => m.lastSeen && new Date(m.lastSeen).getTime() >= stale).length,
        hotMachines: machines.filter(m => m.hot).length,
        lowSlots: machines.reduce((a, m) => a + m.lowSlots, 0),
        soldOutSlots: machines.reduce((a, m) => a + m.soldOutSlots, 0),
        salesToday: salesToday.length,
        salesTodayTruncated: false,
        revenueTodayCents: machines.reduce((a, m) => a + m.revenueTodayCents, 0),
      },
    });
  }

  telemetryHistory({ machineId, hours }) {
    const cutoff = this.now().getTime() - hours * 3_600_000;
    const points = this.#readings(machineId).filter(r => new Date(r.timestamp).getTime() > cutoff).slice(-1000);
    const temps = points.map(p => p.temperature);
    const summary = temps.length
      ? { min: Math.min(...temps), max: Math.max(...temps), avg: Math.round(temps.reduce((a, b) => a + b, 0) / temps.length * 100) / 100 }
      : null;
    return structuredClone({ machineId, points, summary, tempMax: TEMP_MAX, limit: 1000, possiblyTruncated: points.length === 1000 });
  }

  // ---- writes ----------------------------------------------------------

  sell({ saleId, slotId, simulated = false }) {
    const existing = this.#sales.get(saleId);
    if (existing) {
      if (existing.slotId !== slotId) fail('ConflictError', 'Sale ID was already used for a different slot');
      return { sale: structuredClone(existing), slot: null, replayed: true, warnings: [] };
    }
    const slot = this.#slots.get(slotId);
    if (!slot || !slot.enabled) fail('LookupError', 'Slot is missing or disabled');
    if (!this.#machines.some(m => m.id === slot.machineId && m.enabled)) fail('LookupError', 'Machine is missing or disabled');
    if (slot.qty <= 0) fail('ConflictError', 'Slot is sold out');
    const product = PRODUCTS.find(p => p.id === slot.productId);
    const soldAt = this.now().toISOString();
    const sale = { id: saleId, machineId: slot.machineId, slotId, productId: slot.productId, priceCents: product.priceCents, soldAt, simulated };
    this.#sales.set(saleId, sale);
    slot.qty -= 1;
    this.#event(`${saleId}_sale`, soldAt, 'sale', slot.machineId, slotId, `${product.name} ${product.priceCents}`);
    if (slot.qty === 0) this.#event(`${saleId}_sold_out`, soldAt, 'sold_out', slot.machineId, slotId, product.name);
    else if (slot.qty === slot.parLevel) this.#event(`${saleId}_low`, soldAt, 'low_stock', slot.machineId, slotId, `${product.name} ${slot.qty} left`);
    if (!simulated) this.#recordFleet();
    return { sale: structuredClone(sale), slot: { id: slotId, qty: slot.qty }, replayed: false, warnings: [] };
  }

  restock({ restockId, slotId, qty, simulated = false }) {
    const existing = this.#restocks.get(restockId);
    if (existing) {
      if (existing.slotId !== slotId || existing.qtyAdded !== qty) fail('ConflictError', 'Restock ID was already used for a different restock');
      return { restock: structuredClone(existing), replayed: true, warnings: [] };
    }
    const slot = this.#slots.get(slotId);
    if (!slot || !slot.enabled) fail('LookupError', 'Slot is missing or disabled');
    if (slot.qty >= slot.capacity) fail('ConflictError', `Slot is already full (${slot.capacity})`);
    if (slot.qty + qty > slot.capacity) fail('ValueError', `Slot holds at most ${slot.capacity}; it has ${slot.qty}, so add at most ${slot.capacity - slot.qty}`);
    const timestamp = this.now().toISOString();
    slot.qty += qty;
    const restock = { id: restockId, timestamp, machineId: slot.machineId, slotId, qtyAdded: qty, qtyAfter: slot.qty };
    this.#restocks.set(restockId, restock);
    this.#event(`${restockId}_restock`, timestamp, 'restock', slot.machineId, slotId, `+${qty} → ${slot.qty}`);
    if (!simulated) this.#recordFleet();
    return { restock: structuredClone(restock), replayed: false, warnings: [] };
  }

  telemetry({ machineId, temperature, doorOpen = false, timestamp }) {
    const now = this.now();
    const at = timestamp ? new Date(timestamp) : now;
    if (at.getTime() > now.getTime() + 5 * 60_000 || at.getTime() < now.getTime() - 7 * 86_400_000) fail('ValueError', 'timestamp must be within the last 7 days');
    const iso = at.toISOString();
    const previous = this.#latest(machineId);
    this.#putReading(machineId, { timestamp: iso, temperature, doorOpen });
    let transition = null;
    if (!previous || iso >= previous.timestamp) {
      const wasHot = Boolean(previous && previous.temperature > TEMP_MAX);
      const hot = temperature > TEMP_MAX;
      if (hot && !wasHot) transition = 'temp_alert';
      else if (wasHot && !hot) transition = 'temp_ok';
      if (transition) {
        const id = `${machineId}_${at.getTime()}_${transition}`;
        if (!this.#events.some(e => e.id === id)) this.#event(id, iso, transition, machineId, '', `${temperature.toFixed(1)} °C`);
      }
    }
    return { machineId, reading: { timestamp: iso, temperature, doorOpen }, hot: temperature > TEMP_MAX, transition, warnings: [] };
  }

  #recordFleet(hot) {
    const slots = [...this.#slots.values()];
    hot ??= MACHINE_IDS.filter(id => (this.#latest(id)?.temperature ?? 0) > TEMP_MAX).length;
    this.#fleet.push({
      timestamp: this.now().toISOString(),
      stockUnits: slots.reduce((a, s) => a + s.qty, 0),
      lowSlots: slots.filter(s => s.enabled && s.qty <= s.parLevel).length,
      hotMachines: hot,
    });
    if (this.#fleet.length > 5000) this.#fleet.shift();
  }

  // ---- simulator -------------------------------------------------------

  #nextTemperature(machineId) {
    const state = this.#sim.get(machineId);
    if (state.fault) {
      state.temp += 0.5 + this.random() * 0.5;
      if (state.temp > 11 && this.random() < 0.3) state.fault = false; // a technician fixed the cooler
    } else {
      state.temp += (TEMP_TARGET - state.temp) * 0.3 + (this.random() - 0.5) * 0.6;
      if (this.random() < 0.02) state.fault = true;
    }
    return round1(state.temp);
  }

  simulate() {
    const timestamp = this.now().toISOString();
    let hot = 0;
    for (const id of MACHINE_IDS) {
      if (this.telemetry({ machineId: id, temperature: this.#nextTemperature(id), doorOpen: this.random() < 0.05, timestamp }).hot) hot++;
    }
    const inStock = [...this.#slots.values()].filter(s => s.enabled && s.qty > 0);
    let sales = 0;
    for (let n = 1 + Math.floor(this.random() * 3); n > 0 && inStock.length; n--) {
      const [slot] = inStock.splice(Math.floor(this.random() * inStock.length), 1);
      this.sell({ saleId: randomUUID(), slotId: slot.id, simulated: true });
      sales++;
    }
    const empty = [...this.#slots.values()].filter(s => s.enabled && s.qty === 0);
    let restocked = null;
    if (empty.length && this.random() < 0.15) {
      const slot = empty[Math.floor(this.random() * empty.length)];
      this.restock({ restockId: randomUUID(), slotId: slot.id, qty: slot.capacity, simulated: true });
      restocked = slot.id;
    }
    this.#recordFleet(hot);
    return { sales, restocked, hotMachines: hot, warnings: [] };
  }

  async close() {}
}
