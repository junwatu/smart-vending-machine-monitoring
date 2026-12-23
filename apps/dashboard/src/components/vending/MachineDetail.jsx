import { PackagePlus, ShoppingCart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { fmtAgo, fmtMoney, fmtTemp, productEmoji, slotTone, tempTone } from '@/lib/vending';

const toneText = { ok: 'text-ok', warn: 'text-warn', late: 'text-late', muted: 'text-muted-foreground' };
const toneBar = { ok: 'bg-ok', warn: 'bg-warn', late: 'bg-late' };

// Temperature over the last hour, with the safe limit as a dashed line.
function TempChart({ points, tempMax }) {
  if (points.length < 2) return <p className="py-6 text-center text-xs text-muted-foreground">Not enough readings yet. Start the simulator to stream telemetry.</p>;
  const W = 320, H = 90, pad = 4;
  const temps = points.map(p => p.temperature);
  const lo = Math.min(0, ...temps), hi = Math.max(tempMax + 2, ...temps);
  const t0 = new Date(points[0].timestamp).getTime();
  const t1 = new Date(points.at(-1).timestamp).getTime() || t0 + 1;
  const x = t => pad + ((new Date(t).getTime() - t0) / Math.max(1, t1 - t0)) * (W - 2 * pad);
  const y = v => H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.timestamp).toFixed(1)},${y(p.temperature).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full" role="img" aria-label="Temperature over the last hour">
      <line x1={pad} x2={W - pad} y1={y(tempMax)} y2={y(tempMax)} className="stroke-late" strokeDasharray="4 3" strokeWidth="1" />
      <text x={W - pad} y={y(tempMax) - 3} textAnchor="end" className="fill-late text-[9px]">{tempMax} °C limit</text>
      <path d={line} fill="none" className="stroke-primary" strokeWidth="1.75" strokeLinejoin="round" />
    </svg>
  );
}

export function MachineDetail({ machine, tempMax, telemetry, now, onSell, onRestock, busyKeys }) {
  if (!machine) {
    return <section className="grid place-items-center rounded-lg border bg-card p-6 text-sm text-muted-foreground">Select a machine.</section>;
  }
  const tone = tempTone(machine.temperature, tempMax);
  const summary = telemetry?.machineId === machine.id ? telemetry.summary : null;
  return (
    <section aria-label={`Machine ${machine.id}`} className="scroll-thin flex min-h-0 flex-col gap-3 overflow-auto rounded-lg border bg-card p-3">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="font-mono text-base font-semibold">{machine.id} <span className="font-sans text-sm font-normal text-muted-foreground">· {machine.location}</span></h2>
          <p className="text-xs text-muted-foreground">
            {machine.lastSeen ? `Last reading ${fmtAgo(machine.lastSeen, now)}` : 'No readings yet'}
            {machine.doorOpen && <span className="ml-2 font-semibold text-warn">Door open</span>}
          </p>
        </div>
        <div className="text-right">
          <p className={cn('font-mono text-xl font-semibold tabular-nums', toneText[tone])}>{fmtTemp(machine.temperature)}</p>
          {summary && <p className="text-[11px] text-muted-foreground">1h min {summary.min.toFixed(1)} · avg {summary.avg.toFixed(1)} · max {summary.max.toFixed(1)}</p>}
        </div>
      </header>

      <TempChart points={telemetry?.machineId === machine.id ? telemetry.points : []} tempMax={tempMax} />

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{machine.salesToday} {machine.salesToday === 1 ? "sale" : "sales"} today · {fmtMoney(machine.revenueTodayCents)}</span>
        <span>{machine.stockUnits}/{machine.capacityUnits} units</span>
      </div>

      <ul className="divide-y rounded-md border">
        {machine.slots.map(slot => {
          const st = slotTone(slot);
          const missing = slot.capacity - slot.qty;
          return (
            <li key={slot.id} className="flex items-center gap-3 px-3 py-2">
              <span className="text-lg" aria-hidden>{productEmoji(slot.productId)}</span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-sm font-medium" title={slot.id}>{slot.name}</span>
                  <span className={cn('whitespace-nowrap font-mono text-xs font-semibold tabular-nums', toneText[st])}>{slot.soldOut ? 'Sold out' : `${slot.qty}/${slot.capacity}`}</span>
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                  <div className={cn('h-full rounded-full', toneBar[st])} style={{ width: `${(slot.qty / slot.capacity) * 100}%` }} />
                </div>
              </div>
              <span className="w-12 text-right font-mono text-xs tabular-nums text-muted-foreground">{fmtMoney(slot.priceCents)}</span>
              <Button size="sm" variant="outline" disabled={slot.soldOut || busyKeys.has(`sell:${slot.id}`)} onClick={() => onSell(slot)} title="Record a test sale" aria-label={`Sell one ${slot.name} from ${slot.id}`}>
                <ShoppingCart />
              </Button>
              <Button size="sm" variant="secondary" disabled={!missing || busyKeys.has(`restock:${slot.id}`)} onClick={() => onRestock(slot)} title={missing ? `Refill +${missing}` : 'Full'} aria-label={`Refill ${slot.id}`}>
                <PackagePlus /> {missing ? `+${missing}` : ''}
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
