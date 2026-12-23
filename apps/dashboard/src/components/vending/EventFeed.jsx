import { cn } from '@/lib/utils';
import { EVENT_LABEL, fmtAgo, fmtMoney } from '@/lib/vending';

const tone = {
  sale: 'bg-ok-soft text-ok',
  restock: 'bg-info-soft text-info',
  low_stock: 'bg-warn-soft text-warn',
  sold_out: 'bg-late-soft text-late',
  temp_alert: 'bg-late text-destructive-foreground',
  temp_ok: 'bg-ok-soft text-ok',
};

// Sale details are stored as "<product> <price in cents>"; show the price as money.
function detail(event) {
  if (event.type !== 'sale') return event.detail;
  const match = event.detail.match(/^(.*) (\d+)$/);
  return match ? `${match[1]} · ${fmtMoney(Number(match[2]))}` : event.detail;
}

export function EventFeed({ events, now, onSelect }) {
  return (
    <section aria-label="Recent events" className="flex min-h-0 flex-col rounded-lg border bg-card">
      <h2 className="border-b px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recent events</h2>
      <ul className="scroll-thin min-h-0 flex-1 divide-y overflow-auto">
        {events.map(e => (
          <li key={e.id}>
            <button type="button" onClick={() => onSelect(e.machineId)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted/50">
              <span className={cn('w-20 shrink-0 rounded px-1.5 py-0.5 text-center text-[11px] font-semibold', tone[e.type] ?? 'bg-muted')}>{EVENT_LABEL[e.type] ?? e.type}</span>
              <span className="font-mono font-semibold">{e.slotId || e.machineId}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{detail(e)}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{fmtAgo(e.timestamp, now)}</span>
            </button>
          </li>
        ))}
        {!events.length && <li className="p-6 text-center text-xs text-muted-foreground">No events yet.</li>}
      </ul>
    </section>
  );
}
