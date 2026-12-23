'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { getJson } from '@/lib/apiClient';

interface Row {
  id: string;
  date: string;
  name: string;
  phone: string;
  emirate: string;
  items: string;
  totalFils: number;
  saleFils: number;
  paidWith: string;
  paid: boolean;
  status: string;
  deliveredOn: string;
  carrier: string;
  awb: string;
  past: boolean;
}
interface View {
  month: string;
  months: Array<{ month: string; orders: number }>;
  rows: Row[];
  totals: { orders: number; delivered: number; onTheWay: number; waiting: number; cancelled: number; salesFils: number; deliveredFils: number; pieces: number };
}

const STATUS: Record<string, { label: string; tone: string }> = {
  pending_payment: { label: 'Waiting for payment', tone: 'bg-warning-soft text-warning border-warning-line' },
  pending_confirmation: { label: 'To confirm', tone: 'bg-warning-soft text-warning border-warning-line' },
  confirmed: { label: 'Confirmed', tone: 'bg-sand text-ink border-line' },
  dispatched: { label: 'Dispatched', tone: 'bg-sand text-ink border-line' },
  out_for_delivery: { label: 'Out for delivery', tone: 'bg-sand text-ink border-line' },
  delivered: { label: 'Delivered', tone: 'bg-success-soft text-success border-success-line' },
  cancelled: { label: 'Cancelled', tone: 'bg-danger-soft text-danger border-danger-line' },
};
const aed = (fils: number) => (fils / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const day = (d: string) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');
const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'open', label: 'Not delivered yet' },
  { id: 'cancelled', label: 'Cancelled' },
] as const;
type Show = (typeof FILTERS)[number]['id'];
const PAGE = 100;

/**
 * Orders → By month (asked by the owner): one month at a time, the month's totals on top and every
 * order in one list (number, day, customer, items, total, how it was paid, status, delivered on),
 * with a download for Excel. Tapping an order number opens that order's card. Reads only.
 */
