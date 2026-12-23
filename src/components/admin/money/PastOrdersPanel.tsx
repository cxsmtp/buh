'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { getJson, postJson } from '@/lib/apiClient';
import { IMPORT_COLUMNS, IMPORT_EMIRATES, IMPORT_LIMITS, IMPORT_PAID, IMPORT_STATUS, importTitle, type ImportField, type ImportIssue, type ImportOrder, type ImportRow } from '@/lib/orderImport';
import { aed, Card, inputClass, labelClass, niceDate, primaryButton, secondaryButton, uaeTime } from './moneyUi';

interface ReviewedOrder extends ImportOrder {
  key: string;
  importedAs?: string;
}
interface Review {
  orders: ReviewedOrder[];
  issues: ImportIssue[];
  summary: {
    rows: number;
    orders: number;
    ready: number;
    problems: number;
    customers: number;
    from: string;
    to: string;
    missing: Partial<Record<'email' | 'area' | 'address' | 'channel' | 'ref', number>>;
    tidied: { phones: number; names: number; emirates: number; dates: number };
    already: number;
    toImport: number;
    toImportFils: number;
  };
}
interface Batch {
  batch: string;
  at: string;
  by: string;
  orders: number;
  totalFils: number;
  from: string;
  to: string;
  touched: number;
}
interface Result {
  batch: string;
  created: number;
  already: number;
  left: number;
  totalFils: number;
}

const PAID_LABEL = Object.fromEntries(IMPORT_PAID) as Record<string, string>;
const STATUS_LABEL = Object.fromEntries(IMPORT_STATUS) as Record<string, string>;
const MISSING_LABEL: Record<string, string> = { email: 'no email', area: 'no area', address: 'no address', channel: 'no “Sold through”', ref: 'no order number of your own' };
const SHOWN = 40;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** One key per press of Import (a retry gives the first answer); random from the browser's crypto. */
const newKey = () => {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

/** The file as base64 (what the read route takes), without holding the page up. */
function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('read'));
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.readAsDataURL(file);
  });
}

/**
 * Money → Past orders: the sales made before the shop kept its orders, brought in from a sheet.
 * Download the sheet, fill it in (one row per item sold), upload it: the shop shows what it read,
 * what must be corrected (here, or in the sheet) and what is missing, and saves nothing until
 * Import is pressed. Orders that are ready go in; the rest can follow from the corrected sheet (an
 * order is never imported twice). Each import can be undone. The server checks every row again.
 */
