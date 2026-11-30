import type { HrMappingBoard, HrMappingEmployee, HrMappingPartner } from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Check, GripVertical, Network, Search, X } from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Button, ButtonLink } from '../components/ui/Button';
import {
  Avatar,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
} from '../components/ui/Display';
import { useToast } from '../components/ui/Toast';
import { api, errorMessage } from '../lib/api';

const KEY = ['hr-mapping'];
/** Drop-zone id for "no HR partner". */
const POOL = '__unassigned__';

interface Move {
  employeeIds: string[];
  hrPartnerId: string | null;
}

export default function HrMappingPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const board = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<HrMappingBoard>('/admin/hr-mapping'),
  });
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<string[]>([]);
  const dragIds = useRef<string[]>([]);
  const [over, setOver] = useState<string | null>(null);

  const partners = useMemo(() => board.data?.partners ?? [], [board.data]);
  const partnerIds = useMemo(() => new Set(partners.map((p) => p.id)), [partners]);
  const partnerName = (id: string | null) => partners.find((p) => p.id === id)?.name;

  // Group employees by zone. A mapping to someone who is no longer an HRBP counts as unassigned.
  const columns = useMemo(() => {
    const q = search.trim().toLowerCase();
    const match = (e: HrMappingEmployee) =>
      !q ||
      [e.name, e.employeeCode, e.department, e.designation, e.location].some((v) =>
        v?.toLowerCase().includes(q),
      );
    const map = new Map<string, HrMappingEmployee[]>([
      [POOL, []],
      ...partners.map((p) => [p.id, []] as [string, HrMappingEmployee[]]),
    ]);
    const totals = new Map<string, number>();
    for (const e of board.data?.employees ?? []) {
      const zone = e.hrPartnerId && partnerIds.has(e.hrPartnerId) ? e.hrPartnerId : POOL;
      totals.set(zone, (totals.get(zone) ?? 0) + 1);
      if (match(e)) map.get(zone)!.push(e);
    }
    return { map, totals };
  }, [board.data, partners, partnerIds, search]);

  const move = useMutation({
    mutationFn: (m: Move) => api.put<{ updated: number }>('/admin/hr-mapping', m),
    onMutate: async (m) => {
      await qc.cancelQueries({ queryKey: KEY });
      const previous = qc.getQueryData<HrMappingBoard>(KEY);
      const ids = new Set(m.employeeIds);
      qc.setQueryData<HrMappingBoard>(
        KEY,
        (b) =>
          b && {
            ...b,
            employees: b.employees.map((e) =>
              ids.has(e.id) ? { ...e, hrPartnerId: m.hrPartnerId } : e,
            ),
          },
      );
      setSelected(new Set());
      return { previous };
    },
    onSuccess: (_d, m) => {
      const who = m.employeeIds.length === 1 ? '1 employee' : `${m.employeeIds.length} employees`;
      toast.success(
        m.hrPartnerId ? `Mapped ${who} to ${partnerName(m.hrPartnerId)}` : `Unassigned ${who}`,
      );
    },
    onError: (err, _m, ctx) => {
      if (ctx?.previous) qc.setQueryData(KEY, ctx.previous);
      toast.error('Could not update mapping', errorMessage(err));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });

  /** Move to a zone, skipping anyone already there and HR partners dropped on their own column. */
  const moveTo = (ids: string[], zone: string) => {
    const hrPartnerId = zone === POOL ? null : zone;
    const employees = board.data?.employees ?? [];
    const currentZone = (id: string) => {
      const h = employees.find((e) => e.id === id)?.hrPartnerId;
      return h && partnerIds.has(h) ? h : POOL;
    };
    const skippedSelf = hrPartnerId !== null && ids.includes(hrPartnerId);
    const employeeIds = ids.filter((id) => id !== hrPartnerId && currentZone(id) !== zone);
    if (skippedSelf)
      toast.info('Skipped one person', 'An HR partner cannot be mapped to themselves.');
    if (employeeIds.length) move.mutate({ employeeIds, hrPartnerId });
  };

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = (list: HrMappingEmployee[]) =>
    setSelected((s) => {
      const allOn = list.length > 0 && list.every((e) => s.has(e.id));
      const next = new Set(s);
      list.forEach((e) => (allOn ? next.delete(e.id) : next.add(e.id)));
      return next;
    });

  // Dragging a selected card carries the whole selection; an unselected card goes alone.
  const dragStart = (ev: DragEvent, id: string) => {
    const ids = selected.has(id) ? [...selected] : [id];
    dragIds.current = ids;
    setDragging(ids);
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', ids.join(','));
  };
  const dragEnd = () => {
    dragIds.current = [];
    setDragging([]);
    setOver(null);
  };
  // Drop zones read the ref: the first dragover can fire before React re-renders with `dragging`.
  const zoneProps = (zone: string) => ({
    onDragOver: (ev: DragEvent) => {
      if (!dragIds.current.length) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      if (over !== zone) setOver(zone);
    },
    onDragLeave: (ev: DragEvent) => {
      if (!ev.currentTarget.contains(ev.relatedTarget as Node | null))
        setOver((o) => (o === zone ? null : o));
    },
    onDrop: (ev: DragEvent) => {
      ev.preventDefault();
      const ids = dragIds.current.length
        ? dragIds.current
        : ev.dataTransfer.getData('text/plain').split(',').filter(Boolean);
      dragEnd();
      moveTo(ids, zone);
    },
  });

  const card = (e: HrMappingEmployee) => (
    <EmployeeCard
      key={e.id}
      employee={e}
      selected={selected.has(e.id)}
      dragging={dragging.includes(e.id)}
      onToggle={() => toggle(e.id)}
      onDragStart={(ev) => dragStart(ev, e.id)}
      onDragEnd={dragEnd}
    />
  );

  if (board.isError)
    return <ErrorState message={errorMessage(board.error)} onRetry={() => board.refetch()} />;

  const pool = columns.map.get(POOL) ?? [];
  const unassignedTotal = columns.totals.get(POOL) ?? 0;

  return (
    <div className="pb-24">
      <PageHeader
        title="HR mapping"
        description="Drag employees under the HR partner who looks after them. Select several to move them together."
        actions={
          <label className="relative block w-full sm:w-72">
            <span className="sr-only">Search employees</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(ev) => setSearch(ev.target.value)}
              placeholder="Search name, code, department…"
              className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm shadow-sm placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
            />
          </label>
        }
      />

      {board.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
          <Skeleton className="h-96" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-64" />
            ))}
          </div>
        </div>
      ) : partners.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Network className="size-6" />}
            title="No HR partners yet"
            description="Open someone in Employees & Access and set their access profile to HR Business Partner. They'll show up here as a column you can drop employees into."
            action={<ButtonLink to="/admin/employees">Go to Employees & Access</ButtonLink>}
          />
        </Card>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[20rem_1fr]">
          <Zone
            {...zoneProps(POOL)}
            active={over === POOL}
            className="lg:sticky lg:top-4"
            header={
              <ColumnHeader
                title="Unassigned"
                subtitle="No HR partner yet"
                count={unassignedTotal}
                list={pool}
                selected={selected}
                onToggleAll={() => toggleAll(pool)}
              />
            }
            empty={search ? 'No matches' : 'Everyone has an HR partner'}
            listClassName="lg:max-h-[calc(100vh-14rem)]"
          >
            {pool.map(card)}
          </Zone>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {partners.map((p) => {
              const list = columns.map.get(p.id) ?? [];
              return (
                <Zone
                  key={p.id}
                  {...zoneProps(p.id)}
                  active={over === p.id}
                  header={
                    <PartnerHeader
                      partner={p}
                      count={columns.totals.get(p.id) ?? 0}
                      list={list}
                      selected={selected}
                      onToggleAll={() => toggleAll(list)}
                    />
                  }
                  empty={search ? 'No matches' : 'Drop employees here'}
                  listClassName="max-h-96"
                >
                  {list.map(card)}
                </Zone>
              );
            })}
          </div>
        </div>
      )}

      {selected.size > 0 && (
        <SelectionBar
          count={selected.size}
          partners={partners}
          busy={move.isPending}
          onMove={(zone) => moveTo([...selected], zone)}
          onClear={() => setSelected(new Set())}
        />
      )}
    </div>
  );
}

