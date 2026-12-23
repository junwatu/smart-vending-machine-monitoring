import { cn } from '@/lib/utils';
import { fmtMoney } from '@/lib/vending';

const toneText = { ok: 'text-ok', warn: 'text-warn', late: 'text-late', muted: '' };

function Stat({ label, value, tone = 'muted' }) {
  return (
    <div className="flex items-baseline gap-2 px-4 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn('font-mono text-sm font-semibold tabular-nums', toneText[tone])}>{value}</span>
    </div>
  );
}

// One compact summary row: everything here comes from /api/fleet stats.
export function KpiStrip({ fleet }) {
  const s = fleet?.stats;
  const dash = '—';
  return (
    <section aria-label="Fleet summary" className="flex flex-wrap divide-x rounded-lg border bg-card">
      <Stat label="Reporting" value={s ? `${s.reporting}/${s.machines}` : dash} tone={s && s.reporting < s.machines ? 'warn' : 'muted'} />
      <Stat label="Too warm" value={s ? s.hotMachines : dash} tone={s?.hotMachines ? 'late' : 'muted'} />
      <Stat label="Low slots" value={s ? s.lowSlots : dash} tone={s?.lowSlots ? 'warn' : 'muted'} />
      <Stat label="Sold out" value={s ? s.soldOutSlots : dash} tone={s?.soldOutSlots ? 'late' : 'muted'} />
      <Stat label="Sales today" value={s ? s.salesToday + (s.salesTodayTruncated ? '+' : '') : dash} />
      <Stat label="Revenue today" value={s ? fmtMoney(s.revenueTodayCents) : dash} tone={s?.revenueTodayCents ? 'ok' : 'muted'} />
    </section>
  );
}
