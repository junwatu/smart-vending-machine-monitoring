const MACHINE_RE = /^(L0[1-4]|C0[1-4]|S0[1-4])$/;
const SLOT_RE = /^(L0[1-4]|C0[1-4]|S0[1-4])-[1-6]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(message) { throw Object.assign(new Error(message), { name: 'ValueError' }); }

export function salePayload(body) {
  if (typeof body.saleId !== 'string' || !UUID_RE.test(body.saleId)) invalid('Provide a UUID saleId so retries are idempotent');
  if (typeof body.slotId !== 'string' || !SLOT_RE.test(body.slotId)) invalid('Invalid slot');
  return { saleId: body.saleId.toLowerCase(), slotId: body.slotId };
}

export function restockPayload(body) {
  if (typeof body.restockId !== 'string' || !UUID_RE.test(body.restockId)) invalid('Provide a UUID restockId so retries are idempotent');
  if (typeof body.slotId !== 'string' || !SLOT_RE.test(body.slotId)) invalid('Invalid slot');
  if (!Number.isInteger(body.qty) || body.qty < 1 || body.qty > 100) invalid('qty must be an integer from 1 to 100');
  return { restockId: body.restockId.toLowerCase(), slotId: body.slotId, qty: body.qty };
}

export function telemetryPayload(body) {
  if (typeof body.machineId !== 'string' || !MACHINE_RE.test(body.machineId)) invalid('Invalid machine');
  if (typeof body.temperature !== 'number' || !Number.isFinite(body.temperature) || body.temperature < -30 || body.temperature > 60) invalid('temperature must be a number from -30 to 60');
  const doorOpen = body.doorOpen ?? false;
  if (typeof doorOpen !== 'boolean') invalid('doorOpen must be true or false');
  // Devices send their own timestamp: it is the row key, so a resent reading overwrites itself.
  if (body.timestamp !== undefined && (typeof body.timestamp !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(body.timestamp) || Number.isNaN(Date.parse(body.timestamp)))) {
    invalid('timestamp must be an ISO 8601 date-time with a time zone');
  }
  return { machineId: body.machineId, temperature: body.temperature, doorOpen, ...(body.timestamp ? { timestamp: body.timestamp } : {}) };
}

function hoursParam(hours) {
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) invalid('hours must be an integer from 1 to 168');
  return hours;
}

export class VendingService {
  #timer;
  #busy = false;
  #lastError = null;
  #lastWarnings = [];
  constructor(store) { this.store = store; }
  get simulator() { return { running: Boolean(this.#timer), busy: this.#busy, lastError: this.#lastError, warnings: this.#lastWarnings }; }
  async snapshot() { return { ...await this.store.request('snapshot'), simulator: this.simulator }; }
  async sell(body) { return this.store.request('sell', salePayload(body)); }
  async restock(body) { return this.store.request('restock', restockPayload(body)); }
  async telemetry(body) { return this.store.request('telemetry', telemetryPayload(body)); }
  async events() { return this.store.request('events'); }
  async history(hours) { return this.store.request('history', { hours: hoursParam(hours) }); }
  async telemetryHistory(machineId, hours) {
    if (!MACHINE_RE.test(machineId)) invalid('Invalid machine');
    return this.store.request('telemetry_history', { machineId, hours: hoursParam(hours) });
  }
  startSimulator() {
    if (this.#timer) return this.simulator;
    this.#lastError = null;
    this.#timer = setInterval(async () => {
      if (this.#busy) return;
      this.#busy = true;
      try {
        const result = await this.store.request('simulate');
        this.#lastWarnings = result.warnings || [];
      } catch (error) {
        this.#lastError = error.message;
        this.stopSimulator();
      } finally { this.#busy = false; }
    }, 5000);
    return this.simulator;
  }
  stopSimulator() { clearInterval(this.#timer); this.#timer = null; return this.simulator; }
  async close() { this.stopSimulator(); await this.store.close(); }
}