function Zone({
  active,
  header,
  empty,
  className,
  listClassName,
  children,
  ...dropHandlers
}: {
  active: boolean;
  header: ReactNode;
  empty: string;
  className?: string;
  listClassName?: string;
  children: ReactNode[];
  onDragOver: (ev: DragEvent) => void;
  onDragLeave: (ev: DragEvent) => void;
  onDrop: (ev: DragEvent) => void;
}) {
  return (
    <Card
      {...dropHandlers}
      className={clsx(
        'flex flex-col transition',
        active && 'border-brand-500 ring-2 ring-brand-500/30',
        className,
      )}
    >
      {header}
      <ul
        className={clsx(
          'min-h-24 space-y-1.5 overflow-y-auto p-2',
          active && 'bg-brand-50/60',
          listClassName,
        )}
      >
        {children.length ? (
          children
        ) : (
          <li className="flex h-20 items-center justify-center rounded-xl border-2 border-dashed border-slate-200 text-sm text-slate-400">
            {empty}
          </li>
        )}
      </ul>
    </Card>
  );
}

function SelectAll({
  list,
  selected,
  onToggle,
}: {
  list: HrMappingEmployee[];
  selected: Set<string>;
  onToggle: () => void;
}) {
  if (!list.length) return null;
  const allOn = list.every((e) => selected.has(e.id));
  return (
    <button
      type="button"
      onClick={onToggle}
      className="shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium text-brand-700 hover:bg-brand-50"
    >
      {allOn ? 'Clear' : 'Select all'}
    </button>
  );
}

