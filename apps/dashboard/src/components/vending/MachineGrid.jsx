import { DoorOpen, Thermometer } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SITES, fmtTemp, tempTone } from '@/lib/vending';

const toneText = { ok: 'text-ok', warn: 'text-warn', late: 'text-late', muted: 'text-muted-foreground' };
const toneBar = { ok: 'bg-ok', warn: 'bg-warn', late: 'bg-late' };

function MachineTile({ machine, tempMax, selected, onSelect }) {
  const tone = tempTone(machine.temperature, tempMax);
  const fill = machine.capacityUnits ? machine.stockUnits / machine.capacityUnits : 0;
  const stockTone = machine.soldOutSlots ? 'late' : machine.lowSlots ? 'warn' : 'ok';
  return (
    <button
      type="button"
      onClick={() => onSelect(machine.id)}
      aria-pressed={selected}
      className={cn(
        'animate-tile-in flex flex-col gap-2 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary/50',
        selected && 'border-primary ring-2 ring-primary/30',
        machine.hot && 'border-late/60 bg-late-soft',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-sm font-semibold">{machine.id}</span>
        <span className={cn('flex items-center gap-1 whitespace-nowrap font-mono text-xs font-semibold tabular-nums', toneText[tone])}>
          {machine.doorOpen && <DoorOpen className="size-3.5 text-warn" aria-label="Door open" />}
          <Thermometer className="size-3.5" aria-hidden />
          {fmtTemp(machine.temperature)}
        </span>
      </div>
      <div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" title={`${machine.stockUnits} of ${machine.capacityUnits} units`}>
          <div className={cn('h-full rounded-full', toneBar[stockTone])} style={{ width: `${Math.round(fill * 100)}%` }} />
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-muted-foreground">
          <span>{machine.stockUnits}/{machine.capacityUnits} units</span>
          <span>{machine.salesToday} sold</span>
        </div>
      </div>
      <div className="flex min-h-5 flex-wrap gap-1 text-[11px] font-semibold">
        {machine.hot && <span className="rounded bg-late px-1.5 py-0.5 text-destructive-foreground">Too warm</span>}
        {machine.soldOutSlots > 0 && <span className="rounded bg-late-soft px-1.5 py-0.5 text-late">{machine.soldOutSlots} sold out</span>}
        {machine.lowSlots > 0 && <span className="rounded bg-warn-soft px-1.5 py-0.5 text-warn">{machine.lowSlots} low</span>}
        {!machine.hot && !machine.soldOutSlots && !machine.lowSlots && <span className="rounded bg-ok-soft px-1.5 py-0.5 text-ok">All good</span>}
      </div>
    </button>
  );
}

export function MachineGrid({ machines, tempMax, selectedId, onSelect }) {
  return (
    <section aria-label="Machines" className="scroll-thin flex min-h-0 flex-col gap-3 overflow-auto rounded-lg border bg-card p-3">
      {SITES.map(site => {
        const list = machines.filter(m => m.site === site);
        if (!list.length) return null;
        return (
          <div key={site}>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{site}</h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {list.map(m => <MachineTile key={m.id} machine={m} tempMax={tempMax} selected={m.id === selectedId} onSelect={onSelect} />)}
            </div>
          </div>
        );
      })}
      {!machines.length && <p className="p-6 text-center text-sm text-muted-foreground">Waiting for fleet data…</p>}
    </section>
  );
}
