export async function api(path, payload) {
  const res = await fetch(path, {
    ...(payload
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
      : {}),
    signal: AbortSignal.timeout(35000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const SITES = ['Lobby', 'Campus', 'Station'];

export const fmtTime = v => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const fmtMoney = cents => (cents / 100).toLocaleString(undefined, { style: 'currency', currency: 'USD' });
export const fmtTemp = t => (t === null || t === undefined ? '—' : `${t.toFixed(1)} °C`);

export function fmtAgo(v, now) {
  const s = Math.max(0, Math.round((now - new Date(v).getTime()) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return fmtTime(v);
}

// ok below the warn line, warn within 1.5 °C of the limit, late above the limit.
export function tempTone(t, max) {
  if (t === null || t === undefined) return 'muted';
  if (t > max) return 'late';
  if (t > max - 1.5) return 'warn';
  return 'ok';
}

export function slotTone(slot) {
  if (slot.soldOut) return 'late';
  if (slot.low) return 'warn';
  return 'ok';
}

const PRODUCT_EMOJI = { COLA: '🥤', WATER: '💧', JUICE: '🧃', COFFEE: '☕', CHIPS: '🥔', CANDY: '🍫' };
export const productEmoji = id => PRODUCT_EMOJI[id] ?? '📦';

export const EVENT_LABEL = {
  sale: 'Sale',
  restock: 'Restock',
  low_stock: 'Low stock',
  sold_out: 'Sold out',
  temp_alert: 'Too warm',
  temp_ok: 'Temp OK',
};