function ColumnHeader({
  title,
  subtitle,
  count,
  list,
  selected,
  onToggleAll,
}: {
  title: string;
  subtitle: string;
  count: number;
  list: HrMappingEmployee[];
  selected: Set<string>;
  onToggleAll: () => void;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 font-semibold text-slate-900">
          {title} <Badge>{count}</Badge>
        </p>
        <p className="text-xs text-slate-500">{subtitle}</p>
      </div>
      <SelectAll list={list} selected={selected} onToggle={onToggleAll} />
    </div>
  );
}

function PartnerHeader({
  partner: p,
  count,
  list,
  selected,
  onToggleAll,
}: {
  partner: HrMappingPartner;
  count: number;
  list: HrMappingEmployee[];
  selected: Set<string>;
  onToggleAll: () => void;
}) {
  return (
    <div className="border-b border-slate-100 px-4 py-3">
      <div className="flex items-center gap-3">
        <Avatar name={p.name} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 font-semibold text-slate-900">
            <span className="truncate">{p.name}</span>
            <Badge tone="brand">{count}</Badge>
          </p>
          <p className="truncate text-xs text-slate-500">
            {p.designation ?? p.employeeCode}
            {p.status !== 'ACTIVE' && ` · ${p.status.toLowerCase()}`}
          </p>
        </div>
        <SelectAll list={list} selected={selected} onToggle={onToggleAll} />
      </div>
      {p.coverage.length > 0 && (
        <p className="mt-2 truncate text-xs text-slate-500" title={p.coverage.join(', ')}>
          Also covers everyone in: {p.coverage.join(', ')}
        </p>
      )}
    </div>
  );
}

function EmployeeCard({
  employee: e,
  selected,
  dragging,
  onToggle,
  onDragStart,
  onDragEnd,
}: {
  employee: HrMappingEmployee;
  selected: boolean;
  dragging: boolean;
  onToggle: () => void;
  onDragStart: (ev: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const detail =
    [e.designation ?? e.department, e.location].filter(Boolean).join(' · ') || e.employeeCode;
  return (
    <li
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={clsx(
        'group flex cursor-grab items-center gap-2 rounded-xl border bg-white px-2 py-1.5 active:cursor-grabbing',
        selected ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-slate-300',
        dragging && 'opacity-40',
      )}
    >
      <GripVertical
        className="size-4 shrink-0 text-slate-300 group-hover:text-slate-400"
        aria-hidden
      />
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span
          className={clsx(
            'flex size-4 shrink-0 items-center justify-center rounded border',
            selected ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white',
          )}
          aria-hidden
        >
          {selected && <Check className="size-3" strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-slate-900">
            {e.name}
            {e.status !== 'ACTIVE' && (
              <span className="ml-1.5 text-xs font-normal text-slate-400">
                {e.status.toLowerCase()}
              </span>
            )}
          </span>
          <span className="block truncate text-xs text-slate-500">{detail}</span>
        </span>
      </button>
    </li>
  );
}

/** Bottom bar for moving a selection without dragging — works on phones and with a keyboard. */
function SelectionBar({
  count,
  partners,
  busy,
  onMove,
  onClear,
}: {
  count: number;
  partners: HrMappingPartner[];
  busy: boolean;
  onMove: (zone: string) => void;
  onClear: () => void;
}) {
  const [target, setTarget] = useState('');
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur lg:left-64">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-2">
        <p className="text-sm font-medium text-slate-900">{count} selected</p>
        <select
          value={target}
          onChange={(ev) => setTarget(ev.target.value)}
          aria-label="Move selected employees to"
          className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm sm:max-w-xs"
        >
          <option value="">Move to…</option>
          {partners.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value={POOL}>Unassigned (remove HR partner)</option>
        </select>
        <Button
          disabled={!target}
          loading={busy}
          onClick={() => {
            onMove(target);
            setTarget('');
          }}
        >
          Move
        </Button>
        <Button variant="ghost" icon={<X className="size-4" />} onClick={onClear}>
          Clear
        </Button>
      </div>
    </div>
  );
}