export function OrdersByMonth({ onOpen }: { onOpen: (orderId: string) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(true);
  const [show, setShow] = useState<Show>('all');
  const [shown, setShown] = useState(PAGE);

  const load = useCallback(async (month?: string) => {
    setLoading(true);
    setProblem('');
    const { ok, data } = await getJson<View & { message?: string }>(`/api/admin/orders/monthly${month ? `?month=${encodeURIComponent(month)}` : ''}`);
    setLoading(false);
    if (!ok || !data.rows) return setProblem(data.message || 'The month could not be loaded. Please try again.');
    setView(data);
    setShown(PAGE);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load of an external list
    void load();
  }, [load]);

  if (!view) {
    return (
      <div className="bg-surface rounded-2xl p-8 text-center border border-line text-ink-muted text-xs" role={problem ? 'alert' : 'status'} data-testid="month-loading">
        {problem || 'Loading…'}
      </div>
    );
  }
  const at = view.months.findIndex((m) => m.month === view.month);
  const newer = at > 0 ? view.months[at - 1].month : '';
  const older = at >= 0 && at < view.months.length - 1 ? view.months[at + 1].month : '';
  const rows = view.rows.filter((r) => (show === 'all' ? true : show === 'delivered' ? r.status === 'delivered' : show === 'cancelled' ? r.status === 'cancelled' : r.status !== 'delivered' && r.status !== 'cancelled'));
  const t = view.totals;
  const step = 'min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl border border-line-strong bg-surface text-ink hover:bg-sand disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold';

  return (
    <section className="space-y-3" aria-label="Orders by month" data-testid="orders-by-month">
      <div className="bg-surface rounded-2xl border border-line p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={step} disabled={!older || loading} onClick={() => void load(older)} aria-label="The month before" data-testid="month-older">
            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <label className="sr-only" htmlFor="orders-month">
            Month
          </label>
          <select id="orders-month" value={view.month} disabled={loading} onChange={(e) => void load(e.target.value)} className="min-h-11 min-w-0 flex-1 sm:flex-none rounded-xl border border-line-strong bg-surface px-3 text-sm font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-gold" data-testid="month-select">
            {!view.months.some((m) => m.month === view.month) && <option value={view.month}>{monthName(view.month)} (no orders)</option>}
            {view.months.map((m) => (
              <option key={m.month} value={m.month}>
                {monthName(m.month)} ({m.orders})
              </option>
            ))}
          </select>
          <button type="button" className={step} disabled={!newer || loading} onClick={() => void load(newer)} aria-label="The month after" data-testid="month-newer">
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
          <a href={`/api/admin/orders/monthly?month=${view.month}&format=csv`} download className="min-h-11 sm:ml-auto w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 rounded-xl border border-line-strong bg-surface text-xs font-semibold text-ink hover:bg-sand focus:outline-none focus-visible:ring-2 focus-visible:ring-gold" data-testid="month-download">
            <Download className="w-4 h-4" aria-hidden="true" /> Download for Excel
          </a>
        </div>
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid="month-totals">
          <div className="rounded-xl border border-line p-2.5">
            <dt className="text-[11px] text-ink-soft">Sales</dt>
            <dd className="text-base font-bold text-ink tabular-nums">AED {aed(t.salesFils)}</dd>
            <dd className="text-[11px] text-ink-soft">
              {t.orders - t.cancelled} order{t.orders - t.cancelled === 1 ? '' : 's'} · {t.pieces} piece{t.pieces === 1 ? '' : 's'}
            </dd>
          </div>
          <div className="rounded-xl border border-line p-2.5">
            <dt className="text-[11px] text-ink-soft">Delivered</dt>
            <dd className="text-base font-bold text-success tabular-nums">{t.delivered}</dd>
            <dd className="text-[11px] text-ink-soft tabular-nums">AED {aed(t.deliveredFils)}</dd>
          </div>
          <div className="rounded-xl border border-line p-2.5">
            <dt className="text-[11px] text-ink-soft">Not delivered yet</dt>
            <dd className="text-base font-bold text-ink tabular-nums">{t.onTheWay + t.waiting}</dd>
            <dd className="text-[11px] text-ink-soft">
              {t.waiting} to confirm · {t.onTheWay} on the way
            </dd>
          </div>
          <div className="rounded-xl border border-line p-2.5">
            <dt className="text-[11px] text-ink-soft">Cancelled</dt>
            <dd className={`text-base font-bold tabular-nums ${t.cancelled ? 'text-danger' : 'text-ink'}`}>{t.cancelled}</dd>
            <dd className="text-[11px] text-ink-soft">not counted in sales</dd>
          </div>
        </dl>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" aria-pressed={show === f.id} onClick={() => (setShow(f.id), setShown(PAGE))} className={`min-h-11 md:min-h-8 px-3 rounded-xl text-xs font-semibold ${show === f.id ? 'bg-ink text-paper' : 'bg-surface text-ink-soft border border-line hover:bg-sand'}`} data-testid={`month-show-${f.id}`}>
              {f.label}
            </button>
          ))}
        </div>
        {problem && (
          <p role="alert" className="text-xs font-semibold text-danger">
            {problem}
          </p>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="bg-surface rounded-2xl p-8 text-center border border-line text-ink-muted text-xs" role="status" data-testid="month-empty">
          {view.rows.length ? 'No orders like that in this month.' : `No orders in ${monthName(view.month)}.`}
        </div>
      ) : (
        <ul className="bg-surface rounded-2xl border border-line divide-y divide-line" data-testid="month-rows">
          {rows.slice(0, shown).map((r) => (
            <li key={r.id} className="p-2.5 grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[11rem_4.5rem_minmax(0,1.2fr)_minmax(0,1.5fr)_7rem_8.5rem] gap-x-3 gap-y-1 items-center text-xs" data-testid="month-row">
              <button type="button" onClick={() => onOpen(r.id)} className="min-h-11 md:min-h-0 justify-self-start text-left font-mono font-bold text-ink underline decoration-line-strong underline-offset-2 hover:text-gold-deep break-anywhere focus:outline-none focus-visible:ring-2 focus-visible:ring-gold rounded" title="Open this order">
                {r.id}
              </button>
              <span className="text-ink-soft justify-self-end md:justify-self-start">{day(r.date)}</span>
              <span className="min-w-0 break-words text-ink">
                <span className="font-semibold">{r.name}</span>
                <span className="block text-[11px] text-ink-soft">
                  {r.emirate}
                  {r.past ? ' · past order' : ''}
                </span>
              </span>
              <span className="min-w-0 break-words text-ink-soft col-span-2 md:col-span-1">
                {r.items}
                {r.carrier ? (
                  <span className="block text-[11px]">
                    {r.carrier}
                    {r.awb ? ` · ${r.awb}` : ''}
                  </span>
                ) : null}
              </span>
              <span className="tabular-nums font-semibold text-ink md:text-right">
                AED {aed(r.totalFils)}
                <span className="block text-[11px] font-normal text-ink-soft">
                  {r.paidWith}
                  {/* Cash on delivery is paid at the door: only what is known is said. */}
                  {r.status === 'cancelled' ? '' : r.paid ? ' · paid' : r.paidWith === 'Cash on delivery' ? '' : ' · not paid'}
                </span>
              </span>
              <span className="justify-self-end">
                <span className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-semibold ${STATUS[r.status]?.tone ?? ''}`}>{STATUS[r.status]?.label ?? r.status}</span>
                {r.deliveredOn && <span className="block text-right text-[11px] text-ink-soft">{day(r.deliveredOn)}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {rows.length > shown && (
        <button type="button" onClick={() => setShown((n) => n + PAGE)} className="min-h-11 px-4 rounded-xl border border-line-strong bg-surface text-xs font-semibold text-ink hover:bg-sand" data-testid="month-more">
          Show more ({rows.length - shown} left)
        </button>
      )}
    </section>
  );
}