export function PastOrdersPanel() {
  const id = useId();
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState<'' | 'read' | 'check' | 'import' | 'undo'>('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [imports, setImports] = useState<Batch[] | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<Record<number, Partial<Record<ImportField, string>>>>({});
  const [fill, setFill] = useState<{ emirate: string; paidWith: string }>({ emirate: '', paidWith: '' });
  const [undoing, setUndoing] = useState('');
  const [undone, setUndone] = useState('');
  const key = useRef('');
  const input = useRef<HTMLInputElement>(null);

  const loadImports = useCallback(async () => {
    const { ok, data } = await getJson<{ imports?: Batch[] }>('/api/admin/orders/import');
    if (ok && data.imports) setImports(data.imports);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load of an external list
    void loadImports();
  }, [loadImports]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setResult(null);
    setUndone('');
    if (file.size > IMPORT_LIMITS.fileBytes) return setError('This file is larger than 4 MB. Split it into smaller files (a few months each) and import them one after the other.');
    setBusy('read');
    let base64 = '';
    try {
      base64 = await fileBase64(file);
    } catch {
      setBusy('');
      return setError('The file could not be opened on this device. Try again.');
    }
    const { ok, data } = await postJson<{ rows?: ImportRow[]; unknown?: string[]; review?: Review; message?: string }>('/api/admin/orders/import/read', { name: file.name, file: base64 });
    setBusy('');
    if (input.current) input.current.value = '';
    if (!ok || !data.rows || !data.review) {
      setRows(null);
      setReview(null);
      return setError(data.message || 'The file could not be read. Please try again.');
    }
    setRows(data.rows);
    setReview(data.review);
    setUnknown(data.unknown ?? []);
    setFileName(file.name);
    setEditing(null);
    setDraft({});
    key.current = '';
  };

  /** Check these rows again on the server (after a correction made here). */
  const recheck = async (next: ImportRow[]) => {
    setError('');
    if (!next.length) {
      setRows(null);
      setReview(null);
      return;
    }
    setBusy('check');
    const { ok, data } = await postJson<{ review?: Review; message?: string }>('/api/admin/orders/import/check', { rows: next });
    setBusy('');
    if (!ok || !data.review) return setError(data.message || 'Could not check the rows. Please try again.');
    setRows(next);
    setReview(data.review);
    setEditing(null);
    setDraft({});
    key.current = '';
  };

  const byRow = useMemo(() => new Map((rows ?? []).map((r) => [r.row, r])), [rows]);
  const problems = useMemo(() => (review?.orders ?? []).filter((o) => !o.ready), [review]);
  const fresh = useMemo(() => (review?.orders ?? []).filter((o) => o.ready && !o.importedAs), [review]);
  const warnings = useMemo(() => (review?.issues ?? []).filter((i) => i.level === 'warning'), [review]);
  const missingOf = (field: ImportField) => problems.filter((o) => o.issues.some((i) => i.field === field && /is missing/.test(i.message)));
  const noEmirate = missingOf('emirate');
  const noPaid = missingOf('paidWith');

  const saveEdit = (o: ReviewedOrder) => {
    if (!rows) return;
    void recheck(rows.map((r) => (o.rows.includes(r.row) && draft[r.row] ? { ...r, ...draft[r.row] } : r)));
  };
  const leaveOut = (o: ReviewedOrder) => {
    if (!rows) return;
    void recheck(rows.filter((r) => !o.rows.includes(r.row)));
  };
  const fillAll = (field: 'emirate' | 'paidWith', list: ReviewedOrder[]) => {
    if (!rows || !fill[field]) return;
    const first = new Set(list.map((o) => o.row));
    void recheck(rows.map((r) => (first.has(r.row) ? { ...r, [field]: fill[field] } : r)));
  };

  const doImport = async () => {
    if (!rows || !review) return;
    setError('');
    setBusy('import');
    if (!key.current) key.current = newKey();
    const { ok, data } = await postJson<{ result?: Result; imports?: Batch[]; message?: string }>('/api/admin/orders/import', { key: key.current, rows });
    setBusy('');
    if (!ok || !data.result) return setError(data.message || 'Not imported. Nothing was saved: please try again.');
    setResult(data.result);
    if (data.imports) setImports(data.imports);
    key.current = '';
    // The orders still to fix stay on the page; the rest are in.
    const left = rows.filter((r) => problems.some((o) => o.rows.includes(r.row)));
    if (left.length) void recheck(left);
    else {
      setRows(null);
      setReview(null);
    }
  };

  const undo = async (batch: string) => {
    setError('');
    setUndone('');
    setBusy('undo');
    const { ok, data } = await postJson<{ result?: { removed: number; kept: number }; imports?: Batch[]; message?: string }>('/api/admin/orders/import/undo', { batch });
    setBusy('');
    setUndoing('');
    if (!ok || !data.result) return setError(data.message || 'Could not undo that import. Please try again.');
    setResult(null);
    setUndone(`${plural(data.result.removed, 'order')} removed.${data.result.kept ? ` ${plural(data.result.kept, 'order')} changed since the import ${data.result.kept === 1 ? 'was' : 'were'} kept: cancel ${data.result.kept === 1 ? 'it' : 'them'} in Orders if needed.` : ''}`);
    if (data.imports) setImports(data.imports);
    if (rows) void recheck(rows);
  };

  /** The inputs to correct one order: every column that has a problem, on the row it is on. */
  const editor = (o: ReviewedOrder) => {
    const wanted = new Map<number, Set<ImportField>>();
    for (const i of o.issues.filter((x) => x.level === 'error')) wanted.set(i.row, (wanted.get(i.row) ?? new Set()).add(i.field));
    return (
      <div className="space-y-3 rounded-xl border border-line-strong bg-paper p-3" data-testid="past-edit">
        {[...wanted.entries()].map(([rowNo, fields]) => (
          <div key={rowNo} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[...fields].map((f) => {
              const value = draft[rowNo]?.[f] ?? byRow.get(rowNo)?.[f] ?? '';
              const set = (v: string) => setDraft((d) => ({ ...d, [rowNo]: { ...d[rowNo], [f]: v } }));
              const choices = f === 'emirate' ? IMPORT_EMIRATES.map((e) => [e, e]) : f === 'paidWith' ? IMPORT_PAID.map(([, l]) => [l, l]) : f === 'status' ? IMPORT_STATUS.map(([, l]) => [l, l]) : null;
              const fid = `${id}-${rowNo}-${f}`;
              return (
                <div key={f}>
                  <label className={labelClass} htmlFor={fid}>
                    {importTitle(f)} (row {rowNo})
                  </label>
                  {choices ? (
                    <select id={fid} className={inputClass} value={choices.some(([v]) => v === value) ? value : ''} onChange={(e) => set(e.target.value)}>
                      <option value="">Choose…</option>
                      {choices.map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input id={fid} className={inputClass} value={value} maxLength={IMPORT_LIMITS.cell} inputMode={f === 'phone' ? 'tel' : f === 'unitPrice' || f === 'delivery' || f === 'discount' ? 'decimal' : f === 'quantity' ? 'numeric' : undefined} onChange={(e) => set(e.target.value)} />
                  )}
                </div>
              );
            })}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primaryButton} disabled={busy !== ''} onClick={() => saveEdit(o)} data-testid="past-edit-save">
            Check again
          </button>
          <button type="button" className={secondaryButton} disabled={busy !== ''} onClick={() => setEditing(null)}>
            Close
          </button>
        </div>
      </div>
    );
  };

  const s = review?.summary;
  return (
    <div className="space-y-4" data-testid="past-orders-panel">
      <Card className="space-y-3">
        <h3 className="text-base font-bold text-ink flex items-center gap-2">
          <FileSpreadsheet className="w-4 h-4 text-gold-deep" aria-hidden="true" /> Past orders from a sheet
        </h3>
        <p className="text-sm text-ink-soft">Bring in the sales you made before this shop kept your orders, so every order and customer is in one place. They count in your sales on the day they were sold. Stock is not changed, and nothing is sent to the customers.</p>
        <ol className="space-y-3 text-sm text-ink">
          <li className="space-y-2">
            <p className="font-semibold">1. Download the sheet and fill it in</p>
            <p className="text-ink-soft">One row per item sold. Needed for every order: {IMPORT_COLUMNS.filter((c) => c.required).map((c) => c.title.replace(/ \(AED\)$/, '')).join(', ')}. The rest is optional. The sheet’s second page explains each column.</p>
            <a href="/api/admin/orders/import/template" download className={`${secondaryButton} w-full sm:w-auto`} data-testid="past-template">
              <Download className="w-4 h-4" aria-hidden="true" /> Download the sheet (Excel)
            </a>
          </li>
          <li className="space-y-2">
            <p className="font-semibold">2. Upload the filled sheet</p>
            <p className="text-ink-soft">Excel (.xlsx) or CSV, up to {IMPORT_LIMITS.rows.toLocaleString('en-US')} rows. Nothing is saved yet: you first see what was read and what needs correcting.</p>
            <label className={`${primaryButton} w-full sm:w-auto cursor-pointer ${busy ? 'opacity-50 pointer-events-none' : ''}`} htmlFor={`${id}-file`}>
              {busy === 'read' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Upload className="w-4 h-4" aria-hidden="true" />} {busy === 'read' ? 'Reading…' : rows ? 'Upload another sheet' : 'Choose the sheet'}
            </label>
            <input ref={input} id={`${id}-file`} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" className="sr-only" disabled={busy !== ''} onChange={(e) => void upload(e.target.files?.[0])} data-testid="past-file" />
          </li>
        </ol>
        {error && (
          <p className="text-sm font-semibold text-danger" role="alert" data-testid="past-error">
            {error}
          </p>
        )}
        {result && (
          <p className="text-sm font-semibold text-success flex items-start gap-1.5" role="status" data-testid="past-result">
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              {plural(result.created, 'order')} imported (AED {aed(result.totalFils)}). Find them in Orders, Customers and Reports.
              {result.left ? ` ${plural(result.left, 'order')} still to correct below.` : ''}
            </span>
          </p>
        )}
        {undone && (
          <p className="text-sm font-semibold text-ink" role="status" data-testid="past-undone">
            {undone}
          </p>
        )}
      </Card>

      {review && s && rows && (
        <>
          <Card className="space-y-3" data-testid="past-summary">
            <h3 className="text-sm font-bold text-ink break-words">
              3. What was read{fileName ? ` from ${fileName}` : ''}: {plural(s.orders, 'order')} in {plural(s.rows, 'row')}
            </h3>
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
              <div className="rounded-xl border border-line p-2.5">
                <dt className="text-xs text-ink-soft">Ready to import</dt>
                <dd className="text-lg font-bold text-ink tabular-nums" data-testid="past-ready">
                  {s.toImport.toLocaleString('en-US')}
                </dd>
                <dd className="text-xs text-ink-soft tabular-nums">AED {aed(s.toImportFils)}</dd>
              </div>
              <div className="rounded-xl border border-line p-2.5">
                <dt className="text-xs text-ink-soft">To correct</dt>
                <dd className={`text-lg font-bold tabular-nums ${s.problems ? 'text-danger' : 'text-ink'}`} data-testid="past-problems">
                  {s.problems.toLocaleString('en-US')}
                </dd>
              </div>
              <div className="rounded-xl border border-line p-2.5">
                <dt className="text-xs text-ink-soft">Already imported</dt>
                <dd className="text-lg font-bold text-ink tabular-nums" data-testid="past-already">
                  {s.already.toLocaleString('en-US')}
                </dd>
              </div>
              <div className="rounded-xl border border-line p-2.5">
                <dt className="text-xs text-ink-soft">Customers</dt>
                <dd className="text-lg font-bold text-ink tabular-nums">{s.customers.toLocaleString('en-US')}</dd>
                {s.from && (
                  <dd className="text-xs text-ink-soft">
                    {niceDate(s.from)} – {niceDate(s.to)}
                  </dd>
                )}
              </div>
            </dl>
            {unknown.length > 0 && (
              <p className="text-sm text-ink-soft" data-testid="past-unknown">
                Not read (columns the sheet does not have): {unknown.join(', ')}.
              </p>
            )}
            {Object.keys(s.missing).length > 0 && (
              <p className="text-sm text-ink-soft" data-testid="past-missing">
                Missing, but optional (the orders are imported without it):{' '}
                {Object.entries(s.missing)
                  .map(([k, n]) => `${plural(n ?? 0, 'order')} with ${MISSING_LABEL[k]}`)
                  .join('; ')}
                .
              </p>
            )}
            {s.tidied.phones + s.tidied.names + s.tidied.emirates > 0 && (
              <p className="text-sm text-ink-soft">
                Tidied on the way in: {[s.tidied.phones && `${plural(s.tidied.phones, 'phone number')} written the shop’s way (+971…)`, s.tidied.names && `${plural(s.tidied.names, 'name')} given capitals`, s.tidied.emirates && `${plural(s.tidied.emirates, 'emirate')} spelled out`].filter(Boolean).join('; ')}.
              </p>
            )}
          </Card>

          {problems.length > 0 && (
            <Card className="space-y-3" data-testid="past-fix">
              <h3 className="text-sm font-bold text-ink flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-danger" aria-hidden="true" /> To correct: {plural(problems.length, 'order')}
              </h3>
              <p className="text-sm text-ink-soft">Correct them here, or in the sheet and upload it again (orders already imported are never imported twice). You can also import the ready ones now and come back to these.</p>
              {noEmirate.length > 1 && (
                <div className="flex flex-wrap items-end gap-2 rounded-xl border border-line p-2.5">
                  <div className="min-w-0 flex-1">
                    <label className={labelClass} htmlFor={`${id}-fill-emirate`}>
                      {plural(noEmirate.length, 'order')} with no emirate: set them all to
                    </label>
                    <select id={`${id}-fill-emirate`} className={inputClass} value={fill.emirate} onChange={(e) => setFill((f) => ({ ...f, emirate: e.target.value }))}>
                      <option value="">Choose…</option>
                      {IMPORT_EMIRATES.map((e) => (
                        <option key={e}>{e}</option>
                      ))}
                    </select>
                  </div>
                  <button type="button" className={secondaryButton} disabled={busy !== '' || !fill.emirate} onClick={() => fillAll('emirate', noEmirate)} data-testid="past-fill-emirate">
                    Apply
                  </button>
                </div>
              )}
              {noPaid.length > 1 && (
                <div className="flex flex-wrap items-end gap-2 rounded-xl border border-line p-2.5">
                  <div className="min-w-0 flex-1">
                    <label className={labelClass} htmlFor={`${id}-fill-paid`}>
                      {plural(noPaid.length, 'order')} that do not say how they were paid: set them all to
                    </label>
                    <select id={`${id}-fill-paid`} className={inputClass} value={fill.paidWith} onChange={(e) => setFill((f) => ({ ...f, paidWith: e.target.value }))}>
                      <option value="">Choose…</option>
                      {IMPORT_PAID.map(([, l]) => (
                        <option key={l}>{l}</option>
                      ))}
                    </select>
                  </div>
                  <button type="button" className={secondaryButton} disabled={busy !== '' || !fill.paidWith} onClick={() => fillAll('paidWith', noPaid)} data-testid="past-fill-paid">
                    Apply
                  </button>
                </div>
              )}
              <ul className="space-y-2">
                {problems.slice(0, SHOWN).map((o) => (
                  <li key={o.row} className="rounded-xl border border-line p-2.5 space-y-2" data-testid="past-problem">
                    <p className="text-sm font-semibold text-ink break-words">
                      Row {o.rows.length > 1 ? `${o.rows[0]}–${o.rows[o.rows.length - 1]}` : o.row}
                      {o.name ? ` · ${o.name}` : ''}
                      {o.date ? ` · ${niceDate(o.date)}` : ''}
                    </p>
                    <ul className="text-sm text-danger list-disc pl-5 space-y-0.5">
                      {o.issues
                        .filter((i) => i.level === 'error')
                        .map((i, n) => (
                          <li key={n} className="break-words">
                            {o.rows.length > 1 ? `Row ${i.row}: ` : ''}
                            {i.message}
                          </li>
                        ))}
                    </ul>
                    {editing === o.row ? (
                      editor(o)
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={secondaryButton} disabled={busy !== ''} onClick={() => (setDraft({}), setEditing(o.row))} data-testid="past-correct">
                          Correct here
                        </button>
                        <button type="button" className={secondaryButton} disabled={busy !== ''} onClick={() => leaveOut(o)} data-testid="past-leave-out">
                          Leave this order out
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {problems.length > SHOWN && <p className="text-sm text-ink-soft">And {plural(problems.length - SHOWN, 'more order')}: they appear here as these are corrected, or correct them in the sheet and upload it again.</p>}
            </Card>
          )}

          {warnings.length > 0 && (
            <Card>
              <details data-testid="past-warnings">
                <summary className="text-sm font-bold text-ink cursor-pointer min-h-11 flex items-center">Worth a look, not stopping anything: {plural(warnings.length, 'note')}</summary>
                <ul className="mt-2 text-sm text-ink-soft list-disc pl-5 space-y-1">
                  {warnings.slice(0, SHOWN).map((w, n) => (
                    <li key={n} className="break-words">
                      Row {w.row}: {w.message}
                    </li>
                  ))}
                </ul>
                {warnings.length > SHOWN && <p className="mt-2 text-sm text-ink-soft">And {plural(warnings.length - SHOWN, 'more note')}.</p>}
              </details>
            </Card>
          )}

          <Card className="space-y-3" data-testid="past-import">
            <h3 className="text-sm font-bold text-ink">4. Import</h3>
            {fresh.length > 0 ? (
              <>
                <ul className="divide-y divide-line text-sm" data-testid="past-preview">
                  {fresh.slice(0, 8).map((o) => (
                    <li key={o.row} className="py-2 flex items-baseline justify-between gap-3">
                      <span className="min-w-0 break-words text-ink">
                        <span className="font-semibold">{o.name}</span> · {niceDate(o.date)} · {o.lines.length === 1 ? `${o.lines[0].quantity} × ${o.lines[0].title}` : plural(o.lines.length, 'item')}
                        <span className="block text-xs text-ink-soft">
                          {o.phone} · {o.emirate} · {PAID_LABEL[o.paidWith] ?? ''} · {STATUS_LABEL[o.status]}
                        </span>
                      </span>
                      <span className="shrink-0 tabular-nums font-semibold text-ink">{aed(o.totalFils)}</span>
                    </li>
                  ))}
                </ul>
                {fresh.length > 8 && <p className="text-sm text-ink-soft">And {plural(fresh.length - 8, 'more order')} like these.</p>}
                <button type="button" className={`${primaryButton} w-full`} disabled={busy !== ''} onClick={() => void doImport()} data-testid="past-import-button">
                  {busy === 'import' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
                  {busy === 'import' ? 'Importing…' : `Import ${plural(fresh.length, 'order')} (AED ${aed(s.toImportFils)})`}
                </button>
                {s.problems > 0 && <p className="text-sm text-ink-soft">The {plural(s.problems, 'order')} still to correct {s.problems === 1 ? 'is' : 'are'} left out for now.</p>}
              </>
            ) : (
              <p className="text-sm text-ink-soft" data-testid="past-nothing">
                {s.already && !s.problems ? 'Every order in this sheet has already been imported: nothing to add.' : s.problems ? 'No order is ready yet: correct the ones above first.' : 'There is nothing to import in this sheet.'}
              </p>
            )}
          </Card>
        </>
      )}

      {imports && imports.length > 0 && (
        <Card className="space-y-2" data-testid="past-imports">
          <h3 className="text-sm font-bold text-ink">Imports so far</h3>
          <ul className="divide-y divide-line">
            {imports.map((b) => (
              <li key={b.batch} className="py-2.5 space-y-2" data-testid="past-batch">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 break-words text-ink">
                    <span className="font-semibold">{plural(b.orders, 'order')}</span> from {niceDate(b.from)}
                    {b.to !== b.from ? ` – ${niceDate(b.to)}` : ''}
                    <span className="block text-xs text-ink-soft">Imported {uaeTime(b.at)}</span>
                  </span>
                  <span className="shrink-0 tabular-nums font-semibold text-ink">{aed(b.totalFils)}</span>
                </div>
                {undoing === b.batch ? (
                  <div className="rounded-xl border border-line-strong p-2.5 space-y-2">
                    <p className="text-sm text-ink">
                      Remove {b.touched ? `the ${plural(b.orders - b.touched, 'order')} of this import not changed since` : `all ${plural(b.orders, 'order')} of this import`}? They leave Orders, Customers and Reports. You can upload the sheet again afterwards.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={primaryButton} disabled={busy !== ''} onClick={() => void undo(b.batch)} data-testid="past-undo-confirm">
                        {busy === 'undo' ? 'Removing…' : 'Yes, remove them'}
                      </button>
                      <button type="button" className={secondaryButton} disabled={busy !== ''} onClick={() => setUndoing('')}>
                        Keep them
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className={secondaryButton} disabled={busy !== '' || b.touched >= b.orders} onClick={() => setUndoing(b.batch)} data-testid="past-undo">
                    Undo this import
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
