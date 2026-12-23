import { CupSoda, Moon, Play, RefreshCw, Square, Sun } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EventFeed } from '@/components/vending/EventFeed';
import { KpiStrip } from '@/components/vending/KpiStrip';
import { MachineDetail } from '@/components/vending/MachineDetail';
import { MachineGrid } from '@/components/vending/MachineGrid';
import { Toasts } from '@/components/vending/Toasts';
import { cn } from '@/lib/utils';
import { api, fmtAgo } from '@/lib/vending';

const POLL_MS = 5000;

function readTheme() {
  try { return localStorage.getItem('vending-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}

// Network failures and timeouts may or may not have reached the server, so the
// same request id is kept for the retry. A server answer (4xx/5xx) is final.
const isUncertain = error => error.name === 'TimeoutError' || error.name === 'TypeError' || error.name === 'AbortError';

export default function App() {
  const [fleet, setFleet] = useState(null);
  const [events, setEvents] = useState([]);
  const [telemetry, setTelemetry] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [online, setOnline] = useState(null);
  const [lastOk, setLastOk] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [toasts, setToasts] = useState([]);
  const [theme, setTheme] = useState(readTheme);
  const [busyKeys, setBusyKeys] = useState(() => new Set());
  const [simBusy, setSimBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const pending = useRef(new Map()); // "sell:L01-1" -> payload with its idempotency key
  const polling = useRef(false);
  const lastSimError = useRef(null);
  const selectedRef = useRef(null);
  selectedRef.current = selectedId;

  const notify = useCallback((text, error = false) => {
    const id = crypto.randomUUID();
    setToasts(list => [...list.slice(-2), { id, text, error }]);
    setTimeout(() => setToasts(list => list.filter(t => t.id !== id)), error ? 8000 : 3000);
  }, []);
  const dismiss = useCallback(id => setToasts(list => list.filter(t => t.id !== id)), []);

  const refresh = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    try {
      const [f, ev] = await Promise.all([api('/api/fleet'), api('/api/events')]);
      setFleet(f);
      setEvents(ev);
      setOnline(true);
      setLastOk(Date.now());
      const selected = selectedRef.current ?? f.machines.find(m => m.hot)?.id ?? f.machines[0]?.id ?? null;
      if (selected) {
        setSelectedId(id => id ?? selected);
        setTelemetry(await api(`/api/machines/${selected}/telemetry?hours=1`));
      }
      const simError = f.simulator?.lastError;
      if (simError && simError !== lastSimError.current) notify(`Simulator stopped: ${simError}`, true);
      lastSimError.current = simError ?? null;
    } catch {
      setOnline(false);
    } finally {
      polling.current = false;
    }
  }, [notify]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem('vending-theme', theme); } catch { /* storage unavailable */ }
  }, [theme]);

  async function settle() {
    // Wait for any in-flight poll so the post-action refresh is not skipped.
    for (let i = 0; polling.current && i < 40; i++) await new Promise(r => setTimeout(r, 50));
    await refresh();
  }

  function select(id) {
    setSelectedId(id);
    selectedRef.current = id;
    api(`/api/machines/${id}/telemetry?hours=1`).then(setTelemetry).catch(() => {});
  }

  async function run(key, path, makePayload, describe) {
    if (busyKeys.has(key)) return;
    setBusyKeys(s => new Set(s).add(key));
    if (!pending.current.has(key)) pending.current.set(key, makePayload());
    try {
      const result = await api(path, pending.current.get(key));
      pending.current.delete(key);
      notify(describe(result));
      for (const warning of result.warnings ?? []) notify(warning, true);
      await settle();
    } catch (error) {
      if (!isUncertain(error)) pending.current.delete(key);
      notify(error.message, true);
    } finally {
      setBusyKeys(s => { const n = new Set(s); n.delete(key); return n; });
    }
  }

  const sell = slot => run(
    `sell:${slot.id}`, '/api/sales',
    () => ({ saleId: crypto.randomUUID(), slotId: slot.id }),
    r => `${r.replayed ? 'Already recorded: ' : 'Sold '}${slot.name} from ${slot.id}.`,
  );

  const restock = slot => run(
    `restock:${slot.id}`, '/api/restocks',
    () => ({ restockId: crypto.randomUUID(), slotId: slot.id, qty: slot.capacity - slot.qty }),
    r => `${r.replayed ? 'Already recorded: ' : 'Refilled '}${slot.id} to ${r.restock.qtyAfter}.`,
  );

  async function toggleSimulator() {
    if (simBusy) return;
    const running = fleet?.simulator?.running;
    setSimBusy(true);
    try {
      await api(`/api/simulator/${running ? 'stop' : 'start'}`, {});
      notify(running ? 'Simulator stopped.' : 'Simulator started. Every 5 seconds it sends telemetry and a few sales.');
      await settle();
    } catch (error) {
      notify(error.message, true);
    } finally {
      setSimBusy(false);
    }
  }

  async function manualRefresh() {
    setRefreshing(true);
    await settle();
    setRefreshing(false);
  }

  const machines = fleet?.machines ?? [];
  const selected = machines.find(m => m.id === selectedId) ?? null;
  const simRunning = Boolean(fleet?.simulator?.running);
  const isDemo = fleet?.mode === 'demo';
  const tempMax = fleet?.tempMax ?? 8;

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:h-dvh lg:overflow-hidden">
      <header className="sticky top-0 z-20 bg-chrome text-chrome-foreground">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
              <CupSoda className="size-4" />
            </span>
            <div className="leading-tight">
              <h1 className="text-sm font-semibold">Vending Monitor</h1>
              <p className="flex items-center gap-1.5 text-[11px] text-chrome-muted">
                <span className={cn('size-1.5 rounded-full', online === null ? 'bg-chrome-muted' : online ? 'bg-ok' : 'animate-pulse bg-late')} aria-hidden />
                {online === null ? 'Connecting…' : online ? `Live · updated ${fmtAgo(lastOk, now)}` : `Offline · last data ${lastOk ? fmtAgo(lastOk, now) : 'never'}`}
              </p>
            </div>
          </div>

          {fleet && (
            <span
              className={cn('rounded-full border px-2 py-0.5 text-[11px] font-semibold', isDemo ? 'border-warn/40 text-warn' : 'border-ok/40 text-ok')}
              title={isDemo ? 'In-memory demo data. Resets when the server stops.' : 'Connected to GridDB Cloud'}
            >
              {isDemo ? 'Demo · memory only' : 'GridDB Cloud'}
            </span>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleSimulator}
              disabled={!fleet || simBusy}
              aria-pressed={simRunning}
              className={cn(
                'inline-flex h-8 items-center gap-2 rounded-md border px-3 text-xs font-semibold transition-colors disabled:opacity-50',
                simRunning ? 'border-primary/50 bg-primary/15 text-primary hover:bg-primary/25' : 'border-chrome-border hover:bg-white/5',
              )}
            >
              {simRunning ? <><span className="size-2 animate-pulse rounded-full bg-primary" /> Stop simulator <Square className="size-3" /></> : <><Play className="size-3.5" /> Start simulator</>}
            </button>
            <button
              type="button"
              onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
              className="grid size-8 place-items-center rounded-md border border-chrome-border text-chrome-muted transition-colors hover:bg-white/5 hover:text-chrome-foreground"
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            >
              {theme === 'dark' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </button>
            <button
              type="button"
              onClick={manualRefresh}
              className="grid size-8 place-items-center rounded-md border border-chrome-border text-chrome-muted transition-colors hover:bg-white/5 hover:text-chrome-foreground"
              aria-label="Refresh now"
              title="Refresh now"
            >
              <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
            </button>
          </div>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4 lg:px-6">
        <KpiStrip fleet={fleet} />
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-12">
          <div className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] gap-3 lg:col-span-7 lg:grid-rows-[minmax(0,1.4fr)_minmax(0,0.6fr)]">
            <MachineGrid machines={machines} tempMax={tempMax} selectedId={selectedId} onSelect={select} />
            <EventFeed events={events} now={now} onSelect={select} />
          </div>
          <div className="flex min-h-0 flex-col lg:col-span-5">
            <MachineDetail
              machine={selected}
              tempMax={tempMax}
              telemetry={telemetry}
              now={now}
              onSell={sell}
              onRestock={restock}
              busyKeys={busyKeys}
            />
          </div>
        </div>
      </main>

      <Toasts toasts={toasts} dismiss={dismiss} />
    </div>
  );
}
