import { shopVariantSku } from './marketplace';
import crypto from 'node:crypto';
import { markChanged } from './dataChanges';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { BankState, CardPayment, CardState, Customer, Emirate, Order, OrderAttention, OrderStatus, PhotoOrder } from '@/types';
import { deliveryCheck, EMIRATES_LIST, uaeDate } from '@/lib/delivery';
import { dataDir } from './dataDir';
import { folderRoomProblem } from './diskRoom';
import { customerLink } from './runtimeConfig';
import { getDb, inTransaction } from './db';
import { HttpError } from './http';
import { parseImageDataUrl, parseReceiptDataUrl } from './imageInput';
import { verifyPhoneToken } from './phoneToken';
import { getProduct, invalidateProducts, listProducts } from './products';
import { bump, versions } from './live';
import { hubTotalsOf, orderSearchTerms, type HubTotals } from '@/lib/hubToday';
import { dubaiToday } from '@/lib/reportPeriods';
import { bankTransferMode, cardFeePercent, cardPaymentsReady, getSettings, phoneCheckMode, phoneCodesOn } from './settings';
import { cardFeeFils, vatOnTopFils } from '@/lib/money';
import { checkoutVat, orderVat, recordOrderVat, syncVatDocumentsQuietly, vatSettings } from './vat';
import { normalizePhoneNumber } from '@/lib/phoneNumber';
import { mac, macMatches } from './secrets';
import { audit, auditedTransaction, auditOrThrow } from './audit';
import { kvGet, kvSet } from './kv';
import { logEvent as logEvent_ } from './log';
import { issuePayLink, payPathOf } from './bankPay';
import { claimDeal, dealForOrder } from './photoDeals';
import { classifyOrder, creditInFils, creditOutFils, dueOnDeliveryFils, heldFils, saleFils } from '@/lib/orderMoney';
import { waMeLink } from '@/lib/whatsappConfirm';
import { validatePhone } from '@/lib/otpService';
import { DEFAULT_PACKAGING_GRAMS, shipmentWeight } from '@/lib/shipmentWeight';
import { carrierStep, followedByShop } from '@/lib/carrierStatus';

/**
 * Orders, stored on the server. Everything that decides what a customer pays
 * is computed here from the catalogue, never taken from the browser:
 *  - prices come from the product and the chosen bed size;
 *  - stock is reserved in the same transaction (no overselling the last set);
 *  - the phone number is the one proven by an SMS code (a signed token); with Settings →
 *    Phone check "WhatsApp (free)" (the default), the one typed at checkout, confirmed by the
 *    customer's one WhatsApp message afterwards (an order still unconfirmed after the set hours
 *    is cancelled, its pieces back on sale), and with caps per phone, per connection and in
 *    total (no code costs an attacker anything now); for a card order, the one the card
 *    holder gave (paying is the proof; the order waits for Stripe's word before it counts,
 *    and "Confirm on WhatsApp" still applies);
 *  - one checkout attempt (idempotency key) creates at most one order.
 * A bank-transfer order gets a private page (src/lib/server/bankPay.ts) where the customer sees
 * the bank details and uploads the transfer screenshot; the account is never on the website.
 */

/** Standard delivery's charge when Settings → Delivery has none (free): kept for older callers. */
export const DELIVERY_FEE = 0;
export const COD_FEE = 0;
const MAX_LINES = 20;
const MAX_QTY = 20;
/** Orders still waiting for confirmation, per phone. */
export const MAX_OPEN_PER_PHONE = 3;
/** Unpaid card orders hold their pieces until paid or timed out: a few per phone and per connection, a cap overall. */
export const MAX_UNPAID_CARD_PER_PHONE = 2;
export const MAX_UNPAID_CARD_PER_IP = 3;
export const MAX_UNPAID_CARD_TOTAL = 30;
/** A card order whose phone no code proved: a small bag only (it holds pieces before anyone has paid). */
export const MAX_UNVERIFIED_CARD_QTY = 2;
export const MAX_UNVERIFIED_CARD_LINES = 5;
/** An unpaid card order is cancelled (its pieces back on sale) after this long. */
export const CARD_PAYMENT_TTL_MS = 10 * 60 * 1000;
export const CARD_PAYMENT_TTL_MINUTES = CARD_PAYMENT_TTL_MS / 60_000;
/**
 * Settings → Phone check "WhatsApp (free)": orders no code proved and not yet confirmed hold
 * pieces, so they can't pile up: per phone, per connection and across the shop. (Changeable by
 * tests only.)
 */
export const UNCONFIRMED_LIMITS = {
  perPhone: 2,
  // Many strangers on mobile data share one address (du and Etisalat put customers behind shared
  // addresses), so this is roomy: a fifth of the shop cap. Each phone still has its own cap of 2,
  // each order a small bag, and each size at most half its pieces held.
  perIp: 12,
  shop: 60,
  /** No TRUST_PROXY (the shop can't tell customers apart, so no per-connection cap): stricter. */
  shopNoProxy: 15,
  /** The owner is alerted when this share of the shop cap is reached. */
  nearShare: 0.8,
  /** Of one product's size, at most this share of its pieces is held by orders not yet confirmed (at least sizeMin). */
  sizeShare: 0.5,
  sizeMin: 2,
};
/** The shop-wide cap on unconfirmed orders that applies with this connection's address known or not. */
export function unconfirmedShopCap(ipKnown = process.env.TRUST_PROXY === '1'): number {
  return ipKnown ? UNCONFIRMED_LIMITS.shop : UNCONFIRMED_LIMITS.shopNoProxy;
}
/** An order no code proved and not yet confirmed (on WhatsApp or by phone call), still waiting. */
const UNCONFIRMED_OPEN =
  "status = 'pending_confirmation' AND phone_check <> 'confirmed' AND COALESCE(json_extract(data, '$.customer.phoneVerified'), 0) = 0 AND card_state NOT IN ('paid', 'refund_pending', 'refunded')";

const ORDER_SOURCES = ['instagram', 'whatsapp', 'facebook', 'tiktok', 'google', 'email', 'direct', 'other'];
const EMIRATES: Emirate[] = ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Ras Al Khaimah', 'Fujairah', 'Umm Al Quwain'];
export const ORDER_STATUSES: OrderStatus[] = ['pending_payment', 'pending_confirmation', 'confirmed', 'dispatched', 'out_for_delivery', 'delivered', 'cancelled'];
const PAYMENT_STATUSES: Order['paymentStatus'][] = ['pending', 'receipt_uploaded', 'verified', 'cod_pending', 'paid'];

type Obj = Record<string, unknown>;

function text(v: unknown, field: string, max: number, { required = false } = {}): string {
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${field} is required.`, {}, { code: 'field_required', field });
    return '';
  }
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text.`, {}, { code: 'field_text', field });
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (required && !s) throw new HttpError(400, `${field} is required.`, {}, { code: 'field_required', field });
  if (s.length > max) throw new HttpError(400, `${field} is too long.`, {}, { code: 'field_too_long', field });
  return s;
}

const fils = (aed: number) => Math.round(aed * 100);
const aed = (f: number) => f / 100;

/**
 * One plain address (name@domain.tld): no spaces or control characters, and no ',' or ';' (which a
 * mail server would read as a second recipient), quotes, brackets or backslashes.
 */
export function isCustomerEmail(email: string): boolean {
  return /^(?=[^]{3,254}$)[^\s\p{C}@<>",;()[\]\\]+@[^\s\p{C}@<>",;()[\]\\]+\.[^\s\p{C}@<>",;()[\]\\]+$/u.test(email);
}

function newOrderId(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const random = Array.from(crypto.randomBytes(6), (b) => alphabet[b % alphabet.length]).join('');
  return `BUH-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${random}`;
}

function receiptsDir(): string {
  const dir = path.join(dataDir(), 'receipts');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

interface Row {
  data: string;
  wa_code: string | null;
  phone_check: string;
  wa_hold: number;
  wa_opened_at: string | null;
  phone_checked_at: string | null;
  phone_checked_by: string | null;
  card_state: string;
  payment_ref: string | null;
  paid_fils: number | null;
  paid_at: string | null;
  card_label: string | null;
  refund_ref: string | null;
  refunded_at: string | null;
  card_livemode: number | null;
  refunded_fils: number | null;
  refund_outside_at: string | null;
  needs_attention: string | null;
  id: string;
  status: string;
  payment_status: string;
  pay_nonce: string | null;
  pay_expires_at: string | null;
  bank_state: string;
  transfer_uploads: number;
  transfer_uploaded_at: string | null;
  bank_emailed_at: string | null;
  bank_checked_at: string | null;
  bank_checked_by: string | null;
  phone_check_method: string | null;
  wa_cancel_at: string | null;
  wa_unopened_cancel_at: string | null;
}
/**
 * The order's JSON, the WhatsApp confirmation (migration 8), the card payment (migration 9) and the
 * bank transfer (migration 10), in their own columns.
 */
const COLUMNS =
  'data, wa_code, phone_check, wa_hold, wa_opened_at, phone_checked_at, phone_checked_by, card_state, payment_ref, paid_fils, paid_at, card_label, refund_ref, refunded_at, card_livemode, refunded_fils, refund_outside_at, needs_attention, ' +
  'id, status, payment_status, pay_nonce, pay_expires_at, bank_state, transfer_uploads, transfer_uploaded_at, bank_emailed_at, bank_checked_at, bank_checked_by, ' +
  'phone_check_method, wa_cancel_at, wa_unopened_cancel_at';
const ATTENTION_KINDS: OrderAttention['kind'][] = ['refund_failed', 'booked_after_cancel', 'refund_outside_stripe', 'card_unreachable', 'call_customer', 'bank_unconfirmed', 'card_dispute', 'paid_after_cancel', 'carrier_problem'];
const CARD_STATES: CardState[] = ['pending', 'failed', 'paid', 'refund_pending', 'refunded', 'canceled'];
const BANK_STATES: BankState[] = ['awaiting', 'uploaded', 'not_received', 'paid'];

/** Migration 10's rule for a bank-transfer order from before it: paid, a screenshot to check, or waiting. */
function legacyBankState(paymentStatus: string): BankState {
  return paymentStatus === 'verified' || paymentStatus === 'paid' ? 'paid' : paymentStatus === 'receipt_uploaded' ? 'uploaded' : 'awaiting';
}

/**
 * Bank-transfer orders an older version wrote after migration 10 ran (during an update's overlap,
 * or after a rollback) still say bank_state 'none': give them their state, as migration 10 did.
 * Data only and idempotent (it only touches rows still at 'none'); run at start-up and every minute.
 */
export function normalizeBankStates(): number {
  return getDb()
    .prepare(
      `UPDATE orders SET bank_state = CASE
          WHEN payment_status IN ('verified', 'paid') THEN 'paid'
          WHEN payment_status = 'receipt_uploaded' THEN 'uploaded'
          ELSE 'awaiting' END,
        transfer_uploads = CASE WHEN json_extract(data, '$.paymentReceiptUrl') IS NOT NULL THEN 1 ELSE 0 END
        WHERE payment_method = 'bank_transfer' AND bank_state = 'none'`
    )
    .run().changes;
}

function fromRow(r: Row): Order {
  const order = JSON.parse(r.data) as Order;
  // The private tracking link (worked out from the key, never stored).
  order.trackPath = trackPath(order.id);
  const trackUrl = customerLink(order.trackPath);
  if (trackUrl) order.trackUrl = trackUrl;
  else delete order.trackUrl;
  delete order.whatsappCheck;
  delete order.card;
  delete order.bankTransfer;
  delete order.attention;
  // Written by an older version (during an update, or after a rollback) after migration 10 ran:
  // bank_state is still 'none', so it is worked out like migration 10 did (normalizeBankStates()
  // then saves it).
  const legacy = order.paymentMethod === 'bank_transfer' && r.bank_state === 'none';
  const bankState = legacy ? legacyBankState(r.payment_status) : r.bank_state;
  if (order.paymentMethod === 'bank_transfer' && BANK_STATES.includes(bankState as BankState)) {
    const paid = bankState === 'paid' || r.payment_status === 'verified' || r.payment_status === 'paid';
    const payPath = payPathOf(r);
    const payUrl = payPath ? customerLink(payPath) : undefined;
    order.bankTransfer = {
      state: paid ? 'paid' : (bankState as BankState),
      uploads: legacy ? (order.paymentReceiptUrl ? 1 : 0) : r.transfer_uploads,
      ...(r.transfer_uploaded_at ? { uploadedAt: r.transfer_uploaded_at } : {}),
      ...(r.bank_emailed_at ? { emailedAt: r.bank_emailed_at } : {}),
      ...(r.bank_checked_at ? { checkedAt: r.bank_checked_at } : {}),
      ...(r.bank_checked_by ? { checkedBy: r.bank_checked_by } : {}),
      ...(payPath ? { payPath } : {}),
      ...(payUrl ? { payUrl } : {}),
    };
  }
  if (CARD_STATES.includes(r.card_state as CardState)) {
    order.card = {
      state: r.card_state as CardState,
      ...(r.payment_ref ? { ref: r.payment_ref } : {}),
      ...(r.card_label ? { label: r.card_label } : {}),
      ...(r.paid_at ? { paidAt: r.paid_at } : {}),
      ...(r.paid_fils !== null ? { paidAmount: aed(r.paid_fils) } : {}),
      ...(r.refund_ref ? { refundRef: r.refund_ref } : {}),
      ...(r.refunded_at ? { refundedAt: r.refunded_at } : {}),
      ...(r.refunded_fils ? { refundedAmount: aed(r.refunded_fils) } : {}),
      ...(r.card_livemode !== null ? { mode: r.card_livemode === 1 ? ('live' as const) : ('test' as const) } : {}),
      ...(r.refund_outside_at ? { refundOutsideAt: r.refund_outside_at } : {}),
    };
  }
  if (r.needs_attention) {
    try {
      const a = JSON.parse(r.needs_attention) as OrderAttention;
      if (ATTENTION_KINDS.includes(a.kind) && typeof a.text === 'string') order.attention = { kind: a.kind, text: a.text, at: String(a.at) };
    } catch {
      // unreadable: ignored
    }
  }
  if (r.wa_code && (r.phone_check === 'awaiting' || r.phone_check === 'confirmed' || r.phone_check === 'mismatch')) {
    // A bank transfer is never auto-cancelled (its private page lasts 14 days): no deadline is shown.
    const cancels = r.phone_check !== 'confirmed' && order.paymentMethod !== 'bank_transfer';
    order.whatsappCheck = {
      status: r.phone_check,
      code: r.wa_code,
      hold: r.wa_hold === 1,
      ...(r.wa_opened_at ? { openedAt: r.wa_opened_at } : {}),
      ...(r.phone_checked_at ? { checkedAt: r.phone_checked_at } : {}),
      ...(r.phone_checked_by ? { checkedBy: r.phone_checked_by } : {}),
      ...(r.phone_check === 'confirmed' ? { method: r.phone_check_method === 'call' ? ('call' as const) : ('whatsapp' as const) } : {}),
      ...(r.wa_cancel_at && cancels ? { cancelAt: r.wa_cancel_at } : {}),
      ...(r.wa_unopened_cancel_at && cancels && !r.wa_opened_at ? { openBy: r.wa_unopened_cancel_at } : {}),
    };
  }
  return order;
}
const parse = (r: Row | undefined): Order | undefined => (r ? fromRow(r) : undefined);

export function getOrder(id: string): Order | undefined {
  return parse(getDb().prepare(`SELECT ${COLUMNS} FROM orders WHERE id = ?`).get(id) as Row | undefined);
}

export function listOrders({ limit = 500, status }: { limit?: number; status?: string } = {}): Order[] {
  const n = Math.min(Math.max(1, Math.floor(limit)), 2000);
  const rows = status
    ? (getDb().prepare(`SELECT ${COLUMNS} FROM orders WHERE status = ? ORDER BY created_at DESC LIMIT ?`).all(status, n) as Row[])
    : (getDb().prepare(`SELECT ${COLUMNS} FROM orders ORDER BY created_at DESC LIMIT ?`).all(n) as Row[]);
  return rows.map(fromRow);
}

/** Every order, newest first, for backups and the customer list (no cap). */
export function allOrders(): Order[] {
  const out: Order[] = [];
  for (const r of getDb().prepare(`SELECT ${COLUMNS} FROM orders ORDER BY created_at DESC`).iterate() as IterableIterator<Row>) {
    out.push(fromRow(r));
  }
  return out;
}

// ── The Admin Hub's lists (review finding 1: orders past the newest 500 vanished) ───────────────

const FINISHED = "status IN ('delivered', 'cancelled')";
/**
 * Orders the owner still has something to do on: not delivered and not cancelled, or flagged for
 * the owner, or delivered with a transfer screenshot or a WhatsApp confirmation still to check.
 */
const HUB_OPEN = `(status NOT IN ('delivered', 'cancelled') OR needs_attention IS NOT NULL OR (status = 'delivered' AND (bank_state = 'uploaded' OR phone_check IN ('awaiting', 'mismatch'))))`;
const NEWEST = 'ORDER BY created_at DESC, id DESC';

/** Where a page of orders ended ("created_at|id"), for the next page. */
const cursorOf = (r: Pick<Row, 'id'> & { created_at: string }) => `${r.created_at}|${r.id}`;
function parseCursor(before: string | undefined): { at: string; id: string } | null {
  if (!before) return null;
  const cut = before.lastIndexOf('|');
  const at = before.slice(0, cut);
  const id = before.slice(cut + 1);
  if (cut < 1 || !/^\d{4}-\d{2}-\d{2}T[\d:.]{8,12}Z$/.test(at) || !/^[A-Za-z0-9-]{1,40}$/.test(id)) throw new HttpError(400, 'That page of orders is not known. Please search again.');
  return { at, id };
}
const likeText = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * The orders the hub keeps in step: EVERY open order (however many orders the shop has), the
 * newest finished ones, and finished ones changed in the last day (so an old order just delivered
 * or cancelled stays in view). `older` is where the finished ones continue (searchOrders), or
 * null when the hub has them all.
 */
export function listHubOrders({ recent = 200, now = Date.now() }: { recent?: number; now?: number } = {}): { orders: Order[]; older: string | null } {
  const n = Math.min(Math.max(1, Math.floor(recent)), 1000);
  type R = Row & { created_at: string };
  const db = getDb();
  const open = db.prepare(`SELECT ${COLUMNS}, created_at FROM orders WHERE ${HUB_OPEN} ${NEWEST}`).all() as R[];
  const finished = db.prepare(`SELECT ${COLUMNS}, created_at FROM orders WHERE ${FINISHED} ${NEWEST} LIMIT ?`).all(n + 1) as R[];
  const older = finished.length > n ? cursorOf(finished[n - 1]) : null;
  const touched = db
    .prepare(`SELECT ${COLUMNS}, created_at FROM orders WHERE ${FINISHED} AND updated_at > ? ORDER BY updated_at DESC LIMIT 100`)
    .all(new Date(now - 86_400_000).toISOString()) as R[];
  const rows = new Map<string, R>();
  for (const r of [...open, ...finished.slice(0, n), ...touched]) rows.set(r.id, r);
  const sorted = [...rows.values()].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  return { orders: sorted.map(fromRow), older };
}

export interface OrderSearch {
  /** Order number, customer name or phone (src/lib/hubToday.ts orderSearchTerms). */
  q?: string;
  /** One status, or 'finished' (delivered or cancelled). */
  status?: string;
  kind?: 'card' | 'photo';
  /** The `next` of the page before. */
  before?: string;
  limit?: number;
}

/** Any order, however old: a page of matches, newest first, and where the next page starts (null: no more). */
export function searchOrders({ q = '', status, kind, before, limit = 30 }: OrderSearch = {}): { orders: Order[]; next: string | null } {
  const n = Math.min(Math.max(1, Math.floor(limit) || 30), 100);
  const where: string[] = [];
  const args: unknown[] = [];
  if (status === 'finished') where.push(FINISHED);
  else if (status) {
    if (!ORDER_STATUSES.includes(status as OrderStatus)) throw new HttpError(400, 'That order status is not known.');
    where.push('status = ?');
    args.push(status);
  }
  if (kind === 'card') where.push("payment_method = 'online_card'");
  else if (kind === 'photo') where.push("json_extract(data, '$.photoOrder') IS NOT NULL");
  else if (kind) throw new HttpError(400, 'That kind of order is not known.');
  const terms = orderSearchTerms(q);
  if (q.trim() && !terms) throw new HttpError(400, 'Type at least two letters or digits to search.');
  if (terms) {
    const match = ["id LIKE ? ESCAPE '\\'", "json_extract(data, '$.customer.fullName') LIKE ? ESCAPE '\\'"];
    args.push(likeText(terms.text), likeText(terms.text));
    if (terms.phone) {
      match.push("phone LIKE ? ESCAPE '\\'");
      args.push(likeText(terms.phone));
    }
    where.push(`(${match.join(' OR ')})`);
  }
  const from = parseCursor(before);
  if (from) {
    where.push('(created_at < ? OR (created_at = ? AND id < ?))');
    args.push(from.at, from.at, from.id);
  }
  const rows = getDb()
    .prepare(`SELECT ${COLUMNS}, created_at FROM orders ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${NEWEST} LIMIT ?`)
    .all(...args, n + 1) as Array<Row & { created_at: string }>;
  return { orders: rows.slice(0, n).map(fromRow), next: rows.length > n ? cursorOf(rows[n - 1]) : null };
}

// ── Orders by month ──────────────────────────────────────────────────────────

/** One order in the month's list: what a quick look needs, nothing private beyond the hub's own list. */
export interface MonthRow {
  id: string;
  /** The UAE day it was placed (or sold, for a past order). */
  date: string;
  name: string;
  phone: string;
  emirate: string;
  /** "2 × King bedsheet set" or "3 items (5 pieces)". */
  items: string;
  totalFils: number;
  /** What it adds to sales (0 when cancelled; less card refunds). */
  saleFils: number;
  paidWith: string;
  paid: boolean;
  status: OrderStatus;
  deliveredOn: string;
  carrier: string;
  awb: string;
  /** Brought in from a sheet (Money → Past orders). */
  past: boolean;
}
export interface MonthView {
  month: string;
  /** Every month that has orders, newest first. */
  months: Array<{ month: string; orders: number }>;
  rows: MonthRow[];
  totals: { orders: number; delivered: number; onTheWay: number; waiting: number; cancelled: number; salesFils: number; deliveredFils: number; pieces: number };
}

const PAID_WITH: Record<string, string> = { cod: 'Cash on delivery', bank_transfer: 'Bank transfer', online_card: 'Card' };
/** A month's first moment in the UAE (UTC+4, no daylight saving) as the stored UTC text. */
const monthStart = (month: string) => new Date(`${month}-01T00:00:00+04:00`).toISOString();
const nextMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/**
 * Orders → By month: every order placed in one UAE month (newest first) with the month's totals,
 * and the months that have orders. Sales are counted as everywhere else (saleFils: a cancelled
 * order adds nothing). Reads only.
 */
export function ordersOfMonth(month?: string): MonthView {
  if (month !== undefined && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < '2015-01' || month > '2100-12')) throw new HttpError(400, 'Choose a month.');
  const months = getDb()
    .prepare("SELECT substr(datetime(created_at, '+4 hours'), 1, 7) AS month, COUNT(*) AS orders FROM orders GROUP BY 1 ORDER BY 1 DESC LIMIT 240")
    .all() as Array<{ month: string; orders: number }>;
  const chosen = month ?? months[0]?.month ?? uaeDate(Date.now()).slice(0, 7);
  const list = (getDb().prepare(`SELECT ${COLUMNS} FROM orders WHERE created_at >= ? AND created_at < ? ${NEWEST} LIMIT 5000`).all(monthStart(chosen), monthStart(nextMonth(chosen))) as Row[]).map(fromRow);
  const totals = { orders: 0, delivered: 0, onTheWay: 0, waiting: 0, cancelled: 0, salesFils: 0, deliveredFils: 0, pieces: 0 };
  const rows = list.map((o): MonthRow => {
    const pieces = o.items.reduce((n, i) => n + i.quantity, 0);
    const sale = saleFils(o);
    totals.orders++;
    totals.salesFils += sale;
    if (o.status === 'delivered') {
      totals.delivered++;
      totals.deliveredFils += sale;
    } else if (o.status === 'cancelled') totals.cancelled++;
    else if (o.status === 'pending_confirmation' || o.status === 'pending_payment') totals.waiting++;
    else totals.onTheWay++;
    if (o.status !== 'cancelled') totals.pieces += pieces;
    const c = o.courier;
    const real = Boolean(c.awbNumber) && !c.simulated;
    return {
      id: o.id,
      date: uaeDate(Date.parse(o.createdAt) || Date.now()),
      name: o.customer.fullName,
      phone: o.customer.phone,
      emirate: o.customer.emirate,
      items: o.items.length === 1 ? `${o.items[0].quantity} × ${o.items[0].title}` : `${o.items.length} items (${pieces} pieces)`,
      totalFils: fils(o.total),
      saleFils: sale,
      paidWith: o.bulk ? ({ cash: 'Cash', bank_transfer: 'Bank transfer', card: 'Card', cheque: 'Cheque', unpaid: 'Not paid yet' } as Record<string, string>)[o.bulk.paidWith] ?? '' : PAID_WITH[o.paymentMethod] ?? '',
      paid: classifyOrder(o).paid,
      status: o.status,
      deliveredOn: o.status === 'delivered' ? uaeDate(Date.parse(o.handedOver?.at ?? c.deliveredAt ?? '') || Date.parse(o.createdAt) || Date.now()) : '',
      carrier: o.handedOver ? 'By hand' : real ? (c.provider === 'jeebly' ? 'Jeebly' : c.provider === 'echo' ? 'Eco Express' : c.carrierName || 'Courier') : '',
      awb: real ? c.awbNumber : '',
      past: Boolean(o.imported),
    };
  });
  return { month: chosen, months, rows, totals };
}

let totalsCache: { key: string; at: number; totals: HubTotals } | undefined;
/**
 * The hub's header, badges, to-dos and money highlights, counted over every order (the hub's own
 * list is only the open orders and the newest finished ones). Worked out again only when an order
 * changed (the live counter, shared by both running copies during an update), the UAE day turned,
 * or five minutes passed.
 */
export function hubTotals(now = Date.now()): HubTotals {
  const key = `${versions().orders}|${dubaiToday(now)}`;
  if (totalsCache && totalsCache.key === key && now - totalsCache.at < 300_000 && now >= totalsCache.at) return totalsCache.totals;
  const rows = getDb().prepare(`SELECT ${COLUMNS} FROM orders`).iterate() as IterableIterator<Row>;
  const totals = hubTotalsOf(
    (function* () {
      for (const r of rows) yield fromRow(r);
    })(),
    now
  );
  totalsCache = { key, at: now, totals };
  return totals;
}

function writeOrder(order: Order, idempotencyKey?: string) {
  // The WhatsApp confirmation, the card payment, the bank transfer and the owner's notes live in their own columns, never in the JSON.
  const { whatsappCheck: _check, card: _card, bankTransfer: _bank, attention: _attention, trackPath: _track, trackUrl: _trackUrl, ...stored } = order;
  void _track;
  void _trackUrl;
  void _check;
  void _card;
  void _bank;
  void _attention;
  getDb()
    .prepare(
      `INSERT INTO orders (id, created_at, updated_at, phone, status, payment_method, payment_status, total_fils, idempotency_key, data)
       VALUES (@id, @created, @updated, @phone, @status, @method, @paymentStatus, @total, @key, @data)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, status = excluded.status,
         payment_status = excluded.payment_status, data = excluded.data`
    )
    .run({
      id: order.id,
      created: order.createdAt,
      updated: new Date().toISOString(),
      phone: order.customer.phone,
      status: order.status,
      method: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      total: fils(order.total),
      key: idempotencyKey ?? null,
      data: JSON.stringify(stored),
    });
  // UAE VAT (only orders with a VAT breakdown): the tax invoice once due, credit notes after a cancel.
  syncVatDocumentsQuietly(order.id);
  bump('orders'); // the admin hub shows it straight away
}

function logEvent(orderId: string, actor: string, event: string, detail?: unknown) {
  getDb()
    .prepare('INSERT INTO order_events (order_id, at, actor, event, detail) VALUES (?, ?, ?, ?, ?)')
    .run(orderId, new Date().toISOString(), actor, event, detail === undefined ? null : JSON.stringify(detail));
}

export function orderEvents(orderId: string) {
  return (getDb().prepare('SELECT at, actor, event, detail FROM order_events WHERE order_id = ? ORDER BY id').all(orderId) as Array<{
    at: string;
    actor: string;
    event: string;
    detail: string | null;
  }>).map((e) => ({ ...e, detail: e.detail ? JSON.parse(e.detail) : null }));
}

// ── Placing an order (public) ───────────────────────────────────────────────

/** VAT added on top at checkout (prices excluding VAT); 0 when prices include it. */
function recordableVat(baseFils: number, plan: { rateBp: number; inclusive: boolean }): number {
  return plan.inclusive ? 0 : vatOnTopFils(baseFils, plan.rateBp / 100);
}

/**
 * The customer's private address for their order's receipt (or tax invoice, with VAT on):
 * /invoice/<order>.<mac>, made from the server's key (never stored), so only someone given it opens it.
 */
export function documentPath(orderId: string): string {
  return `/invoice/${orderId}.${mac('order-document', orderId)}`;
}

/**
 * The customer's private tracking page for an order: /track/<order>.<mac>, made from the server's
 * key (never stored), so the link the shop sends on WhatsApp opens that order's tracking without the
 * phone number, any time. It shows what Track Order shows (first name, area, pieces, the courier's
 * tracking), never the full address or phone.
 */
export const TRACK_ROUTE = '/track';
export function trackPath(orderId: string): string {
  return `${TRACK_ROUTE}/${orderId}.${mac('order-track', orderId)}`;
}

/** The order a tracking token opens (its mac checked in constant time), or null. */
export function openTrackOrderId(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const m = /^(BUH-[A-Z0-9-]{4,40})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m || !macMatches('order-track', m[1], m[2])) return null;
  return getOrder(m[1]) ? m[1] : null;
}

export interface PlaceOrderResult {
  order: Order;
  created: boolean;
}

/** Where the order came from: the connection's address, when the server can know it (TRUST_PROXY). */
export interface PlaceOrderContext {
  ip?: string | null;
}

/** Is this request the one that made the order (same way of paying, same kind, same lines)? */
function sameCheckout(order: Order, body: Obj, paymentMethod: string): boolean {
  if (order.paymentMethod !== paymentMethod) return false;
  if (Boolean(order.photoOrder?.dealId) !== (body.deal !== undefined)) return false;
  if (Boolean(order.photoOrder && !order.photoOrder.dealId) !== (body.photo !== undefined)) return false;
  if (order.photoOrder) return true;
  // Pieces per product and size on both sides (the same size may come on two lines).
  const sum = (rows: Array<{ productId?: unknown; profileId?: unknown; quantity?: unknown }>) => {
    const m = new Map<string, number>();
    for (const r of rows) {
      const k = `${String(r.productId)}|${String(r.profileId)}`;
      m.set(k, (m.get(k) ?? 0) + (typeof r.quantity === 'number' ? r.quantity : NaN));
    }
    return [...m].map(([k, q]) => `${k}|${q}`).sort().join(',');
  };
  const asked = (Array.isArray(body.items) ? (body.items as unknown[]) : []).map((raw) => (raw && typeof raw === 'object' ? raw : {}) as Obj);
  return sum(asked) === sum(order.items.filter((i) => i.productId));
}

export function placeOrder(input: unknown, context: PlaceOrderContext = {}): PlaceOrderResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Order must be an object.', {}, { code: 'bad_request' });
  const body = input as Obj;

  const paymentMethod = text(body.paymentMethod, 'Payment method', 20, { required: true });
  const card = paymentMethod === 'online_card';
  // "Order from your photo": a piece agreed on WhatsApp (photos, the agreed amount), not from the catalogue.
  // Paid by card, the customer pays the amount they typed (with the card fee); the owner can't change it afterwards.
  // A photo deal (the owner's own link, photoDeals.ts): the owner's pictures and fixed price, the
  // payments the owner allowed; the customer adds the address. Never with the customer's own photos.
  if (body.deal !== undefined && body.photo !== undefined) throw new HttpError(400, 'An order is from a deal link or from your photo, not both.', {}, { code: 'bad_request' });
  // The same checkout sent again (double tap, network retry) is answered with its order further
  // down; looked up here first, because a deal link is closed by its own order and would refuse.
  const idempotencyKey = text(body.idempotencyKey, 'Checkout reference', 64, { required: true });
  if (!/^[A-Za-z0-9-]{16,64}$/.test(idempotencyKey)) throw new HttpError(400, 'Checkout reference is invalid.', {}, { code: 'bad_request' });
  const existing = parse(getDb().prepare(`SELECT ${COLUMNS} FROM orders WHERE idempotency_key = ?`).get(idempotencyKey) as Row | undefined);
  const deal = body.deal === undefined || existing ? null : dealForOrder(body.deal);
  const photo: PhotoInput | null = existing ? null : deal ? { files: deal.files, note: deal.note, pieces: deal.pieces, amountFils: deal.amountFils } : body.photo === undefined ? null : parsePhotoOrder(body.photo);
  if (deal && !deal.payments.includes(paymentMethod as Order['paymentMethod'])) {
    throw new HttpError(400, 'This way of paying is not offered for this order. Please choose another.', {}, { code: 'deal_payment' });
  }
  // Settings → Store & contact: card payment on the /order-by-photo page can be switched off (the customer typed the amount there).
  if (card && photo && !deal && getSettings('store').photoOrdersCard === false) {
    throw new HttpError(400, 'Card payment is not available for orders from a photo. Please choose Cash on Delivery or Bank Transfer.', {}, { code: 'card_unavailable', photo: true });
  }
  if (card && !cardPaymentsReady()) throw new HttpError(400, 'Card payment is not available right now. Please choose Cash on Delivery.', {}, { code: 'card_unavailable' });
  // Settings → Phone check "WhatsApp (free)": no code; the number typed (UAE mobile rules) is
  // confirmed by the customer's WhatsApp message afterwards. "SMS code": with an SMS gateway
  // switched on, a card order proves its phone like any order. Without one, a card order needs no
  // code: the card holder pays before it counts. A code, if given, always wins.
  const whatsappMode = phoneCheckMode() === 'whatsapp';
  const provenPhone = verifyPhoneToken(body.verificationToken);
  const typedPhone = (body.customer as Obj | undefined)?.phone;
  const phone =
    provenPhone ??
    (whatsappMode && typedPhone !== undefined
      ? validatePhone(typedPhone)
      : card && !phoneCodesOn() && body.verificationToken === undefined
        ? validatePhone(typedPhone)
        : null);
  if (!phone) throw new HttpError(401, 'Please verify your UAE mobile number again (the code check has expired).', {}, { code: 'phone_check_expired' });
  // No code proved it: the WhatsApp message (or the owner's call) will.
  const unproven = !provenPhone;

  if (existing) {
    // The same checkout sent twice (double tap, network retry): same order back. Never for a
    // different request (another way of paying, other items): that would show "Thank you" for an
    // order the customer did not ask for; checkout sends it again as a new one.
    if (existing.customer.phone !== phone) throw new HttpError(409, 'This checkout reference was already used.', {}, { code: 'checkout_reference_used' });
    if (!sameCheckout(existing, body, paymentMethod)) {
      throw new HttpError(409, 'Your order changed since the first try. Please confirm again.', {}, { code: 'checkout_changed' });
    }
    return { order: existing, created: false };
  }

  const c = (body.customer && typeof body.customer === 'object' ? body.customer : {}) as Obj;
  const emirate = text(c.emirate, 'Emirate', 40, { required: true });
  if (!EMIRATES.includes(emirate as Emirate)) throw new HttpError(400, 'Please choose one of the seven Emirates.', {}, { code: 'bad_emirate' });
  const email = text(c.email, 'Email', 254);
  if (email && !isCustomerEmail(email)) throw new HttpError(400, 'Please check the email address.', {}, { code: 'bad_email' });
  const gps = c.gpsCoordinates && typeof c.gpsCoordinates === 'object' ? (c.gpsCoordinates as Obj) : null;
  const lat = gps && typeof gps.lat === 'number' && Number.isFinite(gps.lat) && Math.abs(gps.lat) <= 90 ? gps.lat : undefined;
  const lng = gps && typeof gps.lng === 'number' && Number.isFinite(gps.lng) && Math.abs(gps.lng) <= 180 ? gps.lng : undefined;
  const customer: Order['customer'] = {
    fullName: text(c.fullName, 'Full name', 120, { required: true }),
    phone,
    email: email || undefined,
    emirate: emirate as Emirate,
    area: text(c.area, 'Area', 120, { required: true }),
    streetAddress: text(c.streetAddress, 'Street address', 200, { required: true }),
    buildingVilla: text(c.buildingVilla, 'Building / villa', 120, { required: true }),
    flatVillaNo: text(c.flatVillaNo, 'Flat / villa number', 40, { required: true }),
    landmark: text(c.landmark, 'Landmark', 200) || undefined,
    gpsCoordinates: lat !== undefined && lng !== undefined ? { lat, lng } : undefined,
    // Proven by an SMS code; a card order without one is proven by its payment instead.
    phoneVerified: Boolean(provenPhone),
  };

  // Where we deliver comes from the address, never the GPS reading (often a network location far away).
  const delivery = deliveryCheck({ emirate, area: customer.area }, getSettings('delivery'));
  if (!delivery.serviceable) throw new HttpError(400, delivery.message, {}, { code: 'not_delivered', area: delivery.where.area, emirate: delivery.where.emirate });
  const deliveryOption = body.deliveryOption === 'same_day' ? 'same_day' : 'standard';
  // A deal's price is fixed, delivery included: same day is not offered on it.
  if (deal && deliveryOption === 'same_day') throw new HttpError(400, 'This order’s price includes standard delivery; same-day delivery is not offered for it.', {}, { code: 'same_day_unavailable', reason: 'deal' });
  if (deliveryOption === 'same_day' && !delivery.sameDay.available) {
    throw new HttpError(409, delivery.sameDay.reason || 'Same-day delivery is not available for this order. Choose standard delivery.', {}, { code: 'same_day_unavailable', reason: delivery.sameDay.reasonCode ?? 'off', emirates: getSettings('delivery').sameDayEmirates, cutoff: delivery.sameDay.cutoff });
  }
  // Settings → Delivery's charges, worked out here (never the browser's).
  // An order from a photo: the amount agreed includes standard delivery (same day, chosen at checkout, is extra).
  const deliveryFils = deliveryOption === 'same_day' ? fils(delivery.sameDay.fee) : photo ? 0 : fils(delivery.standard.fee);

  if (paymentMethod !== 'cod' && paymentMethod !== 'bank_transfer' && !card) throw new HttpError(400, 'Choose Cash on Delivery, Bank Transfer or Card.', {}, { code: 'bad_payment' });
  // Settings → Payments → Bank transfer: our details sent automatically, or asked for on WhatsApp.
  const bankMode = paymentMethod === 'bank_transfer' ? bankTransferMode() : null;
  if (paymentMethod === 'bank_transfer' && !bankMode) {
    throw new HttpError(400, 'Bank transfer is not available right now. Please choose Cash on Delivery.', {}, { code: 'bank_unavailable' });
  }
  // Settings → Payments "Card payment fee (%)": card orders only, worked out here (never the browser's).
  const feePercent = card ? cardFeePercent() : 0;
  const bankRef = text(body.bankTransferRef, 'Transfer reference', 60);
  // Where the customer came from: an allow-listed label only (for the owner's records).
  const src = body.source && typeof body.source === 'object' ? (body.source as Obj) : null;
  const source =
    src && typeof src.source === 'string' && ORDER_SOURCES.includes(src.source)
      ? { source: src.source, ...(typeof src.campaign === 'string' && src.campaign ? { campaign: src.campaign.replace(/[^\w -]/g, '').slice(0, 60) } : {}) }
      : undefined;
  const expectedTotalFils =
    body.expectedTotal === undefined ? null : typeof body.expectedTotal === 'number' && Number.isFinite(body.expectedTotal) ? fils(body.expectedTotal) : -1;
  let receipt = body.receipt && paymentMethod === 'bank_transfer' ? parseReceiptDataUrl(body.receipt) : null;
  if (receipt) {
    // No room for it: the order still goes through, and the customer uploads (or sends) it later.
    const room = receiptRoomProblem(receipt.bytes.length);
    if (room) {
      noteNoRoom('(checkout)', room);
      receipt = null;
    }
  }

  if (photo) {
    if (body.items !== undefined && !(Array.isArray(body.items) && body.items.length === 0)) throw new HttpError(400, 'An order from your photo has no bag items.', {}, { code: 'bad_request' });
    body.items = [];
  } else if (!Array.isArray(body.items) || body.items.length === 0) throw new HttpError(400, 'Your bag is empty.', {}, { code: 'bag_empty' });
  if (!Array.isArray(body.items)) throw new HttpError(400, 'Your bag is empty.', {}, { code: 'bag_empty' });
  if (body.items.length > MAX_LINES) throw new HttpError(400, `At most ${MAX_LINES} lines per order.`, {}, { code: 'bag_lines_limit', max: MAX_LINES });
  // No code proved this phone: the order holds pieces before anyone has paid or confirmed (a card
  // order until it is paid, any other until the WhatsApp message or the owner's call), so a small
  // bag only.
  const smallBag = !provenPhone;
  const bagLimit = (what: string, limit: 'lines' | 'each', max: number) =>
    card
      ? new HttpError(400, `Paying by card, at most ${what} per order. For more, place a second order, or choose Cash on Delivery.`, {}, { code: 'card_bag_limit', limit, max })
      : new HttpError(400, `At most ${what} per order until we have confirmed your number. For more, please message us on WhatsApp.`, {}, { code: 'unconfirmed_bag_limit', limit, max });
  if (smallBag && body.items.length > MAX_UNVERIFIED_CARD_LINES) throw bagLimit(`${MAX_UNVERIFIED_CARD_LINES} different items`, 'lines', MAX_UNVERIFIED_CARD_LINES);
  const lines = body.items.map((raw, i) => {
    const it = (raw && typeof raw === 'object' ? raw : {}) as Obj;
    const quantity = it.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY) {
      throw new HttpError(400, `Line ${i + 1}: quantity must be 1 to ${MAX_QTY}.`, {}, { code: 'bad_quantity', line: i + 1, max: MAX_QTY });
    }
    return {
      productId: text(it.productId, `Line ${i + 1} product`, 80, { required: true }),
      profileId: text(it.profileId, `Line ${i + 1} size`, 20, { required: true }),
      color: text(it.color, `Line ${i + 1} colour`, 40),
      quantity,
    };
  });

  // The per-line cap also holds per product, so a bag can't split 100 units over five lines.
  const perProduct = new Map<string, number>();
  for (const l of lines) perProduct.set(l.productId, (perProduct.get(l.productId) ?? 0) + l.quantity);
  if ([...perProduct.values()].some((q) => q > MAX_QTY)) throw new HttpError(400, `At most ${MAX_QTY} of one product per order.`, {}, { code: 'product_qty_limit', max: MAX_QTY });
  // Pieces per product and size (the same size may come on two lines).
  const perItem = new Map<string, { productId: string; profileId: string; quantity: number }>();
  for (const l of lines) {
    const k = `${l.productId}|${l.profileId}`;
    perItem.set(k, { productId: l.productId, profileId: l.profileId, quantity: (perItem.get(k)?.quantity ?? 0) + l.quantity });
  }
  if (smallBag && [...perItem.values()].some((q) => q.quantity > MAX_UNVERIFIED_CARD_QTY)) throw bagLimit(`${MAX_UNVERIFIED_CARD_QTY} of each item`, 'each', MAX_UNVERIFIED_CARD_QTY);
  // The connection's address is kept only as a hash (enough to count, not to know it); in card_ip
  // (migration 9) for every order, for the caps on card orders and on orders not yet confirmed.
  // IPv6: by its /64 (one home or phone gets a whole /64, so a single address is no limit).
  const ipHash = context.ip ? sha256(`card-ip:${connectionKey(context.ip)}`) : null;

  const courierSettings = getSettings('courier');
  const store = getSettings('store');
  // "Confirm on WhatsApp": only with the shop's number set (Settings → Store & contact). With Phone
  // check "WhatsApp (free)" it is how every order is confirmed; otherwise Store & contact's switch.
  const shopNumber = Boolean(waMeLink(store.whatsappNumber, ''));
  const askWhatsApp = shopNumber && ((whatsappMode && unproven) || store.confirmOrdersOnWhatsApp);
  // WhatsApp mode, no code, not a card: cancelled if still not confirmed after the set hours, and
  // sooner if the customer never even opens WhatsApp (a card order is cancelled in 10 minutes if
  // unpaid, and a paid one is trusted). A bank transfer is never cancelled for this (its private
  // page lasts 14 days): at the deadline it is flagged for the owner, its pieces still held.
  const whatsappUnconfirmed = whatsappMode && unproven && !card;
  const phoneCheck = getSettings('phoneCheck');
  const cancelAt = whatsappUnconfirmed && askWhatsApp ? new Date(Date.now() + phoneCheck.unconfirmedCancelHours * 3600_000).toISOString() : null;
  const unopenedAt =
    cancelAt && paymentMethod !== 'bank_transfer' ? new Date(Date.now() + Math.min(phoneCheck.unopenedCancelHours, phoneCheck.unconfirmedCancelHours) * 3600_000).toISOString() : null;
  const shopCap = unconfirmedShopCap(Boolean(ipHash));
  // WhatsApp mode without the shop's number: nothing can confirm the order. Still taken, never
  // treated as verified, and flagged for the owner to call the customer.
  const callCustomer = whatsappMode && unproven && !shopNumber && !card;
  listProducts({ includeHidden: true }); // load (and seed) the catalogue before the transaction
  // A screenshot sent with the order (a checkout page from before this version) is the first upload:
  // written beside its place first (if that fails, no order), moved there once the order is saved.
  const freshReceipt = path.join(receiptsDir(), `checkout-${process.pid}-${crypto.randomBytes(6).toString('hex')}.upload.tmp`);
  if (receipt) fs.writeFileSync(freshReceipt, receipt.bytes, { mode: 0o600 });
  // The photos of an order from a photo: the order's point, so no room means no order (said plainly).
  const freshPhotos = photo ? photo.files.map((f) => ({ ...f, tmp: path.join(receiptsDir(), `photo-${process.pid}-${crypto.randomBytes(6).toString('hex')}.upload.tmp`) })) : [];
  if (photo) {
    const room = receiptRoomProblem(photo.files.reduce((n, f) => n + f.bytes.length, 0));
    if (room) {
      noteNoRoom('(photo order)', room);
      throw new HttpError(507, 'We can’t take the photos right now, sorry. Please send them on WhatsApp instead.', {}, { code: 'no_room' });
    }
    for (const f of freshPhotos) fs.writeFileSync(f.tmp, f.bytes, { mode: 0o600 });
  }
  let order: Order;
  try {
    order = placeInTransaction();
  } catch (err) {
    if (receipt) fs.rmSync(freshReceipt, { force: true });
    for (const f of freshPhotos) fs.rmSync(f.tmp, { force: true });
    // The shop-wide cap refused a customer: the owner is told (outside the rolled-back transaction).
    if (err instanceof HttpError && err.details?.code === 'shop_busy') noteUnconfirmedPressure('refused', shopCap);
    throw err;
  }
  if (whatsappUnconfirmed) noteUnconfirmedPressure('placed', shopCap);
  function placeInTransaction(): Order {
    return inTransaction(() => {
      // One verified phone can't tie up the stock with a pile of unconfirmed orders.
      const open = (getDb().prepare("SELECT COUNT(*) AS n FROM orders WHERE phone = ? AND status = 'pending_confirmation'").get(phone) as { n: number }).n;
      if (open >= MAX_OPEN_PER_PHONE) {
        throw new HttpError(429, `You already have ${open} orders waiting for confirmation. We'll call you shortly, or contact us to add to them.`, {}, { code: 'open_orders_limit', count: open });
      }
      if (whatsappUnconfirmed) {
        // No code cost anything: orders not yet confirmed are capped per phone, per connection and
        // overall (stricter when the shop can't tell connections apart), and can hold only part of
        // any one size's pieces.
        const count = (where: string, ...args: unknown[]) => getDb().prepare(`SELECT COUNT(*) FROM orders WHERE ${UNCONFIRMED_OPEN}${where}`).pluck().get(...args) as number;
        if (count(' AND phone = ?', phone) >= UNCONFIRMED_LIMITS.perPhone) {
          throw new HttpError(429, `You already have ${UNCONFIRMED_LIMITS.perPhone} orders waiting for your WhatsApp confirmation. Please confirm them first (tap “Confirm on WhatsApp”), or contact us.`, {}, { code: 'unconfirmed_limit', scope: 'phone', max: UNCONFIRMED_LIMITS.perPhone });
        }
        if (ipHash && count(' AND card_ip = ?', ipHash) >= UNCONFIRMED_LIMITS.perIp) {
          throw new HttpError(429, 'Several orders from this connection are waiting for their WhatsApp confirmation. Please confirm them first, or contact us.', {}, { code: 'unconfirmed_limit', scope: 'connection' });
        }
        if (count('') >= shopCap) {
          throw new HttpError(429, 'We’re receiving a lot of orders right now, sorry. Please try again in a little while, or message us on WhatsApp.', {}, { code: 'shop_busy' });
        }
        for (const item of perItem.values()) {
          const held = unconfirmedHeld(item.productId, item.profileId);
          const left = (getDb().prepare('SELECT qty FROM product_stock WHERE product_id = ? AND size_id = ?').pluck().get(item.productId, item.profileId) as number | undefined) ?? 0;
          const cap = Math.max(UNCONFIRMED_LIMITS.sizeMin, Math.floor((left + held) * UNCONFIRMED_LIMITS.sizeShare));
          if (held + item.quantity > cap && item.quantity <= left) {
            throw new HttpError(409, 'This piece is very popular right now — please message us on WhatsApp and we’ll reserve it for you.', {}, { code: 'popular_piece' });
          }
        }
      }
      if (card) {
        // Unpaid card orders hold pieces, so they can't pile up: per phone, per connection, and overall.
        const count = (where: string, ...args: unknown[]) => getDb().prepare(`SELECT COUNT(*) AS n FROM orders WHERE card_state IN ('pending', 'failed')${where}`).pluck().get(...args) as number;
        if (count(' AND phone = ?', phone) >= MAX_UNPAID_CARD_PER_PHONE || (ipHash && count(' AND card_ip = ?', ipHash) >= MAX_UNPAID_CARD_PER_IP)) {
          throw new HttpError(429, 'Too many card payments are waiting to be finished. Please finish or close the other checkout, or choose Cash on Delivery.', {}, { code: 'card_unpaid_limit' });
        }
        if (count('') >= MAX_UNPAID_CARD_TOTAL) {
          throw new HttpError(429, 'Card checkout is very busy right now, sorry. Please try again in a few minutes, or choose Cash on Delivery.', {}, { code: 'card_busy' });
        }
      }
      // An order from a photo: one line, the agreed amount, no stock (the piece is not in the catalogue).
      const items: Order['items'] = photo ? [photoLine(photo, Math.max(1, Math.round(Number(courierSettings.photoPieceGrams) || 1000)))] : [];
      for (const line of lines) {
        const product = getProduct(line.productId);
        if (!product || !product.active) throw new HttpError(409, 'An item in your bag is no longer available. Please remove it and try again.', {}, { code: 'item_unavailable' });
        const profile = product.profiles.find((p) => p.id === line.profileId);
        if (!profile) throw new HttpError(409, `${product.title}: that ${product.productType === 'simple' ? 'option' : 'bed size'} is no longer offered.`, {}, { code: 'size_unavailable', productId: product.id, title: product.title, kind: product.productType === 'simple' ? 'option' : 'bed_size' });
        // No colours on the product: none is chosen (a colour sent from an older bag is ignored).
        const color = !product.colors.length ? undefined : line.color && product.colors.some((c2) => c2.name === line.color) ? line.color : product.colors[0]?.name;
        if (product.colors.length && line.color && color !== line.color) throw new HttpError(409, `${product.title}: that colour is no longer offered.`, {}, { code: 'colour_unavailable', productId: product.id, title: product.title });
        // Reserve this size's pieces atomically: fails if another order took the last one.
        const reserved = getDb()
          .prepare('UPDATE product_stock SET qty = qty - ? WHERE product_id = ? AND size_id = ? AND qty >= ? AND EXISTS (SELECT 1 FROM products WHERE id = ? AND active = 1 AND archived = 0)')
          .run(line.quantity, product.id, profile.id, line.quantity, product.id);
        if (reserved.changes !== 1) {
          const left = (getDb().prepare('SELECT qty FROM product_stock WHERE product_id = ? AND size_id = ?').get(product.id, profile.id) as { qty: number } | undefined)?.qty ?? 0;
          throw new HttpError(409, left > 0 ? `${product.title} (${profile.name}): only ${left} left.` : `${product.title} (${profile.name}) has just sold out.`, {}, { code: left > 0 ? 'only_left' : 'sold_out', productId: product.id, title: product.title, size: profile.name, left });
        }
        const unitFils = fils(product.price) + fils(profile.priceDelta || 0);
        items.push({
          productId: product.id,
          title: product.title,
          image: product.aiTransformedImage || product.featuredImage,
          profileId: profile.id,
          profileName: profile.name,
          mattressSize: profile.mattressSize,
          fittedSheet: profile.fittedSheet,
          flatSheet: profile.flatSheet,
          pillowcases: profile.pillowcases,
          color,
          unitPrice: aed(unitFils),
          quantity: line.quantity,
          totalPrice: aed(unitFils * line.quantity),
          // The size's packed weight now (a snapshot: editing the product later does not change this order).
          ...(Number(profile.weightGrams) > 0 ? { weightGrams: Math.round(Number(profile.weightGrams)) } : {}),
          // A simple product's variant (towels, cushions…): its dimensions, as shown when it was bought.
          ...(product.productType === 'simple' ? { productType: 'simple' as const, ...(profile.dimensions ? { dimensions: profile.dimensions } : {}) } : {}),
          // The size's SKU as it was (BUH-…-KING), for packing and the books.
          ...(product.sku ? { sku: shopVariantSku(product, profile.id) } : {}),
        });
      }

      const subtotalFils = items.reduce((s, i) => s + fils(i.totalPrice), 0);
      const codFils = paymentMethod === 'cod' ? fils(COD_FEE) : 0;
      // The card fee: a percent of items + delivery, in whole fils (half up), part of the total Stripe is asked for.
      const cardFeeF = card ? cardFeeFils(subtotalFils + deliveryFils, feePercent) : 0;
      // UAE VAT (Settings → Payments → VAT, off by default): from its effective date. Prices include
      // VAT unless the owner chose otherwise; then 5% of the whole is added on top here.
      const vatPlan = checkoutVat();
      const vatPlanned = vatPlan ? recordableVat(subtotalFils + deliveryFils + codFils + cardFeeF, vatPlan) : 0;
      const totalFils = subtotalFils + deliveryFils + codFils + cardFeeF + vatPlanned;
      // Never charge a total the customer was not shown (a price changed while they were at checkout).
      if (expectedTotalFils !== null && expectedTotalFils !== totalFils) {
        throw new HttpError(409, `Prices have changed since you opened checkout: your total is now AED ${aed(totalFils)}. Please check your bag and confirm again.`, {}, { code: 'price_changed', total: aed(totalFils), ...(card ? { cardFeePercent: feePercent } : {}) });
      }
      const provider = paymentMethod === 'cod' ? courierSettings.autoAssignRules.codCourier : courierSettings.autoAssignRules.prepaidCourier;

      let id = newOrderId();
      while (getOrder(id)) id = newOrderId();
      const now = new Date().toISOString();
      const created: Order = {
        id,
        createdAt: now,
        customer,
        items,
        subtotal: aed(subtotalFils),
        deliveryFee: aed(deliveryFils),
        deliveryOption,
        codFee: aed(codFils),
        ...(cardFeeF ? { cardFee: aed(cardFeeF), cardFeePercent: feePercent } : {}),
        ...(vatPlanned ? { vatAdded: aed(vatPlanned) } : {}),
        discount: 0,
        total: aed(totalFils),
        paymentMethod: paymentMethod as Order['paymentMethod'],
        ...(bankMode === 'ask_whatsapp' ? { bankDetailsBy: 'whatsapp' as const } : {}),
        paymentStatus: paymentMethod === 'cod' ? 'cod_pending' : receipt ? 'receipt_uploaded' : 'pending',
        paymentReceiptUrl: receipt ? `/api/admin/orders/${id}/receipt` : undefined,
        bankTransferRef: bankRef || undefined,
        // A card order counts once Stripe says it is paid (status values every version knows).
        status: card ? 'pending_payment' : 'pending_confirmation',
        courier: {
          provider: provider === 'manual' ? 'jeebly' : provider,
          serviceType: deliveryOption === 'same_day' ? 'Express' : 'Scheduled',
          awbNumber: '',
          trackingUrl: '',
          status: 'Order placed – awaiting confirmation',
          // Same day: collected today (UAE date); otherwise tomorrow.
          pickupDate: uaeDate(Date.now(), deliveryOption === 'same_day' ? 0 : 1),
          // From the sizes' weights and the packaging allowance; 0 (unknown, entered when booking) when a size has none.
          weightKg: Math.min(500, shipmentWeight({ items }, courierSettings.packagingGrams ?? DEFAULT_PACKAGING_GRAMS).kg ?? 0),
          pieces: photo ? photo.pieces : items.reduce((s, i) => s + i.quantity, 0),
          labelGenerated: false,
          codAmountCollected: paymentMethod === 'cod' ? aed(totalFils) : 0,
          serviceability: {
            verified: delivery.serviceable,
            hub: '',
            deliverySpeed: deliveryOption === 'same_day' ? 'Same day' : delivery.days,
            zone: emirate,
            checkedAt: now,
          },
        } as Order['courier'],
        adminNotes: undefined,
        ...(source ? { source } : {}),
        ...(photo
          ? {
              photoOrder: {
                photos: photo.files.length,
                ...(photo.note ? { note: photo.note } : {}),
                pieces: photo.pieces,
                agreedTotal: aed(photo.amountFils),
                // A deal's price is the owner's: confirmed when it was made.
                ...(deal ? { dealId: deal.id, confirmedAt: now, confirmedBy: deal.createdBy } : {}),
              } satisfies PhotoOrder,
            }
          : {}),
      };
      writeOrder(created, idempotencyKey);
      // The deal is this order's now (refused, and the order with it, if another order took it meanwhile).
      if (deal) claimDeal(deal.id, id);
      // Its VAT breakdown, worked out here and stored once (never for an order placed without VAT).
      if (vatPlan) recordOrderVat(created, vatPlan);
      logEvent(id, 'customer', 'created', { total: created.total, paymentMethod, ...(photo ? { photoOrder: { photos: photo.files.length, agreedTotal: aed(photo.amountFils), ...(deal ? { dealId: deal.id } : {}) } } : {}), ...(created.cardFee ? { cardFee: created.cardFee } : {}), ...(created.bankDetailsBy ? { bankDetailsBy: created.bankDetailsBy } : {}) });
      if (ipHash) getDb().prepare('UPDATE orders SET card_ip = ? WHERE id = ?').run(ipHash, id);
      if (card) {
        getDb().prepare("UPDATE orders SET card_state = 'pending' WHERE id = ?").run(id);
        created.card = { state: 'pending' };
      }
      if (askWhatsApp) {
        // 4 random digits, made here (never by the browser); not a secret from the customer.
        const code = String(crypto.randomInt(0, 10_000)).padStart(4, '0');
        const hold = store.holdUntilWhatsAppConfirmed;
        getDb().prepare("UPDATE orders SET wa_code = ?, phone_check = 'awaiting', wa_hold = ?, wa_cancel_at = ?, wa_unopened_cancel_at = ? WHERE id = ?").run(code, hold ? 1 : 0, cancelAt, unopenedAt, id);
        logEvent(id, 'shop', 'whatsapp_asked', { hold, ...(cancelAt ? { [paymentMethod === 'bank_transfer' ? 'flagAt' : 'cancelAt']: cancelAt } : {}), ...(unopenedAt ? { openBy: unopenedAt } : {}) });
      }
      if (callCustomer) {
        setAttention(id, 'call_customer', `No WhatsApp number is set (Settings → Store & contact), so this customer could not confirm on WhatsApp: call them on ${phone} before shipping.`);
        logEvent(id, 'shop', 'call_customer');
      }
      if (paymentMethod === 'bank_transfer') {
        // The private page with the bank details and the screenshot upload (the account is never on the website).
        issuePayLink(id, now);
        getDb()
          .prepare('UPDATE orders SET bank_state = ?, transfer_uploads = ?, transfer_uploaded_at = ? WHERE id = ?')
          .run(receipt ? 'uploaded' : 'awaiting', receipt ? 1 : 0, receipt ? now : null, id);
        logEvent(id, 'shop', 'bank_link_made');
      }
      return getOrder(id)!;
    });
  }
  if (freshPhotos.length) {
    // Saved: now the files (a retry of the same checkout returned before any were written).
    for (const [i, f] of freshPhotos.entries()) {
      try {
        fs.renameSync(f.tmp, photoFile(order.id, i + 1, f.ext));
      } catch (err) {
        logEvent_('error', 'photo_order_write_failed', { orderId: order.id, n: i + 1, error: err instanceof Error ? err.message : String(err) });
      }
    }
    markChanged('orders');
  }
  if (receipt) {
    try {
      fs.renameSync(freshReceipt, path.join(receiptsDir(), `${order.id}.${receipt.ext}`));
      // The file lands after the order's commit: the next backup must take it too.
      markChanged('orders');
    } catch (err) {
      logEvent_('error', 'receipt_write_failed', { orderId: order.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  invalidateProducts();
  return { order, created: true };
}

/**
 * The part of a connection's address that names one customer: an IPv4 address as it is; an IPv6
 * address by its /64 (a home or a phone gets a whole /64, and can pick any address in it); an
 * IPv4-mapped IPv6 address as its IPv4 address.
 */
export function connectionKey(ip: string): string {
  const v = ip.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v);
  if (mapped && net.isIPv4(mapped[1])) return mapped[1];
  if (!net.isIPv6(v)) return v.toLowerCase();
  const [head, tail = ''] = v.split('::');
  const groups = (part: string) => {
    if (!part) return [] as string[];
    return part.split(':').flatMap((g) => {
      if (!net.isIPv4(g)) return [g];
      const [a, b, c, d] = g.split('.').map(Number);
      return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
    });
  };
  const h = groups(head);
  const t = v.includes('::') ? groups(tail) : [];
  const full = v.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return `${full.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/** Pieces of one product's size held by orders not yet confirmed (inside the caller's transaction). */
function unconfirmedHeld(productId: string, sizeId: string): number {
  return getDb()
    .prepare(
      `SELECT COALESCE(SUM(json_extract(j.value, '$.quantity')), 0) FROM (SELECT data FROM orders WHERE ${UNCONFIRMED_OPEN}) AS o, json_each(o.data, '$.items') AS j
       WHERE json_extract(j.value, '$.productId') = ? AND json_extract(j.value, '$.profileId') = ?`
    )
    .pluck()
    .get(productId, sizeId) as number;
}

/** Orders not yet confirmed (WhatsApp mode), the shop cap that applies, and the last refusal (Settings → System shows it for a day). */
export function unconfirmedPressure(now = Date.now()): { open: number; cap: number; near: boolean; refusedAt: string | null } {
  const open = getDb().prepare(`SELECT COUNT(*) FROM orders WHERE ${UNCONFIRMED_OPEN}`).pluck().get() as number;
  const cap = unconfirmedShopCap();
  const refused = kvGet<{ at: string }>('unconfirmed:refused')?.data;
  return { open, cap, near: open >= Math.ceil(cap * UNCONFIRMED_LIMITS.nearShare), refusedAt: refused && now - Date.parse(refused.at) < 24 * 3600_000 ? refused.at : null };
}

/**
 * After an order no code proved (placed, or refused by the shop cap): at 80% of the cap, or on a
 * refusal, logged and emailed to the owner (each at most every 6 hours). The monitor shows it as
 * a problem while it lasts. Never throws.
 */
function noteUnconfirmedPressure(what: 'placed' | 'refused', cap: number): void {
  try {
    const open = getDb().prepare(`SELECT COUNT(*) FROM orders WHERE ${UNCONFIRMED_OPEN}`).pluck().get() as number;
    if (what === 'placed' && open < Math.ceil(cap * UNCONFIRMED_LIMITS.nearShare)) return;
    const key = what === 'refused' ? 'unconfirmed:refused' : 'unconfirmed:near';
    const last = kvGet<{ at: string; alertedAt?: string }>(key)?.data;
    const now = new Date().toISOString();
    const alert = !last?.alertedAt || Date.now() - Date.parse(last.alertedAt) >= 6 * 3600_000;
    kvSet(key, { at: now, open, cap, alertedAt: alert ? now : last?.alertedAt });
    logEvent_('warn', what === 'refused' ? 'unconfirmed_cap_refused' : 'unconfirmed_cap_near', { open, cap });
    if (!alert) return;
    const subject = what === 'refused' ? 'Orders refused: too many waiting for WhatsApp' : 'Many orders are waiting for WhatsApp';
    const body =
      what === 'refused'
        ? `A customer could not order because ${open} orders are waiting for their WhatsApp confirmation (the cap is ${cap}). They were asked to try again later or message you on WhatsApp.`
        : `${open} orders are waiting for their WhatsApp confirmation (the cap is ${cap}; new ones are refused at ${cap}).`;
    void import('./adminAlerts')
      .then(({ alertOwner }) =>
        alertOwner(subject, `${body}\n\nOpen the Admin Hub → Orders: confirm the real ones (or call them), and cancel any you don't recognise. Many at once from strangers can be someone holding your stock.`)
      )
      .catch(() => undefined);
  } catch (err) {
    logEvent_('warn', 'unconfirmed_pressure_note_failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

// ── Receipts (admin) ────────────────────────────────────────────────────────

const RECEIPT_TYPES = [['png', 'image/png'], ['jpg', 'image/jpeg'], ['webp', 'image/webp'], ['pdf', 'application/pdf']] as const;

/**
 * A transfer screenshot (or PDF): the latest, or an earlier one (version 1 is the first). The
 * latest is receipts/<order>.<ext>; each earlier one is kept as receipts/<order>.v<n>.<ext>.
 */
export function readReceipt(orderId: string, version?: number): { bytes: Buffer; mime: string } | null {
  if (!/^BUH-[A-Z0-9-]{4,40}$/.test(orderId)) return null;
  if (version !== undefined && !(Number.isInteger(version) && version >= 1 && version <= 1000)) return null;
  for (const [ext, mime] of RECEIPT_TYPES) {
    try {
      return { bytes: fs.readFileSync(path.join(receiptsDir(), version === undefined ? `${orderId}.${ext}` : `${orderId}.v${version}.${ext}`)), mime };
    } catch {
      // try the next type
    }
  }
  return null;
}

// ── Order from your photo: a piece agreed on WhatsApp ───────────────────────

/** Limits on "Order from your photo" (the photos are resized in the browser first). */
export const PHOTO_ORDER = { maxPhotos: 8, maxPhotoBytes: 1_200_000, minAmount: 1, maxAmount: 20_000, maxPieces: MAX_QTY, noteMax: 300 };
/** The most photos an order can have: the customer's own (8), or a deal's pictures (12). */
const PHOTO_ORDER_MAX_FILES = 12;
/** The order line's product id: not a catalogue product (nothing is reserved or put back). */
export const PHOTO_PRODUCT_ID = 'photo-order';
const PHOTO_TYPES: Record<string, 'png' | 'jpg' | 'webp'> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

/** An amount in AED (a number, at most two decimals, within the limits), as fils. */
function photoAmountFils(v: unknown, field = 'Amount'): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new HttpError(400, `${field}: type the amount in AED, e.g. 350.`, {}, { code: 'amount_invalid' });
  const f = Math.round(v * 100);
  if (Math.abs(v * 100 - f) > 1e-6) throw new HttpError(400, `${field}: at most two decimals (fils).`, {}, { code: 'amount_invalid' });
  if (f < PHOTO_ORDER.minAmount * 100 || f > PHOTO_ORDER.maxAmount * 100) throw new HttpError(400, `${field}: from AED ${PHOTO_ORDER.minAmount} to AED ${PHOTO_ORDER.maxAmount.toLocaleString('en-US')}.`, {}, { code: 'amount_range', min: PHOTO_ORDER.minAmount, max: PHOTO_ORDER.maxAmount.toLocaleString('en-US') });
  return f;
}

interface PhotoInput {
  files: { ext: 'png' | 'jpg' | 'webp'; bytes: Buffer }[];
  note: string;
  pieces: number;
  amountFils: number;
}

/** The photo part of an order: only while the owner takes them (Settings → Store & contact); allow-listed and checked. */
function parsePhotoOrder(v: unknown): PhotoInput {
  if (!getSettings('store').photoOrders) {
    throw new HttpError(404, 'Orders from a photo are not taken right now. Please message us on WhatsApp.', {}, { code: 'photo_orders_off' });
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'The photo order must be an object.', {}, { code: 'bad_request' });
  const o = v as Obj;
  const unknown = Object.keys(o).filter((k) => !['photos', 'note', 'pieces', 'amount'].includes(k));
  if (unknown.length) throw new HttpError(400, `Unknown field: ${unknown[0].slice(0, 40)}.`, {}, { code: 'bad_request' });
  if (!Array.isArray(o.photos) || o.photos.length < 1) throw new HttpError(400, 'Add at least one photo of the piece you want.', {}, { code: 'photo_missing' });
  if (o.photos.length > PHOTO_ORDER.maxPhotos) throw new HttpError(400, `At most ${PHOTO_ORDER.maxPhotos} photos.`, {}, { code: 'photo_too_many', max: PHOTO_ORDER.maxPhotos });
  const files = o.photos.map((p) => {
    const { mime, bytes } = parseImageDataUrl(p, PHOTO_ORDER.maxPhotoBytes);
    return { ext: PHOTO_TYPES[mime], bytes };
  });
  const pieces = o.pieces === undefined ? 1 : o.pieces;
  if (typeof pieces !== 'number' || !Number.isInteger(pieces) || pieces < 1 || pieces > PHOTO_ORDER.maxPieces) throw new HttpError(400, `Pieces: a whole number from 1 to ${PHOTO_ORDER.maxPieces}.`, {}, { code: 'photo_pieces', max: PHOTO_ORDER.maxPieces });
  return { files, note: text(o.note, 'What it is', PHOTO_ORDER.noteMax), pieces, amountFils: photoAmountFils(o.amount, 'Amount agreed') };
}

/**
 * The order's one line: the agreed amount, no catalogue product, and its weight from the pieces
 * (Settings → Couriers "Weight per piece", 1 kg by default: 3 bedsheets are 3 kg, plus the packaging).
 */
function photoLine(photo: Pick<PhotoInput, 'note' | 'pieces' | 'amountFils'>, pieceGrams: number): Order['items'][number] {
  const note = photo.note.replace(/\s+/g, ' ').trim();
  return {
    productId: PHOTO_PRODUCT_ID,
    title: note ? `From your photo: ${note.length > 80 ? `${note.slice(0, 79)}…` : note}` : 'From your photo',
    image: '',
    profileId: 'photo',
    profileName: `${photo.pieces} ${photo.pieces === 1 ? 'piece' : 'pieces'}`,
    mattressSize: '',
    fittedSheet: '',
    flatSheet: '',
    pillowcases: '',
    unitPrice: aed(photo.amountFils),
    quantity: 1,
    totalPrice: aed(photo.amountFils),
    weightGrams: photo.pieces * pieceGrams,
    productType: 'photo',
  };
}

/** Where an order's photo n is kept: beside the transfer screenshots (backed up and restored with them). */
function photoFile(orderId: string, n: number, ext: string): string {
  return path.join(receiptsDir(), `${orderId}.photo${n}.${ext}`);
}

/** An order's photo n (1 first), for the owner. */
export function readPhotoOrderPhoto(orderId: string, n: number): { bytes: Buffer; mime: string } | null {
  if (!/^BUH-[A-Z0-9-]{4,40}$/.test(orderId) || !Number.isInteger(n) || n < 1 || n > PHOTO_ORDER_MAX_FILES) return null;
  for (const [mime, ext] of Object.entries(PHOTO_TYPES)) {
    try {
      return { bytes: fs.readFileSync(photoFile(orderId, n, ext)), mime };
    } catch {
      // try the next type
    }
  }
  return null;
}

/**
 * The owner checks the amount of an order from a photo (and corrects it if the customer typed it
 * wrong): only then can it be confirmed or booked with the courier. Audited inside the same
 * transaction; the same amount again changes nothing. A change is refused once it is with the courier,
 * paid by card or transfer, closed, or has a VAT breakdown (then: cancel, and ask for it again with the right amount).
 */
export function confirmPhotoAmount(id: string, amount: unknown, actor: string): { order: Order; changed: boolean } {
  const itemFils = photoAmountFils(amount);
  const result = auditedTransaction((auditOrThrow) => {
    const order = getOrder(id);
    if (!order || !order.photoOrder || order.items.length !== 1) throw new HttpError(404, 'Order not found.');
    if (order.status === 'cancelled' || order.status === 'delivered') throw new HttpError(409, `${id} is ${order.status}: its amount can’t change.`);
    if (order.status === 'dispatched' || order.status === 'out_for_delivery') throw new HttpError(409, `${id} is already with the courier: its amount can’t change.`);
    const fromFils = fils(order.items[0].totalPrice);
    if (order.photoOrder.confirmedAt && fromFils === itemFils) return { order, changed: false };
    if (fromFils !== itemFils) {
      // Booked (or a booking unanswered): the courier was told what to collect, so the amount stays.
      const locked = collectLocked(order);
      if (locked) throw new HttpError(409, locked, {}, { code: 'collect_locked' });
      if (getDb().prepare('SELECT 1 FROM invoices WHERE order_id = ?').get(id)) throw new HttpError(409, `${id} has its invoice already, so its amount can't change.`, {}, { code: 'photo_invoiced' });
      // Paid (or being paid) by card: Stripe takes the amount the customer typed, so it stays; a wrong one is cancelled and refunded.
      if (order.paymentMethod === 'online_card') throw new HttpError(409, `${id} is paid by card, so its amount can’t change. If it is wrong, use “Cancel & refund”, and ask the customer to order again with the right amount.`, {}, { code: 'photo_card' });
      if (order.bankTransfer?.state === 'paid') throw new HttpError(409, `${id} is already paid: its amount can’t change.`);
      if (orderVat(id)) throw new HttpError(409, `${id} has a VAT breakdown, so its amount can’t change. Cancel it, and ask the customer to send it again with the right amount.`, {}, { code: 'photo_vat' });
      // The whole total, as an edit makes it (editOrderDetails): the extra to collect stays in it.
      const totalFils = itemFils + fils(order.deliveryFee) + fils(order.codFee) + fils(order.cardFee ?? 0) + fils(order.vatAdded ?? 0) + fils(order.extraCharge?.amount ?? 0) - fils(order.discount ?? 0);
      assertCoversCredits(order, totalFils);
      order.items[0] = { ...order.items[0], unitPrice: aed(itemFils), totalPrice: aed(itemFils) };
      order.subtotal = aed(itemFils);
      order.total = aed(totalFils);
      if (order.paymentMethod === 'cod') order.courier.codAmountCollected = aed(dueOnDeliveryFils(order));
      getDb().prepare('UPDATE orders SET total_fils = ? WHERE id = ?').run(totalFils, id);
    }
    const at = new Date().toISOString();
    order.photoOrder = { ...order.photoOrder, confirmedAt: at, confirmedBy: actor };
    writeOrder(order);
    logEvent(id, actor, 'photo_amount_confirmed', { from: aed(fromFils), to: aed(itemFils) });
    auditOrThrow('order.photo_amount_confirmed', { by: actor, orderId: id, fromFils, toFils: itemFils, totalFils: fils(order.total), paymentMethod: order.paymentMethod });
    return { order: getOrder(id)!, changed: true };
  });
  if (result.changed) bump('orders');
  return result;
}

// ── Money on delivery: an extra to collect, a cancelled order's payment moved ─

/** Most the owner can add for the courier to collect on one order (AED). */
export const EXTRA_CHARGE_MAX = 10_000;

/** Already with the courier (or delivered, or cancelled): what the courier collects can't change now. */
function collectLocked(order: Order): string | null {
  if (order.status === 'cancelled' || order.status === 'delivered') return `${order.id} is ${order.status}.`;
  if (order.status === 'dispatched' || order.status === 'out_for_delivery' || order.courier.bookingState === 'booked') return `${order.id} is already booked with the courier, so what it collects can't change (change it in the courier's portal).`;
  // A booking the courier never answered may exist, with the amount as it was sent.
  if (order.courier.bookingState === 'uncertain') return `${order.id} has a courier booking that was never answered: check the courier's portal first (cancel it there, or enter its tracking number), then change what it collects.`;
  return null;
}

/**
 * A payment moved onto this order must still fit in what it collects: a new total (or extra) below
 * it would hide the difference (it could not be refunded or moved again). Move it back first.
 */
function assertCoversCredits(order: Order, newTotalFils: number, newExtraFils = fils(order.extraCharge?.amount ?? 0)): void {
  const moved = creditInFils(order);
  if (!moved) return;
  const base = order.paymentMethod === 'cod' ? newTotalFils : newExtraFils;
  if (base < moved) throw new HttpError(409, `AED ${aed(moved)} paid on another order was moved onto ${order.id}: what it collects can't go below that. Cancel ${order.id} to give that payment back to its order, or keep at least AED ${aed(moved)} to collect.`, {}, { code: 'credit_exceeds' });
}

/**
 * This order is being cancelled: every payment moved onto it goes back to the order it came from
 * (which holds it again: refundable, or movable to another order). Inside the caller's transaction;
 * audited. Without this the money belonged to no live order (found by the review, BUH-02.44.00).
 */
function returnCreditsIn(order: Order, actor: string): void {
  const moved = order.creditsIn ?? [];
  if (!moved.length) return;
  for (const c of moved) {
    const source = getOrder(c.fromOrderId);
    if (!source) continue;
    const out = source.creditsOut ?? [];
    const i = out.findIndex((x) => x.toOrderId === order.id && fils(x.amount) === fils(c.amount));
    if (i < 0) continue;
    source.creditsOut = [...out.slice(0, i), ...out.slice(i + 1)];
    if (!source.creditsOut.length) delete source.creditsOut;
    writeOrder(source);
    // Its rest was refunded meanwhile: it holds money again, so it is "paid" again and the hub can refund what came back.
    if (source.card?.state === 'refunded') getDb().prepare("UPDATE orders SET card_state = 'paid', refunded_at = NULL WHERE id = ? AND card_state = 'refunded'").run(source.id);
    logEvent(source.id, actor, 'credit_returned', { from: order.id, amount: c.amount });
    logEvent(order.id, actor, 'credit_given_back', { to: source.id, amount: c.amount });
    auditOrThrow('order.credit_returned', { by: actor, fromOrderId: order.id, toOrderId: source.id, amountFils: fils(c.amount), reason: 'order cancelled' });
  }
  delete order.creditsIn;
  order.courier.codAmountCollected = aed(dueOnDeliveryFils(order));
}

/** An amount in AED (at most two decimals), as fils, within 0..max. */
function aedFils(v: unknown, field: string, max: number, min = 0): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new HttpError(400, `${field}: type the amount in AED, e.g. 50.`);
  const f = Math.round(v * 100);
  if (Math.abs(v * 100 - f) > 1e-6) throw new HttpError(400, `${field}: at most two decimals (fils).`);
  if (f < min * 100 || f > max * 100) throw new HttpError(400, `${field}: from AED ${min} to AED ${max.toLocaleString('en-US')}.`);
  return f;
}

/**
 * The owner's "Extra to collect" when booking (asked by the owner: money still to take from the
 * customer, even after payment; 0 by default): added to the order's total and to what the courier
 * collects on delivery. Refused once it is with the courier, with VAT on (its breakdown is fixed),
 * or once its invoice is issued. Audited in the same transaction; the same amount changes nothing.
 */
export function setExtraCharge(id: string, amount: unknown, note: unknown, actor: string): { order: Order; changed: boolean } {
  const toFils = aedFils(amount, 'Extra to collect', EXTRA_CHARGE_MAX);
  const why = text(note, 'Reason', 120);
  const result = auditedTransaction((auditOrThrow) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    const fromFils = fils(order.extraCharge?.amount ?? 0);
    if (fromFils === toFils && (order.extraCharge?.note ?? '') === why) return { order, changed: false };
    const locked = collectLocked(order);
    if (locked) throw new HttpError(409, locked, {}, { code: 'collect_locked' });
    // An unpaid card order: Stripe is about to take its total as it is; a different total would never match.
    if (order.paymentMethod === 'online_card' && (order.card?.state === 'pending' || order.card?.state === 'failed')) {
      throw new HttpError(409, `${id} is waiting for the customer's card payment: add the extra once it is paid.`, {}, { code: 'card_unpaid' });
    }
    if (orderVat(id)) throw new HttpError(409, `${id} has a VAT breakdown, so its total can't change. Make a new order for the extra.`, {}, { code: 'extra_vat' });
    if (getDb().prepare('SELECT 1 FROM invoices WHERE order_id = ?').get(id)) throw new HttpError(409, `${id} has its invoice already, so its total can't change.`, {}, { code: 'extra_invoiced' });
    const totalFils = fils(order.total) - fromFils + toFils;
    assertCoversCredits(order, totalFils, toFils);
    if (toFils) order.extraCharge = { amount: aed(toFils), ...(why ? { note: why } : {}), at: new Date().toISOString(), by: actor };
    else delete order.extraCharge;
    order.total = aed(totalFils);
    order.courier.codAmountCollected = aed(dueOnDeliveryFils(order));
    getDb().prepare('UPDATE orders SET total_fils = ? WHERE id = ?').run(totalFils, id);
    writeOrder(order);
    logEvent(id, actor, 'extra_charge_set', { from: aed(fromFils), to: aed(toFils), ...(why ? { note: why } : {}) });
    auditOrThrow('order.extra_charge_set', { by: actor, orderId: id, fromFils, toFils, totalFils, collectFils: dueOnDeliveryFils(order) });
    return { order: getOrder(id)!, changed: true };
  });
  if (result.changed) bump('orders');
  return result;
}

/**
 * Move a paid order's money onto another order instead of refunding it (asked by the owner: "an
 * order is cancelled but payment is made and I have to adjust the money against another order").
 * The paid order (card or bank transfer) is cancelled if it isn't yet (its pieces back on sale);
 * the amount (at most what it still holds, and at most what the other order still has to collect)
 * comes off what the courier collects for the other order. Neither may be with the courier yet.
 * Both orders and the audit log are written in one transaction.
 */
export function moveCredit(fromId: string, toId: unknown, amount: unknown, actor: string, key?: unknown): { from: Order; to: Order } {
  // The hub's key for this tap: the same key again (a double tap, a retry) moves nothing more.
  if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(key))) throw new HttpError(400, 'key: 8 to 80 letters, digits, - or _.');
  const target = typeof toId === 'string' ? toId.trim().toUpperCase() : '';
  if (!/^BUH-[A-Z0-9-]{4,40}$/.test(target)) throw new HttpError(400, 'Type the other order’s number (BUH-…).');
  if (target === fromId) throw new HttpError(400, 'Choose another order.');
  const moveFils = aedFils(amount, 'Amount', EXTRA_CHARGE_MAX * 10, 0.01);
  const result = auditedTransaction((auditOrThrow) => {
    const from = getOrder(fromId);
    const to = getOrder(target);
    if (!from) throw new HttpError(404, 'Order not found.');
    if (!to) throw new HttpError(404, `No order ${target}.`);
    if (key && (from.creditsOut ?? []).some((c) => c.key === key)) return { from, to, again: true };
    if (from.status === 'delivered') throw new HttpError(409, `${from.id} was delivered: its payment belongs to it.`);
    if (from.status === 'dispatched' || from.status === 'out_for_delivery' || from.courier.bookingState === 'booked') throw new HttpError(409, `${from.id} is with the courier: cancel that booking first.`, {}, { code: 'collect_locked' });
    const held = heldFils(from);
    if (!held) throw new HttpError(409, `${from.id} holds no payment to move (it is not paid, or it was refunded or moved already).`, {}, { code: 'nothing_held' });
    if (from.card?.state === 'refund_pending') throw new HttpError(409, `${from.id} has a refund on its way.`);
    const locked = collectLocked(to);
    if (locked) throw new HttpError(409, locked, {}, { code: 'collect_locked' });
    const due = dueOnDeliveryFils(to);
    if (!due) throw new HttpError(409, `${to.id} has nothing to collect on delivery (it is paid). Add an extra to collect on it first, or refund instead.`, {}, { code: 'nothing_due' });
    if (moveFils > held) throw new HttpError(409, `${from.id} holds AED ${aed(held)}: at most that can move.`, {}, { code: 'too_much' });
    if (moveFils > due) throw new HttpError(409, `${to.id} has AED ${aed(due)} to collect: at most that can move.`, {}, { code: 'too_much' });
    const at = new Date().toISOString();
    if (from.status !== 'cancelled') {
      // Payments moved onto it go back to their own orders first (written there, not on these two).
      if ((from.creditsIn ?? []).some((c) => c.fromOrderId === to.id)) throw new HttpError(409, `${to.id} already moved a payment onto ${from.id}: cancel ${from.id} first.`);
      releaseStock(from, 'cancelled', actor);
      from.status = 'cancelled';
      logEvent(from.id, actor, 'cancelled', { reason: `payment moved to ${to.id}` });
    }
    from.creditsOut = [...(from.creditsOut ?? []), { toOrderId: to.id, amount: aed(moveFils), at, by: actor, ...(key ? { key } : {}) }];
    to.creditsIn = [...(to.creditsIn ?? []), { fromOrderId: from.id, amount: aed(moveFils), at, by: actor }];
    to.courier.codAmountCollected = aed(dueOnDeliveryFils(to));
    writeOrder(from);
    writeOrder(to);
    logEvent(from.id, actor, 'credit_moved_out', { to: to.id, amount: aed(moveFils) });
    logEvent(to.id, actor, 'credit_moved_in', { from: from.id, amount: aed(moveFils) });
    auditOrThrow('order.credit_moved', { by: actor, fromOrderId: from.id, toOrderId: to.id, amountFils: moveFils, heldBeforeFils: held, dueBeforeFils: due, collectFils: dueOnDeliveryFils(to) });
    return { from: getOrder(from.id)!, to: getOrder(to.id)!, again: false };
  });
  if (result.again) return { from: result.from, to: result.to };
  // Its pieces went back on sale: the catalogue shows them again.
  invalidateProducts();
  bump('orders');
  bump('catalog');
  return { from: result.from, to: result.to };
}

// ── Edit an order before its label; recreate a cancelled cash order ─────────

const CUSTOMER_FIELDS = ['fullName', 'phone', 'email', 'emirate', 'area', 'streetAddress', 'buildingVilla', 'flatVillaNo', 'landmark'] as const;
/** What the courier collects can't change once a real booking exists (its label is printed). */
function editLocked(order: Order): string | null {
  if (order.status === 'cancelled' || order.status === 'delivered') return `${order.id} is ${order.status}: it can't be edited.`;
  if (order.status === 'dispatched' || order.status === 'out_for_delivery' || order.courier.bookingState === 'booked' || order.courier.bookingState === 'uncertain') {
    return `${order.id} is already booked with the courier (its label is made): change it in the courier's portal, or cancel and recreate it.`;
  }
  return null;
}
/** Money paid already (card, bank transfer) or fixed elsewhere (VAT, an invoice, a deal): only the details can change, not the amounts. */
function moneyLocked(order: Order): string | null {
  if (order.paymentMethod === 'online_card') return 'paid by card';
  if (order.bankTransfer?.state === 'paid') return 'already paid by bank transfer';
  if (orderVat(order.id)) return 'it has a VAT breakdown';
  if (getDb().prepare('SELECT 1 FROM invoices WHERE order_id = ?').get(order.id)) return 'its invoice is issued';
  if (order.photoOrder?.dealId) return 'its price is a photo deal’s';
  return null;
}

/**
 * The owner edits an order before its label is made (asked by the owner: "before label creation
 * edit all the data if needed"): the customer's name, phone, email and address, and, for an order
 * whose money isn't settled elsewhere, each line's quantity and unit price and the delivery charge.
 * Checked like checkout (UAE phone, emirate, lengths); the stock follows the quantities (taken or
 * put back in the same transaction); the total, the amount the courier collects and the weight are
 * worked out again here. Audited with every change (before → after). Nothing changed: nothing written.
 */
export function editOrderDetails(id: string, input: unknown, actor: string): { order: Order; changed: boolean } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Changes must be an object.');
  const o = input as Obj;
  const unknownField = Object.keys(o).find((k) => !['customer', 'lines', 'deliveryFee'].includes(k));
  if (unknownField) throw new HttpError(400, `Unknown field: ${unknownField.slice(0, 40)}.`);
  const result = auditedTransaction((auditOrThrow) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    const locked = editLocked(order);
    if (locked) throw new HttpError(409, locked, {}, { code: 'edit_locked' });
    const changes: Obj = {};

    // The customer.
    if (o.customer !== undefined) {
      if (!o.customer || typeof o.customer !== 'object' || Array.isArray(o.customer)) throw new HttpError(400, 'Customer must be an object.');
      const c = o.customer as Obj;
      const bad = Object.keys(c).find((k) => !(CUSTOMER_FIELDS as readonly string[]).includes(k));
      if (bad) throw new HttpError(400, `Unknown customer field: ${bad.slice(0, 40)}.`);
      const next = { ...order.customer };
      const req = (k: keyof Order['customer'], label: string, max: number) => {
        if (c[k] !== undefined) (next as Obj)[k] = text(c[k], label, max, { required: true });
      };
      req('fullName', 'Full name', 120);
      req('area', 'Area', 120);
      req('streetAddress', 'Street address', 200);
      req('buildingVilla', 'Building / villa', 120);
      req('flatVillaNo', 'Flat / villa number', 40);
      if (c.emirate !== undefined) {
        const e = text(c.emirate, 'Emirate', 40, { required: true });
        if (!EMIRATES.includes(e as Emirate)) throw new HttpError(400, 'Please choose one of the seven Emirates.');
        next.emirate = e as Emirate;
      }
      if (c.landmark !== undefined) next.landmark = text(c.landmark, 'Landmark', 200) || undefined;
      if (c.email !== undefined) {
        const e = text(c.email, 'Email', 254);
        if (e && !isCustomerEmail(e)) throw new HttpError(400, 'Please check the email address.');
        next.email = e || undefined;
      }
      const phone = c.phone === undefined ? order.customer.phone : validatePhone(c.phone);
      for (const k of CUSTOMER_FIELDS) {
        if (k === 'phone') continue;
        if ((next as Obj)[k] !== (order.customer as Obj)[k]) changes[`customer.${k}`] = { from: (order.customer as Obj)[k] ?? '', to: (next as Obj)[k] ?? '' };
      }
      order.customer = { ...next, phone: order.customer.phone };
      if (phone !== order.customer.phone) {
        changes['customer.phone'] = { from: order.customer.phone, to: phone };
        changeOrderPhone(order, phone, actor, 'owner_edit', auditOrThrow);
      }
    }

    // The money: each line's quantity and unit price, and the delivery charge.
    if (o.lines !== undefined || o.deliveryFee !== undefined) {
      const why = moneyLocked(order);
      if (why) throw new HttpError(409, `${order.id}'s amounts can't change (${why}); its customer details can.`, {}, { code: 'money_locked' });
    }
    if (o.lines !== undefined) {
      if (!Array.isArray(o.lines) || o.lines.length !== order.items.length) throw new HttpError(400, `Lines: one entry per line (${order.items.length}).`);
      const items = order.items.map((it, i) => {
        const l = (o.lines as unknown[])[i];
        if (!l || typeof l !== 'object' || Array.isArray(l)) throw new HttpError(400, `Line ${i + 1} must be an object.`);
        const lo = l as Obj;
        if (Object.keys(lo).some((k) => k !== 'quantity' && k !== 'unitPrice')) throw new HttpError(400, `Line ${i + 1}: quantity and unitPrice only.`);
        const quantity = lo.quantity === undefined ? it.quantity : lo.quantity;
        if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY) throw new HttpError(400, `Line ${i + 1}: quantity 0 to ${MAX_QTY} (0 removes it).`);
        let unit = fils(it.unitPrice);
        if (lo.unitPrice !== undefined) {
          if (typeof lo.unitPrice !== 'number' || !Number.isFinite(lo.unitPrice) || lo.unitPrice < 0 || lo.unitPrice > 100_000 || Math.abs(lo.unitPrice * 100 - Math.round(lo.unitPrice * 100)) > 1e-6) throw new HttpError(400, `Line ${i + 1}: unit price in AED, at most two decimals.`);
          unit = Math.round(lo.unitPrice * 100);
        }
        return { before: it, quantity, unit };
      });
      if (!items.some((x) => x.quantity > 0)) throw new HttpError(400, 'An order keeps at least one line: cancel it instead.');
      // Stock follows the quantities of catalogue pieces (an order from a photo has none).
      const notReturned: NotReturned[] = [];
      for (const x of items) {
        const it = x.before;
        if (it.productType === 'photo') {
          if (x.quantity !== it.quantity) throw new HttpError(400, 'An order from a photo has one line of 1: change its pieces or price instead of the quantity.');
          continue;
        }
        if (it.productType === 'bulk') {
          if (x.quantity !== it.quantity) throw new HttpError(400, 'A bulk order’s quantities stay as entered: cancel it and enter it again (Money → Invoices).');
          continue;
        }
        const delta = x.quantity - it.quantity;
        if (delta > 0) {
          const took = getDb().prepare('UPDATE product_stock SET qty = qty - ? WHERE product_id = ? AND size_id = ? AND qty >= ?').run(delta, it.productId, it.profileId, delta);
          if (took.changes !== 1) {
            const left = (getDb().prepare('SELECT qty FROM product_stock WHERE product_id = ? AND size_id = ?').pluck().get(it.productId, it.profileId) as number | undefined) ?? 0;
            throw new HttpError(409, `${it.title} (${it.profileName}): only ${left} more in stock.`, {}, { code: 'stock' });
          }
        } else if (delta < 0) {
          // Back on sale, unless the product no longer has that size (then said in the history and the audit log).
          const left = putBackOnSale(it, -delta);
          if (left) notReturned.push(left);
        }
      }
      recordNotReturned(order.id, actor, notReturned);
      const next: Order['items'] = [];
      items.forEach((x, i) => {
        if (x.quantity !== x.before.quantity || x.unit !== fils(x.before.unitPrice)) changes[`line${i + 1}`] = { item: x.before.title.slice(0, 80), from: `${x.before.quantity} × ${x.before.unitPrice}`, to: `${x.quantity} × ${aed(x.unit)}` };
        if (x.quantity > 0) next.push({ ...x.before, quantity: x.quantity, unitPrice: aed(x.unit), totalPrice: aed(x.unit * x.quantity) });
      });
      order.items = next;
    }
    if (o.deliveryFee !== undefined) {
      const d = o.deliveryFee;
      if (typeof d !== 'number' || !Number.isFinite(d) || d < 0 || d > 1000 || Math.abs(d * 100 - Math.round(d * 100)) > 1e-6) throw new HttpError(400, 'Delivery charge: AED 0 to 1,000, at most two decimals.');
      if (fils(d) !== fils(order.deliveryFee)) changes.deliveryFee = { from: order.deliveryFee, to: d };
      order.deliveryFee = aed(fils(d));
    }
    if (!Object.keys(changes).length) return { order, changed: false };

    // Worked out again here: the total, what the courier collects, the parcel.
    const subtotalFils = order.items.reduce((s, i) => s + fils(i.totalPrice), 0);
    const totalFils = subtotalFils + fils(order.deliveryFee) + fils(order.codFee) + fils(order.cardFee ?? 0) + fils(order.vatAdded ?? 0) + fils(order.extraCharge?.amount ?? 0) - fils(order.discount);
    assertCoversCredits(order, totalFils);
    order.subtotal = aed(subtotalFils);
    order.total = aed(totalFils);
    order.courier.codAmountCollected = aed(dueOnDeliveryFils(order));
    if (o.lines !== undefined) {
      const w = shipmentWeight(order, getSettings('courier').packagingGrams ?? DEFAULT_PACKAGING_GRAMS);
      if (w.kg !== null) order.courier.weightKg = Math.min(500, w.kg);
      if (!order.photoOrder) order.courier.pieces = order.items.reduce((s, i) => s + i.quantity, 0);
    }
    getDb().prepare('UPDATE orders SET total_fils = ? WHERE id = ?').run(totalFils, id);
    writeOrder(order);
    logEvent(id, actor, 'details_edited', changes);
    auditOrThrow('order.details_edited', { by: actor, orderId: id, totalFils, collectFils: dueOnDeliveryFils(order), changes });
    return { order: getOrder(id)!, changed: true };
  });
  if (result.changed) {
    invalidateProducts();
    bump('orders');
    bump('catalog');
  }
  return result;
}

/**
 * Recreate a cancelled cash-on-delivery order (asked by the owner): a new order, its own number,
 * with the same customer, lines and prices, the stock taken again (refused, saying which piece, if
 * it has sold out meanwhile), confirmed (the owner made it), ready to edit and book. An order from
 * a photo keeps its photos. Asked again, the same new order comes back (unless that one was
 * cancelled too). Both orders point to each other; audited.
 */
export function recreateOrder(id: string, actor: string): { order: Order; created: boolean } {
  let copyPhotos: { from: string; to: string; count: number } | null = null;
  const result = auditedTransaction((auditOrThrow) => {
    const source = getOrder(id);
    if (!source) throw new HttpError(404, 'Order not found.');
    if (source.status !== 'cancelled') throw new HttpError(409, `${id} is not cancelled.`, {}, { code: 'not_cancelled' });
    if (source.paymentMethod !== 'cod') throw new HttpError(409, `${id} was not cash on delivery: ask the customer to order again.`, {}, { code: 'not_cod' });
    if (source.recreatedAs) {
      const done = getOrder(source.recreatedAs);
      if (done && done.status !== 'cancelled') return { order: done, created: false };
    }
    // The stock again, size by size (a photo order has none).
    for (const it of source.items) {
      if (it.productType === 'photo' || it.productType === 'bulk') continue;
      const took = getDb()
        .prepare('UPDATE product_stock SET qty = qty - ? WHERE product_id = ? AND size_id = ? AND qty >= ? AND EXISTS (SELECT 1 FROM products WHERE id = ? AND archived = 0)')
        .run(it.quantity, it.productId, it.profileId, it.quantity, it.productId);
      if (took.changes !== 1) {
        const left = (getDb().prepare('SELECT qty FROM product_stock WHERE product_id = ? AND size_id = ?').pluck().get(it.productId, it.profileId) as number | undefined) ?? 0;
        throw new HttpError(409, `${it.title} (${it.profileName}): ${left > 0 ? `only ${left} left` : 'sold out'}. Add stock in Inventory, or recreate it and change the line.`, {}, { code: 'stock' });
      }
    }
    let newId = newOrderId();
    while (getOrder(newId)) newId = newOrderId();
    const now = new Date().toISOString();
    const delivery = deliveryCheck({ emirate: source.customer.emirate, area: source.customer.area }, getSettings('delivery'));
    const { creditsIn: _ci, creditsOut: _co, recreatedAs: _ra, invoice: _inv, trackPath: _tp, trackUrl: _tu, ...rest } = source;
    void _ci;
    void _co;
    void _ra;
    void _inv;
    void _tp;
    void _tu;
    const created: Order = {
      ...rest,
      id: newId,
      createdAt: now,
      status: 'confirmed',
      paymentStatus: 'cod_pending',
      recreatedFrom: source.id,
      adminNotes: [`Recreated from ${source.id}.`, source.adminNotes].filter(Boolean).join(' '),
      ...(source.photoOrder ? { photoOrder: { ...source.photoOrder, confirmedAt: source.photoOrder.confirmedAt ?? now, confirmedBy: source.photoOrder.confirmedBy ?? actor } } : {}),
      courier: {
        provider: source.courier.provider,
        serviceType: source.courier.serviceType,
        awbNumber: '',
        trackingUrl: '',
        status: 'Order recreated – ready to book',
        pickupDate: uaeDate(Date.now(), 1),
        weightKg: source.courier.weightKg,
        pieces: source.courier.pieces,
        labelGenerated: false,
        codAmountCollected: 0,
        serviceability: { verified: delivery.serviceable, hub: '', deliverySpeed: delivery.days, zone: source.customer.emirate, checkedAt: now },
      } as Order['courier'],
    };
    created.courier.codAmountCollected = aed(dueOnDeliveryFils(created));
    writeOrder(created, `recreate-${source.id}-${crypto.randomBytes(6).toString('hex')}`);
    source.recreatedAs = newId;
    writeOrder(source);
    logEvent(newId, actor, 'recreated_from', { from: source.id });
    logEvent(source.id, actor, 'recreated_as', { to: newId });
    auditOrThrow('order.recreated', { by: actor, fromOrderId: source.id, orderId: newId, totalFils: fils(created.total) });
    if (source.photoOrder?.photos) copyPhotos = { from: source.id, to: newId, count: source.photoOrder.photos };
    return { order: getOrder(newId)!, created: true };
  });
  // The photos of an order from a photo go with it (files, after the commit).
  const cp = copyPhotos as { from: string; to: string; count: number } | null;
  if (result.created && cp) {
    for (let n = 1; n <= cp.count; n++) {
      const photo = readPhotoOrderPhoto(cp.from, n);
      if (!photo) continue;
      const ext = PHOTO_TYPES[photo.mime];
      try {
        fs.writeFileSync(photoFile(cp.to, n, ext), photo.bytes, { mode: 0o600 });
      } catch (err) {
        logEvent_('error', 'recreate_photo_copy_failed', { orderId: cp.to, n, error: err instanceof Error ? err.message : String(err) });
      }
    }
    markChanged('orders');
  }
  if (result.created) {
    invalidateProducts();
    bump('orders');
    bump('catalog');
  }
  return result;
}

// ── Bank transfer: the customer's private page, the owner's check ───────────

/**
 * Limits on transfer screenshots, so uploads can't fill the disk (or make backups too big to make):
 * the latest 5 per order are kept (older ones are deleted), the receipts folder stops taking new
 * ones at 2 GB, and nothing is taken while the disk has less than 1 GB free. Then the customer is
 * asked to send the screenshot on WhatsApp, and the owner is told. (Changeable by tests only.)
 */
export const RECEIPT_LIMITS = { versions: 5, folderBytes: 2 * 1024 ** 3, minFreeBytes: 1024 ** 3 };
const NO_ROOM = 'We can’t take the upload right now, sorry. Please send the screenshot on WhatsApp instead.';

/** Why a new receipt can't be stored now (the folder is full, or the disk nearly is), or null. */
function receiptRoomProblem(incoming: number): string | null {
  return folderRoomProblem(receiptsDir(), incoming, RECEIPT_LIMITS, 'receipts');
}

/** An upload refused for room: logged, shown in Settings → System, and emailed to the owner (at most every 6 hours). */
function noteNoRoom(orderId: string, why: string): void {
  logEvent_('warn', 'receipt_refused_no_room', { orderId, why });
  const last = kvGet<{ at: string }>('receipts:no-room');
  kvSet('receipts:no-room', { at: new Date().toISOString(), why });
  if (last && Date.now() - Date.parse(last.data.at) < 6 * 3600_000) return;
  void import('./adminAlerts')
    .then(({ alertOwner }) =>
      alertOwner(
        'Transfer screenshots can’t be uploaded',
        `A customer could not upload a transfer screenshot (order ${orderId}) because ${why}. They were asked to send it on WhatsApp.\n\nFree some space on the server (old backups, logs), then check Settings → System & backups.`
      )
    )
    .catch(() => undefined);
}

/** The last time an upload was refused for room (Settings → System shows it for a day). */
export function receiptsNoRoom(): { at: string; why: string } | null {
  const v = kvGet<{ at: string; why: string }>('receipts:no-room')?.data;
  return v && Date.now() - Date.parse(v.at) < 24 * 3600_000 ? v : null;
}

/** Keep the latest RECEIPT_LIMITS.versions of an order's screenshots (the latest is version n). */
function pruneReceiptVersions(dir: string, orderId: string, n: number): void {
  const oldest = n - RECEIPT_LIMITS.versions + 1;
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(`${orderId}.v`)) continue;
    const m = /^(.+)\.v(\d+)\.[a-z]+$/.exec(f);
    if (m && m[1] === orderId && Number(m[2]) < oldest) fs.rmSync(path.join(dir, f), { force: true });
  }
}

/**
 * The customer uploads the transfer screenshot (image or PDF) on the order's private page. The
 * file is checked like a checkout receipt always was (its first bytes, 5 MB at most). Uploading
 * again replaces it on screen; the 4 before it are kept for the owner. The caller has checked the
 * private link; this checks the order still takes one (not paid, not cancelled), that there is
 * room for it, and audits it before the change is saved. The files are only swapped once the
 * change is saved, so a failed save leaves the screenshots as they were. Synchronous throughout,
 * so two uploads in this process can't interleave.
 */
export function uploadTransfer(orderId: string, file: unknown, context: { ip?: string | null } = {}): Order {
  const receipt = parseReceiptDataUrl(file);
  const before = getOrder(orderId);
  if (!before || before.paymentMethod !== 'bank_transfer' || !before.bankTransfer) throw new HttpError(404, 'Not found.');
  if (before.status === 'cancelled' || before.bankTransfer.state === 'paid') throw new HttpError(409, 'This order is already paid or closed: nothing more to upload.', {}, { code: 'pay_closed' });
  const room = receiptRoomProblem(receipt.bytes.length);
  if (room) {
    noteNoRoom(orderId, room);
    throw new HttpError(507, NO_ROOM, {}, { code: 'no_room' });
  }
  const dir = receiptsDir();
  const fresh = path.join(dir, `${orderId}.upload-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(fresh, receipt.bytes, { mode: 0o600 });
  let n = 0;
  try {
    auditedTransaction((auditOrThrow) => {
      const order = getOrder(orderId);
      if (!order || order.paymentMethod !== 'bank_transfer' || !order.bankTransfer) throw new HttpError(404, 'Not found.');
      if (order.status === 'cancelled' || order.bankTransfer.state === 'paid') throw new HttpError(409, 'This order is already paid or closed: nothing more to upload.', {}, { code: 'pay_closed' });
      n = order.bankTransfer.uploads + 1;
      const at = new Date().toISOString();
      getDb().prepare("UPDATE orders SET bank_state = 'uploaded', transfer_uploads = ?, transfer_uploaded_at = ? WHERE id = ?").run(n, at, orderId);
      order.paymentStatus = 'receipt_uploaded';
      order.paymentReceiptUrl = `/api/admin/orders/${orderId}/receipt`;
      writeOrder(order);
      logEvent(orderId, 'customer', 'transfer_uploaded', { n, type: receipt.ext });
      auditOrThrow('order.transfer_uploaded', { orderId, uploads: n, type: receipt.ext, ...(context.ip ? { ip: context.ip } : {}) });
    });
  } catch (err) {
    fs.rmSync(fresh, { force: true });
    throw err;
  }
  // Saved: now the files (the latest becomes version n − 1; the new one is the latest).
  try {
    for (const [ext] of RECEIPT_TYPES) {
      const current = path.join(dir, `${orderId}.${ext}`);
      if (fs.existsSync(current)) fs.renameSync(current, path.join(dir, `${orderId}.v${n - 1}.${ext}`));
    }
    fs.renameSync(fresh, path.join(dir, `${orderId}.${receipt.ext}`));
    // The file lands after the order's commit: the next backup must take it too.
    markChanged('orders');
    pruneReceiptVersions(dir, orderId, n);
  } catch (err) {
    logEvent_('error', 'receipt_swap_failed', { orderId, n, error: err instanceof Error ? err.message : String(err) });
  }
  bump('orders');
  return getOrder(orderId)!;
}

export type BankResult = 'received' | 'not_received';

/**
 * The owner's tap on a bank-transfer order: "Payment received" (the money is in the account: the
 * order is paid, and its private page closes) or "Not received yet" (looked, not there; the
 * customer may upload again). Checked against the order here, idempotent (the same answer again
 * changes nothing), and written to the audit log inside the same transaction, so it is never
 * reported done (or saved) without its audit entry. A paid order is never un-paid.
 */
export function checkBankTransfer(id: string, result: BankResult, actor: string): { order: Order; changed: boolean } {
  return auditedTransaction((auditOrThrow) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    const bank = order.bankTransfer;
    if (order.paymentMethod !== 'bank_transfer' || !bank) throw new HttpError(409, 'This order is not paid by bank transfer.');
    if (result === 'received' && bank.state === 'paid') return { order, changed: false };
    if (result === 'not_received' && bank.state === 'not_received') return { order, changed: false };
    if (result === 'not_received' && bank.state === 'paid') throw new HttpError(409, `${order.id} is already marked as paid.`);
    if (order.status === 'cancelled') throw new HttpError(409, `${order.id} is cancelled.`);
    const at = new Date().toISOString();
    getDb()
      .prepare('UPDATE orders SET bank_state = ?, bank_checked_at = ?, bank_checked_by = ? WHERE id = ?')
      .run(result === 'received' ? 'paid' : 'not_received', at, actor, id);
    if (result === 'received') {
      // Paid the way every version knows (the JSON's payment status), so an older one shows it too.
      order.paymentStatus = 'verified';
      writeOrder(order);
    }
    logEvent(id, actor, result === 'received' ? 'bank_paid' : 'bank_not_received', { from: bank.state, uploads: bank.uploads });
    auditOrThrow(result === 'received' ? 'payment.bank_received' : 'payment.bank_not_received', { by: actor, orderId: id, amountFils: fils(order.total), from: bank.state, uploads: bank.uploads });
    bump('orders');
    return { order: getOrder(id)!, changed: true };
  });
}

const OPEN_TRANSFER = "status <> 'cancelled' AND payment_status NOT IN ('verified', 'paid')";

/** Bank transfers with a screenshot waiting for the owner's check. */
export function transfersToCheckCount(): number {
  return getDb().prepare(`SELECT COUNT(*) FROM orders WHERE bank_state = 'uploaded' AND ${OPEN_TRANSFER}`).pluck().get() as number;
}

/** The open orders the daily summary lists one by one (newest first, at most `limit`). */
export function summaryOrderRows(kind: 'confirm' | 'transfer' | 'attention', limit = 10): Array<{ id: string; created_at: string; total_fils: number; payment_method: string; data: string; needs_attention: string | null }> {
  const where =
    kind === 'confirm' ? "status = 'pending_confirmation'" : kind === 'transfer' ? `bank_state = 'uploaded' AND ${OPEN_TRANSFER}` : 'needs_attention IS NOT NULL';
  return getDb().prepare(`SELECT id, created_at, total_fils, payment_method, data, needs_attention FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT ?`).all(limit) as never;
}

/** Bank transfers still waiting for the customer (no screenshot yet, or not received). */
export function transfersAwaitedCount(): number {
  return getDb().prepare(`SELECT COUNT(*) FROM orders WHERE bank_state IN ('awaiting', 'not_received') AND ${OPEN_TRANSFER}`).pluck().get() as number;
}

/**
 * Bank-details emails go to whatever address was typed at checkout, so they are limited: at most
 * 3 a day to one address, and 5 a day for orders from one connection (counted from the orders
 * themselves, so a restart or a second copy of the shop doesn't reset them). (Changeable by tests only.)
 */
export const BANK_EMAIL_LIMITS = { perAddress: 3, perConnection: 5, windowMs: 24 * 3600_000 };

/**
 * Claim an order's one bank-details email (two copies of the shop may try at once during an
 * update): 'claimed', 'already' (sent, or being sent), or 'limited' (the address, or the
 * connection, had its share today: the customer still has the private page from checkout).
 */
export function claimBankEmail(id: string): 'claimed' | 'already' | 'limited' {
  return inTransaction(() => {
    const db = getDb();
    const row = db.prepare("SELECT bank_emailed_at, card_ip, lower(json_extract(data, '$.customer.email')) AS email FROM orders WHERE id = ?").get(id) as
      | { bank_emailed_at: string | null; card_ip: string | null; email: string | null }
      | undefined;
    if (!row || row.bank_emailed_at) return 'already';
    const since = new Date(Date.now() - BANK_EMAIL_LIMITS.windowMs).toISOString();
    const sent = (where: string, value: string) =>
      db.prepare(`SELECT COUNT(*) FROM orders WHERE payment_method = 'bank_transfer' AND bank_emailed_at >= ? AND ${where}`).pluck().get(since, value) as number;
    if (row.email && sent("lower(json_extract(data, '$.customer.email')) = ?", row.email) >= BANK_EMAIL_LIMITS.perAddress) return 'limited';
    if (row.card_ip && sent('card_ip = ?', row.card_ip) >= BANK_EMAIL_LIMITS.perConnection) return 'limited';
    return db.prepare('UPDATE orders SET bank_emailed_at = ? WHERE id = ? AND bank_emailed_at IS NULL').run(new Date().toISOString(), id).changes === 1 ? 'claimed' : 'already';
  });
}

/** The customer's order emails ("in process", "confirmed"): at most this many a day to one address, and per connection. */
export const ORDER_EMAIL_LIMITS = { perAddress: 6, perConnection: 10, windowMs: 24 * 3600_000 };
export type OrderEmailKind = 'received' | 'confirmed';
const ORDER_EMAIL_COLUMN: Record<OrderEmailKind, string> = { received: 'received_emailed_at', confirmed: 'confirmed_emailed_at' };

/**
 * Claim one of an order's customer emails (src/lib/server/orderMail.ts) before it is sent: once per
 * order and kind (two copies of the shop during an update, a retry), and within the day's share for
 * the address and the connection (the address is whatever was typed at checkout), counting both kinds.
 */
export function claimOrderEmail(id: string, kind: OrderEmailKind): 'claimed' | 'already' | 'limited' {
  const column = ORDER_EMAIL_COLUMN[kind];
  return inTransaction(() => {
    const db = getDb();
    const row = db.prepare(`SELECT ${column} AS at, card_ip, lower(json_extract(data, '$.customer.email')) AS email FROM orders WHERE id = ?`).get(id) as { at: string | null; card_ip: string | null; email: string | null } | undefined;
    if (!row || row.at) return 'already';
    const since = new Date(Date.now() - ORDER_EMAIL_LIMITS.windowMs).toISOString();
    const sent = (where: string, value: string) =>
      db.prepare(`SELECT (SELECT COUNT(*) FROM orders WHERE received_emailed_at >= ? AND ${where}) + (SELECT COUNT(*) FROM orders WHERE confirmed_emailed_at >= ? AND ${where})`).pluck().get(since, value, since, value) as number;
    if (row.email && sent("lower(json_extract(data, '$.customer.email')) = ?", row.email) >= ORDER_EMAIL_LIMITS.perAddress) return 'limited';
    if (row.card_ip && sent('card_ip = ?', row.card_ip) >= ORDER_EMAIL_LIMITS.perConnection) return 'limited';
    return db.prepare(`UPDATE orders SET ${column} = ? WHERE id = ? AND ${column} IS NULL`).run(new Date().toISOString(), id).changes === 1 ? 'claimed' : 'already';
  });
}

/** An order email sent (noted on the order's history), failed (released, noted), or over the day's share (noted). */
export function orderEmailDone(id: string, kind: OrderEmailKind, outcome: 'sent' | 'failed' | 'limited'): void {
  if (outcome === 'failed') getDb().prepare(`UPDATE orders SET ${ORDER_EMAIL_COLUMN[kind]} = NULL WHERE id = ?`).run(id);
  logEvent(id, 'shop', outcome === 'sent' ? `${kind}_emailed` : `${kind}_email_${outcome}`);
  bump('orders');
}

/** A bank-details email not sent because of the limits above (noted on the order's history). */
export function bankEmailLimited(id: string): void {
  logEvent(id, 'shop', 'bank_email_limited');
  bump('orders');
}

/** The bank-details email was sent (noted on the order's history), or failed (noted; the owner sends it on WhatsApp). */
export function bankEmailDone(id: string, ok: boolean): void {
  if (!ok) getDb().prepare('UPDATE orders SET bank_emailed_at = NULL WHERE id = ?').run(id);
  logEvent(id, 'shop', ok ? 'bank_emailed' : 'bank_email_failed');
  bump('orders');
}

// ── Admin changes ───────────────────────────────────────────────────────────

/** Allowed status moves. Cancelled and delivered are final. */
const NEXT: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ['pending_confirmation', 'confirmed', 'cancelled'],
  pending_confirmation: ['confirmed', 'cancelled'],
  confirmed: ['dispatched', 'cancelled'],
  dispatched: ['out_for_delivery', 'delivered', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

export function updateOrderByAdmin(id: string, patch: unknown, actor: string): Order {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, 'Changes must be an object.');
  const p = patch as Obj;
  // Audited inside the transaction with what changed (before → after), and the owner's "ship
  // anyway": if the log can't be written, nothing is saved (503), so a status or payment change is
  // never done unrecorded, and a rollback can't leave an entry behind unnoted.
  const updated = auditedTransaction((auditFn) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    const changes: Obj = {};
    const notesBefore = order.adminNotes ?? '';

    if (p.status !== undefined && p.status !== order.status) {
      const status = p.status as OrderStatus;
      if (!ORDER_STATUSES.includes(status)) throw new HttpError(400, 'Unknown order status.');
      if (!NEXT[order.status].includes(status)) {
        throw new HttpError(409, `An order that is ${order.status.replace(/_/g, ' ')} cannot become ${status.replace(/_/g, ' ')}.`);
      }
      if (status !== 'cancelled') assertNotHeld(order);
      if (status !== 'cancelled' && unconfirmedCod(order)) {
        // Not confirmed on WhatsApp yet: only with the owner's explicit "ship anyway" (recorded).
        if (p.shipUnconfirmed !== true) throw shipAnywayQuestion(order);
        noteShipAnyway(order, actor, `status:${status}`, auditFn);
      }
      if (['dispatched', 'out_for_delivery', 'delivered'].includes(status) && unpaidBank(order) && p.paymentStatus !== 'paid') {
        // The money has not arrived as far as the shop knows: only on the owner's word (recorded).
        if (p.shipUnconfirmed !== true) throw bankUnpaidQuestion(order);
        logEvent(order.id, actor, 'ship_unpaid_bank', { via: `status:${status}` });
        auditFn('order.ship_unpaid_bank', { by: actor, orderId: order.id, via: `status:${status}`, total: order.total });
      }
      assertCardAllows(order, status);
      releaseStock(order, status, actor);
      if (status === 'delivered') order.courier.deliveredAt = new Date().toISOString();
      changes.status = { from: order.status, to: status };
      order.status = status;
    }
    if (p.paymentStatus !== undefined && p.paymentStatus !== order.paymentStatus) {
      // Only Stripe's word (the webhook, or asking Stripe) marks a card order paid.
      if (order.paymentMethod === 'online_card') throw new HttpError(409, 'Card payments are recorded by Stripe, not by hand.', {}, { code: 'card_payment' });
      if (!PAYMENT_STATUSES.includes(p.paymentStatus as Order['paymentStatus'])) throw new HttpError(400, 'Unknown payment status.');
      // A bank transfer is marked paid only with "Payment received" (checkBankTransfer: it refuses a
      // cancelled order, closes the private page and is audited before it counts), never by hand here.
      if (order.paymentMethod === 'bank_transfer') {
        throw new HttpError(409, order.bankTransfer?.state === 'paid' ? `${order.id} is already marked as paid.` : 'Use "Payment received" on the order to mark a bank transfer paid.', {}, { code: 'use_bank_check' });
      }
      changes.paymentStatus = { from: order.paymentStatus, to: p.paymentStatus };
      order.paymentStatus = p.paymentStatus as Order['paymentStatus'];
    }
    if (p.adminNotes !== undefined) {
      order.adminNotes = text(p.adminNotes, 'Notes', 1000) || undefined;
      changes.adminNotes = true;
    }
    // "Mark as handled" on something that needed the owner's attention.
    if (p.clearAttention !== undefined) {
      if (p.clearAttention !== true) throw new HttpError(400, 'clearAttention must be true.');
      if (order.attention) {
        getDb().prepare('UPDATE orders SET needs_attention = NULL WHERE id = ?').run(id);
        changes.attentionHandled = order.attention.kind;
        delete order.attention;
      }
    }
    if (Object.keys(changes).length) {
      writeOrder(order);
      logEvent(id, actor, 'updated', changes);
      const { adminNotes: notesChanged, ...rest } = changes;
      auditFn('order.updated', {
        by: actor,
        orderId: id,
        amountFils: fils(order.total),
        paymentMethod: order.paymentMethod,
        ...rest,
        ...(notesChanged ? { adminNotes: { from: notesBefore.slice(0, 300), to: (order.adminNotes ?? '').slice(0, 300) } } : {}),
      });
    }
    return getOrder(id)!;
  });
  invalidateProducts();
  return updated;
}

/** Pieces that could not go back on sale: their size was removed from the product meanwhile. */
interface NotReturned {
  productId: string;
  title: string;
  sizeId: string;
  size: string;
  quantity: number;
}

/**
 * Put pieces of one product and size back on sale. Only onto a size the product still offers: a
 * size removed in the editor keeps no stock row (src/lib/server/products.ts), and making one again
 * here would count pieces that no page, and no stock screen, shows. Those pieces are handed back
 * to the caller to record instead. A product that no longer exists gets nothing, as before.
 */
function putBackOnSale(item: Order['items'][number], quantity: number): NotReturned | null {
  const db = getDb();
  const data = db.prepare('SELECT data FROM products WHERE id = ?').pluck().get(item.productId) as string | undefined;
  if (data === undefined) return null;
  let offered = false;
  try {
    offered = ((JSON.parse(data) as { profiles?: Array<{ id?: string }> }).profiles ?? []).some((p) => p.id === item.profileId);
  } catch {
    offered = false;
  }
  if (!offered) return { productId: item.productId, title: String(item.title ?? '').slice(0, 120), sizeId: item.profileId, size: String(item.profileName ?? item.profileId).slice(0, 60), quantity };
  db.prepare('INSERT INTO product_stock (product_id, size_id, qty) VALUES (?, ?, ?) ON CONFLICT(product_id, size_id) DO UPDATE SET qty = qty + excluded.qty').run(item.productId, item.profileId, quantity);
  return null;
}

/**
 * Said in the order's history and the audit log (inside the caller's transaction: if the audit log
 * can't be written, nothing else is either): N pieces of a removed size were not put back on sale,
 * so the owner knows to count them and add them to a size the product has.
 */
function recordNotReturned(orderId: string, actor: string, lines: NotReturned[]): void {
  if (!lines.length) return;
  const pieces = lines.reduce((n, l) => n + l.quantity, 0);
  logEvent(orderId, actor, 'stock_not_returned', { pieces, items: lines });
  auditOrThrow('order.stock_not_returned', { orderId, by: actor, pieces, why: 'size_removed', items: lines });
}

/**
 * Put a cancelled order's reserved pieces back, size by size. A size the product no longer has
 * gets none (no hidden stock row is made or grown): that is written in the order's history and the
 * audit log instead. Only if they never left: once dispatched, the piece is with the courier
 * (most designs are one of a kind), so the owner adds it back with + when it returns. Called inside
 * the transaction that moves the order to cancelled, once (a cancelled order can't be cancelled again).
 */
function releaseStock(order: Order, to: OrderStatus, actor = 'shop'): void {
  if (to === 'cancelled') returnCreditsIn(order, actor);
  if (to !== 'cancelled' || !(order.status === 'pending_confirmation' || order.status === 'pending_payment' || order.status === 'confirmed')) return;
  const notReturned: NotReturned[] = [];
  for (const item of order.items) {
    const left = putBackOnSale(item, item.quantity);
    if (left) notReturned.push(left);
  }
  recordNotReturned(order.id, actor, notReturned);
}

/**
 * A card order moves only with its payment: not confirmed or booked before Stripe says paid,
 * and a paid one is cancelled through "Cancel & refund" (so the money goes back with it).
 * An unpaid one is cancelled through cancelCardOrder (the payment is stopped at Stripe first).
 */
function assertCardAllows(order: Order, to: OrderStatus): void {
  const state = order.card?.state;
  if (order.paymentMethod !== 'online_card' || !state) return;
  if (state === 'pending' || state === 'failed') {
    throw new HttpError(409, to === 'cancelled' ? 'This card payment is still open: cancel it from the order (it is stopped at Stripe first).' : `${order.id} is waiting for the customer's card payment.`, {}, { code: 'card_unpaid' });
  }
  if (to === 'cancelled' && (state === 'paid' || state === 'refund_pending') && order.status !== 'cancelled') {
    throw new HttpError(409, `${order.id} was paid by card: use “Cancel & refund AED ${order.total}” so the money goes back to the card.`, {}, { code: 'refund_first' });
  }
}

/**
 * Settings → Store & contact "Hold orders until confirmed on WhatsApp": an order asked to
 * confirm is not confirmed or booked until the owner has marked the customer's message as
 * received. Cancelling is always possible.
 */
export function assertNotHeld(order: Order): void {
  // An order from a photo: the amount is the customer's word until the owner confirms it.
  if (order.photoOrder && !order.photoOrder.confirmedAt) {
    throw new HttpError(409, `${order.id} is an order from a photo: check the photos and confirm the amount first (“Confirm amount”).`, {}, { code: 'photo_amount' });
  }
  const check = order.whatsappCheck;
  if (check?.hold && check.status !== 'confirmed') {
    throw new HttpError(409, `${order.id} is held until the customer confirms on WhatsApp. Tap “Confirmed on WhatsApp” once their message has come, or cancel the order.`, {}, { code: 'whatsapp_hold' });
  }
}

export type WhatsAppResult = 'confirmed' | 'mismatch' | 'call' | 'use_sender' | 'correct_phone';

/** Why a cancelled or delivered order can't be confirmed (or its number changed) any more. */
function closedOrderProblem(order: Order): HttpError {
  if (order.status === 'delivered') return new HttpError(409, `${order.id} is already delivered: nothing to confirm or change.`, {}, { code: 'order_closed' });
  const auto = (getDb().prepare("SELECT at FROM order_events WHERE order_id = ? AND event IN ('auto_cancelled_unconfirmed', 'auto_cancelled_unopened') ORDER BY id DESC LIMIT 1").pluck().get(order.id) as string | undefined) ?? null;
  const at = auto ? `${new Date(auto).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} (UAE)` : '';
  return new HttpError(409, auto ? `Auto-cancelled at ${at} — its pieces are back on sale, so ask the customer to place a new order.` : `${order.id} is cancelled — ask the customer to place a new order.`, {}, { code: 'order_closed' });
}

/** The order's phone becomes `to` (validated), the old number kept in its history; audited. Inside the caller's audited transaction. */
function changeOrderPhone(order: Order, to: string, actor: string, why: string, auditFn: (action: string, details: Record<string, unknown>) => void): void {
  const from = order.customer.phone;
  order.customer.phone = to;
  writeOrder(order);
  getDb().prepare('UPDATE orders SET phone = ? WHERE id = ?').run(to, order.id);
  logEvent(order.id, actor, 'phone_changed', { from, to, ...(why === 'owner_correction' ? { correction: true } : {}) });
  auditFn('order.phone_changed', { by: actor, orderId: order.id, from, to, why });
}

/**
 * The owner's one tap: the customer's WhatsApp message came from the number on the order
 * (confirmed), or from another number (mismatch); "Confirmed by phone call" (call: the owner
 * rang the customer, also for an order that could not be asked on WhatsApp); "Use the number it
 * came from" (use_sender: the order's phone becomes the sender's, validated like checkout's, the
 * old number kept in the order's history, then confirmed); or, once confirmed, "Correct the phone
 * number" (correct_phone: undoes a wrong number, the same way). Idempotent: the same answer again
 * changes nothing. Written to the audit log inside the same transaction, so it is never reported
 * done (or saved) without its audit entry. A mismatch can still be corrected to confirmed. A
 * cancelled (perhaps auto-cancelled: its pieces are back on sale) or delivered order is never
 * confirmed or changed (409). Confirming stops the auto-cancel (Settings → Phone check).
 */
export function checkWhatsApp(id: string, result: WhatsAppResult, actor: string, opts: { phone?: string } = {}): { order: Order; changed: boolean } {
  return auditedTransaction((auditOrThrow) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    const check = order.whatsappCheck;
    const closed = order.status === 'cancelled' || order.status === 'delivered';
    const at = new Date().toISOString();

    if (result === 'correct_phone') {
      if (closed) throw closedOrderProblem(order);
      if (!opts.phone) throw new HttpError(400, 'Type the correct phone number.');
      const to = validatePhone(opts.phone);
      if (to === order.customer.phone) return { order, changed: false };
      changeOrderPhone(order, to, actor, 'owner_correction', auditOrThrow);
      bump('orders');
      return { order: getOrder(id)!, changed: true };
    }

    if (!check && result !== 'call') throw new HttpError(409, 'This order was not asked to confirm on WhatsApp.');
    if (result === 'mismatch') {
      if (check!.status === 'mismatch') return { order, changed: false };
      if (check!.status === 'confirmed') throw new HttpError(409, `${order.id} is already confirmed.`);
      if (closed) throw closedOrderProblem(order);
      getDb().prepare("UPDATE orders SET phone_check = 'mismatch', phone_checked_at = ?, phone_checked_by = ?, updated_at = ? WHERE id = ?").run(at, actor, at, id);
      logEvent(id, actor, 'whatsapp_mismatch', { from: check!.status });
      auditOrThrow('order.whatsapp_mismatch', { by: actor, orderId: id, from: check!.status, held: check!.hold });
      bump('orders');
      return { order: getOrder(id)!, changed: true };
    }

    // confirmed, call, use_sender: never on an order that is over (the sweep may have cancelled it
    // and put its pieces back on sale).
    if (closed) throw closedOrderProblem(order);
    if (result === 'call' && !check && (order.customer.phoneVerified || order.status !== 'pending_confirmation')) {
      // Only an order still waiting: asked on WhatsApp (awaiting or mismatch), or one no code proved
      // that could not be asked (no shop number: "call the customer").
      throw new HttpError(409, `${order.id} isn't waiting for a confirmation.`);
    }
    if (result === 'use_sender') {
      if (!opts.phone) throw new HttpError(400, 'Type the number the message came from.');
      const to = validatePhone(opts.phone);
      if (check!.status === 'confirmed' && to === order.customer.phone) return { order, changed: false };
      if (check!.status === 'confirmed') throw new HttpError(409, `${order.id} is already confirmed: use “Correct the phone number” to change it.`);
      if (to !== order.customer.phone) changeOrderPhone(order, to, actor, 'whatsapp_sender', auditOrThrow);
    } else if (check?.status === 'confirmed') {
      return { order, changed: false };
    }
    const from = check?.status ?? 'none';
    const method = result === 'call' ? 'call' : 'whatsapp';
    // An order never asked (no shop number) gets its code now, so every version shows it confirmed.
    const code = check?.code ?? String(crypto.randomInt(0, 10_000)).padStart(4, '0');
    getDb()
      .prepare("UPDATE orders SET wa_code = ?, phone_check = 'confirmed', phone_check_method = ?, phone_checked_at = ?, phone_checked_by = ?, updated_at = ? WHERE id = ?")
      .run(code, method, at, actor, at, id);
    if (order.attention?.kind === 'call_customer') getDb().prepare('UPDATE orders SET needs_attention = NULL WHERE id = ?').run(id);
    logEvent(id, actor, method === 'call' ? 'phone_call_confirmed' : 'whatsapp_confirmed', { from, ...(result === 'use_sender' ? { numberChanged: true } : {}) });
    auditOrThrow(method === 'call' ? 'order.phone_call_confirmed' : 'order.whatsapp_confirmed', { by: actor, orderId: id, from, held: Boolean(check?.hold), method });
    bump('orders');
    return { order: getOrder(id)!, changed: true };
  });
}

/**
 * A cash-on-delivery order whose phone no code proved and that is not yet confirmed (on WhatsApp
 * or by phone call). Shipping it takes the owner's explicit "ship anyway" (they may have called).
 */
export function unconfirmedCod(order: Order): boolean {
  return order.paymentMethod === 'cod' && order.status === 'pending_confirmation' && !order.customer.phoneVerified && order.whatsappCheck?.status !== 'confirmed';
}

/**
 * A bank transfer the shop has not marked paid (an order entered by the owner as a bulk sale keeps
 * its own payment record). Sending it out takes the owner's explicit "ship anyway", recorded.
 */
export function unpaidBank(order: Order): boolean {
  return order.paymentMethod === 'bank_transfer' && order.bankTransfer?.state !== 'paid' && order.paymentStatus !== 'paid' && order.paymentStatus !== 'verified' && !order.bulk && order.status !== 'cancelled' && order.status !== 'delivered';
}

function bankUnpaidQuestion(order: Order): HttpError {
  return new HttpError(409, `${order.id} is paid by bank transfer and is not marked paid yet — send it out anyway?`, {}, { code: 'bank_unpaid' });
}

function shipAnywayQuestion(order: Order): HttpError {
  return new HttpError(409, `This customer hasn't confirmed ${order.id} on WhatsApp yet — ship anyway?`, {}, { code: 'whatsapp_unconfirmed' });
}

/**
 * Inside the caller's audited transaction: the owner chose to ship an unconfirmed order (history
 * and audit, or nothing happens). It also stops the auto-cancel: the owner has decided.
 */
function noteShipAnyway(order: Order, actor: string, via: string, auditFn: (action: string, details: Record<string, unknown>) => void): void {
  getDb().prepare('UPDATE orders SET wa_cancel_at = NULL, wa_unopened_cancel_at = NULL WHERE id = ?').run(order.id);
  logEvent(order.id, actor, 'ship_unconfirmed', { via, check: order.whatsappCheck?.status ?? 'none' });
  auditFn('order.ship_unconfirmed', { by: actor, orderId: order.id, via, check: order.whatsappCheck?.status ?? 'none', autoCancelStopped: Boolean(order.whatsappCheck?.cancelAt || order.whatsappCheck?.openBy) });
}

/**
 * Before a courier is booked (dispatch): an unconfirmed COD order needs `shipUnconfirmed` (the
 * owner's "ship anyway"), recorded in the order's history and the audit log before the booking.
 */
export function assertShipAllowed(orderId: string, actor: string, shipUnconfirmed: boolean): void {
  const order = getOrder(orderId);
  if (order && unpaidBank(order)) {
    if (!shipUnconfirmed) throw bankUnpaidQuestion(order);
    auditedTransaction((auditFn) => {
      const now = getOrder(orderId);
      if (!now || !unpaidBank(now)) return;
      logEvent(orderId, actor, 'ship_unpaid_bank', { via: 'courier' });
      auditFn('order.ship_unpaid_bank', { by: actor, orderId, via: 'courier', total: now.total });
    });
    return;
  }
  if (!order || !unconfirmedCod(order)) return;
  if (!shipUnconfirmed) throw shipAnywayQuestion(order);
  auditedTransaction((auditFn) => {
    // Read again inside the transaction: the sweep may have cancelled it meanwhile.
    const now = getOrder(orderId);
    if (!now || !unconfirmedCod(now)) {
      if (now?.status === 'cancelled') throw new HttpError(409, `${orderId} was cancelled meanwhile: nothing was booked.`);
      return;
    }
    noteShipAnyway(now, actor, 'courier', auditFn);
  });
  bump('orders');
}

/**
 * Settings → Phone check "WhatsApp (free)": orders still not confirmed when their time is up
 * (wa_cancel_at, set at checkout), or sooner when the customer never even opened WhatsApp
 * (wa_unopened_cancel_at), are cancelled and their pieces put back on sale, exactly once (the
 * order is claimed with one conditional UPDATE, so two copies of the shop can't both do it),
 * audited before it counts. Not cancelled: a confirmed order (WhatsApp or phone call), a paid card
 * order, and a bank transfer: one whose screenshot is uploaded or that is paid is left to the owner
 * (its time is cleared), and one with neither is flagged for the owner ("check your bank, then
 * cancel or confirm"), its pieces still held and its private page still open (14 days). Returns
 * how many were cancelled.
 */
export function sweepUnconfirmedOrders(now = Date.now()): number {
  const nowIso = new Date(now).toISOString();
  const due = getDb()
    .prepare(
      `SELECT id FROM orders WHERE wa_cancel_at IS NOT NULL AND wa_cancel_at <= ? AND phone_check IN ('awaiting', 'mismatch')
       UNION SELECT id FROM orders WHERE wa_unopened_cancel_at IS NOT NULL AND wa_unopened_cancel_at <= ? AND phone_check IN ('awaiting', 'mismatch') AND wa_opened_at IS NULL
       LIMIT 100`
    )
    .pluck()
    .all(nowIso, nowIso) as string[];
  let cancelled = 0;
  let flagged = false;
  for (const id of due) {
    try {
      const done = auditedTransaction((auditOrThrow): 'cancelled' | 'flagged' | false => {
        const r = getDb().prepare('SELECT wa_cancel_at, wa_unopened_cancel_at, wa_opened_at, phone_check FROM orders WHERE id = ?').get(id) as
          | { wa_cancel_at: string | null; wa_unopened_cancel_at: string | null; wa_opened_at: string | null; phone_check: string }
          | undefined;
        if (!r || (r.phone_check !== 'awaiting' && r.phone_check !== 'mismatch')) return false;
        const unopened = Boolean(r.wa_unopened_cancel_at && !r.wa_opened_at && r.wa_unopened_cancel_at <= nowIso);
        const expired = Boolean(r.wa_cancel_at && r.wa_cancel_at <= nowIso);
        if (!unopened && !expired) return false;
        const claimed =
          getDb()
            .prepare("UPDATE orders SET wa_cancel_at = NULL, wa_unopened_cancel_at = NULL WHERE id = ? AND wa_cancel_at IS ? AND wa_unopened_cancel_at IS ? AND phone_check IN ('awaiting', 'mismatch')")
            .run(id, r.wa_cancel_at, r.wa_unopened_cancel_at).changes === 1;
        if (!claimed) return false;
        const order = getOrder(id)!;
        const paidCard = order.card?.state === 'paid' || order.card?.state === 'refund_pending' || order.card?.state === 'refunded';
        const bank = order.paymentMethod === 'bank_transfer';
        const transferIn = bank && (order.bankTransfer?.state === 'uploaded' || order.bankTransfer?.state === 'paid' || order.paymentStatus === 'verified' || order.paymentStatus === 'paid');
        if (order.status !== 'pending_confirmation' || paidCard || transferIn) {
          if (transferIn && order.status === 'pending_confirmation') logEvent(id, 'shop', 'auto_cancel_skipped', { why: 'transfer' });
          return false;
        }
        const dueAt = unopened && !expired ? r.wa_unopened_cancel_at! : r.wa_cancel_at ?? r.wa_unopened_cancel_at!;
        const hours = Math.round((Date.parse(dueAt) - Date.parse(order.createdAt)) / 3600_000);
        if (bank) {
          // Never cancelled for this: the customer may be paying (the private page lasts 14 days).
          setAttention(id, 'bank_unconfirmed', `Bank transfer not confirmed after ${hours} h — check your bank, then cancel or confirm. (Its pieces are still held; the customer's payment page stays open until it is paid or cancelled, 14 days at most.)`);
          logEvent(id, 'shop', 'bank_unconfirmed_flagged', { hours, check: order.whatsappCheck?.status });
          auditOrThrow('order.bank_unconfirmed_flagged', { orderId: id, hours, check: order.whatsappCheck?.status, amountFils: fils(order.total), by: 'shop' });
          return 'flagged';
        }
        releaseStock(order, 'cancelled');
        order.status = 'cancelled';
        writeOrder(order);
        const why = unopened && !expired ? 'whatsapp_never_opened' : 'not_confirmed';
        logEvent(id, 'shop', why === 'whatsapp_never_opened' ? 'auto_cancelled_unopened' : 'auto_cancelled_unconfirmed', { hours, check: order.whatsappCheck?.status });
        auditOrThrow('order.auto_cancelled_unconfirmed', { orderId: id, hours, why, check: order.whatsappCheck?.status, amountFils: fils(order.total), by: 'shop' });
        return 'cancelled';
      });
      if (done === 'cancelled') cancelled++;
      if (done === 'flagged') {
        flagged = true;
        notifyAttention(getOrder(id));
      }
    } catch (err) {
      logEvent_('warn', 'unconfirmed_sweep_order_failed', { orderId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (cancelled) invalidateProducts();
  if (cancelled || flagged) bump('orders');
  return cancelled;
}

/**
 * The shop was down (found by the review: orders whose time to confirm ran out during an outage
 * were cancelled 45 s after the start, though nobody could confirm them meanwhile). Deadlines that
 * passed, or pass within the grace, are moved to `graceMs` from now. Audited; returns how many.
 */
export function graceUnconfirmedOrders(graceMs = 60 * 60_000, now = Date.now()): number {
  const until = new Date(now + graceMs).toISOString();
  const moved = inTransaction(() => {
    const db = getDb();
    const a = db.prepare("UPDATE orders SET wa_cancel_at = ? WHERE wa_cancel_at IS NOT NULL AND wa_cancel_at < ? AND phone_check IN ('awaiting', 'mismatch')").run(until, until).changes;
    const b = db.prepare("UPDATE orders SET wa_unopened_cancel_at = ? WHERE wa_unopened_cancel_at IS NOT NULL AND wa_unopened_cancel_at < ? AND phone_check IN ('awaiting', 'mismatch') AND wa_opened_at IS NULL").run(until, until).changes;
    if (a + b) auditOrThrow('orders.unconfirmed_grace', { by: 'shop', deadlinesMoved: a + b, until, reason: 'the shop was not running' });
    return a + b;
  });
  if (moved) bump('orders');
  return moved;
}

let unconfirmedTimer: NodeJS.Timeout | null = null;

/** Start the sweep of unconfirmed orders (every 5 minutes, and once soon after start). Off with UNCONFIRMED_SWEEP_DISABLED=1. */
export function startUnconfirmedSweep(): void {
  if (unconfirmedTimer || process.env.UNCONFIRMED_SWEEP_DISABLED === '1') return;
  const tick = () => {
    try {
      const n = sweepUnconfirmedOrders();
      if (n) logEvent_('info', 'unconfirmed_orders_cancelled', { orders: n });
    } catch (err) {
      logEvent_('warn', 'unconfirmed_sweep_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  };
  setTimeout(tick, 45_000).unref();
  unconfirmedTimer = setInterval(tick, 5 * 60_000);
  unconfirmedTimer.unref();
}

/**
 * The customer tapped "Confirm on WhatsApp": note when their WhatsApp opened, once. Needs the
 * order number and the phone number on it (as Track Order does), so nobody can mark another
 * order. Says nothing about whether the pair matched.
 */
export function markWhatsAppOpened(id: string, phone: string): boolean {
  const at = new Date().toISOString();
  const changed = getDb()
    .prepare("UPDATE orders SET wa_opened_at = ? WHERE id = ? AND phone = ? AND phone_check = 'awaiting' AND wa_opened_at IS NULL")
    .run(at, id.trim().toUpperCase(), phone).changes === 1;
  if (changed) {
    logEvent(id.trim().toUpperCase(), 'customer', 'whatsapp_opened');
    bump('orders');
  }
  return changed;
}

/** Orders still waiting for the customer's WhatsApp message (not cancelled). */
export function awaitingWhatsAppCount(): number {
  return (getDb().prepare("SELECT COUNT(*) AS n FROM orders WHERE phone_check = 'awaiting' AND status <> 'cancelled'").get() as { n: number }).n;
}

/**
 * Record a courier booking result on the order (used by dispatch). The carrier answered after the
 * order was cancelled, or its card payment refunded or not paid (a refund raced the booking): the
 * booking is kept on the order (its AWB is needed to cancel the pickup), the order is not moved,
 * and it is flagged for the owner, audited and alerted.
 */
export function recordBooking(id: string, actor: string, booking: Partial<Order['courier']> & { notes?: string }): Order {
  let raced = false as boolean;
  const saved = inTransaction(() => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    const { notes, ...courier } = booking;
    // A test or practice result never clears what a live attempt left (an unanswered one may exist).
    if (courier.bookingState === undefined) delete courier.bookingState;
    const cardState = order.paymentMethod === 'online_card' ? order.card?.state : undefined;
    const why = order.status === 'cancelled' ? 'the order was cancelled' : order.handedOver ? 'the order was handed over in person' : order.status === 'delivered' ? 'the order was delivered' : cardState !== undefined && cardState !== 'paid' ? `its card payment is ${cardState === 'refund_pending' || cardState === 'refunded' ? 'refunded' : 'not paid'}` : '';
    order.courier = { ...order.courier, ...courier };
    if (notes !== undefined) order.adminNotes = notes || undefined;
    if (!why && (courier.bookingState === 'booked' || courier.simulated)) {
      if (order.status === 'pending_confirmation' || order.status === 'pending_payment') order.status = 'confirmed';
    }
    writeOrder(order);
    logEvent(id, actor, 'courier', { provider: order.courier.provider, awb: order.courier.awbNumber, state: courier.bookingState, simulated: courier.simulated });
    if (why) {
      const awb = order.courier.awbNumber || '';
      const text = `A courier booking${awb ? ` (AWB ${awb})` : ''} came back after ${why}. Cancel that pickup in the carrier's portal so nothing is sent.`;
      setAttention(id, 'booked_after_cancel', text);
      logEvent(id, actor, 'booking_after_cancel', { awb, why });
      auditOrThrow('order.booking_exception', { orderId: id, awb, why, provider: order.courier.provider, by: actor });
      raced = true;
    }
    return getOrder(id)!;
  });
  if (raced) notifyAttention(saved);
  return saved;
}

const STEP_RANK: Partial<Record<OrderStatus, number>> = { confirmed: 0, dispatched: 1, out_for_delivery: 2, delivered: 3 };

/**
 * The carrier answered about this order's parcel (a live Jeebly booking the shop follows): the
 * order moves with it, by itself. Picked up or in transit → dispatched; out for delivery; delivered.
 * Only forwards, only for an order that is confirmed or on its way, only on the carrier's own
 * words for this order's tracking number, and written to the audit log before it counts. Words
 * that say something went wrong never move or cancel anything: the order is flagged for the owner
 * (once per status). Words the shop does not know change nothing. The same answer twice changes
 * nothing.
 */
export function followCarrier(id: string, heard: { awb: string; lastStatus: string; events?: Array<{ status: string; at: string }> }, now = Date.now()): { moved?: OrderStatus; flagged?: boolean } {
  const words = String(heard.lastStatus ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
  const step = carrierStep(words);
  let flagged = false as boolean;
  let moved: OrderStatus | undefined;
  const saved = auditedTransaction((auditFn) => {
    const order = getOrder(id);
    if (!order || !followedByShop(order.courier)) return undefined;
    const c = order.courier;
    // Only the carrier's answer for this order's own tracking number.
    if (heard.awb && heard.awb.toLowerCase() !== c.awbNumber.toLowerCase()) return undefined;
    const at = new Date(now).toISOString();
    const sameWords = (c.carrierStatus ?? '') === words;
    const from = order.status;
    const rank = STEP_RANK[from];
    const open = from === 'confirmed' || from === 'dispatched' || from === 'out_for_delivery';
    const cardOk = order.paymentMethod !== 'online_card' || order.card?.state === 'paid';
    if (step && step !== 'problem' && open && cardOk && !order.handedOver && rank !== undefined && STEP_RANK[step]! > rank) {
      if (step === 'delivered') {
        // The carrier's own time of delivery when it gives one that makes sense; else now.
        const said = Date.parse(heard.events?.find((e) => carrierStep(e.status) === 'delivered')?.at ?? '');
        const booked = Date.parse(c.dispatchedAt ?? order.createdAt);
        c.deliveredAt = Number.isFinite(said) && said <= now + 60_000 && (!Number.isFinite(booked) || said >= booked - 60_000) ? new Date(said).toISOString() : at;
      }
      c.carrierStatus = words;
      c.carrierCheckedAt = at;
      order.status = step;
      moved = step;
      writeOrder(order);
      logEvent(id, 'jeebly', 'carrier_status', { from, to: step, carrier: words, awb: c.awbNumber });
      auditFn('order.carrier_status', { by: 'jeebly', orderId: id, awb: c.awbNumber, carrier: words, status: { from, to: step }, amountFils: fils(order.total), paymentMethod: order.paymentMethod });
      return getOrder(id);
    }
    if (step === 'problem' && open && !sameWords) {
      c.carrierStatus = words;
      c.carrierCheckedAt = at;
      writeOrder(order);
      // Something the owner already has to look at is not written over.
      if (!order.attention) {
        setAttention(id, 'carrier_problem', `Jeebly says “${words}” for this parcel (AWB ${c.awbNumber}). The order was not changed: check with Jeebly, then mark it delivered, book again or cancel it.`);
        flagged = true;
      }
      logEvent(id, 'jeebly', 'carrier_problem', { carrier: words, awb: c.awbNumber, flagged });
      auditFn('order.carrier_problem', { by: 'jeebly', orderId: id, awb: c.awbNumber, carrier: words, flagged });
      return getOrder(id);
    }
    // Nothing to move: what the carrier says is kept for the order card (no audit entry for a look).
    if (words && (!sameWords || now - (Date.parse(c.carrierCheckedAt ?? '') || 0) > 10 * 60_000)) {
      c.carrierStatus = words;
      c.carrierCheckedAt = at;
      writeOrder(order);
    }
    return undefined;
  });
  if (flagged) notifyAttention(saved);
  else if (moved) bump('orders');
  return { ...(moved ? { moved } : {}), ...(flagged ? { flagged } : {}) };
}

/** Courier choices for a tracking number typed in by the owner. */
export const HAND_CARRIERS = ['jeebly', 'echo', 'other'] as const;
export type HandCarrier = (typeof HAND_CARRIERS)[number];
const HAND_STATUSES: OrderStatus[] = ['confirmed', 'dispatched', 'out_for_delivery'];
export const AWB_PATTERN = /^[A-Za-z0-9-]{4,40}$/;
const CARRIER_NAME = /^[\p{L}\p{N}][\p{L}\p{N} &.'-]{1,39}$/u;

/**
 * "Enter tracking number": the owner booked in the carrier's own portal (the API is not set up,
 * or another courier) and types the real AWB in. Checked here: the order's status, the AWB, the
 * courier, and an https link already vetted by the route (assertPublicHttpsUrl). A real booking
 * already on the order is replaced only with `replace` (the owner's confirm). Written to the audit
 * log before it counts; the customer's Track Order then shows it.
 */
export function enterTracking(
  id: string,
  actor: string,
  input: { carrier: HandCarrier; carrierName?: string; awb: string; trackingUrl?: string; replace?: boolean }
): Order {
  if (!HAND_CARRIERS.includes(input.carrier)) throw new HttpError(400, 'Choose Jeebly, Eco Express or another courier.');
  const awb = String(input.awb ?? '').trim();
  if (!AWB_PATTERN.test(awb)) throw new HttpError(400, 'The tracking number is 4 to 40 letters, digits or dashes.');
  const carrierName = input.carrier === 'other' ? String(input.carrierName ?? '').trim() : '';
  if (input.carrier === 'other' && !CARRIER_NAME.test(carrierName)) throw new HttpError(400, "Type the courier's name (2 to 40 letters).");
  const trackingUrl = String(input.trackingUrl ?? '').trim();
  if (trackingUrl && (!trackingUrl.startsWith('https://') || trackingUrl.length > 500)) throw new HttpError(400, 'The tracking link must start with https://.');

  const saved = auditedTransaction((auditFn) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    if (!HAND_STATUSES.includes(order.status)) {
      throw new HttpError(409, `A tracking number can be entered for a confirmed, dispatched or out-for-delivery order; ${order.id} is ${order.status.replace(/_/g, ' ')}.`);
    }
    const before = order.courier;
    const hadReal = before.bookingState === 'booked' && !before.simulated && Boolean(before.awbNumber);
    if (hadReal && before.awbNumber === awb && (before.trackingUrl || '') === trackingUrl && (before.carrierName || '') === carrierName) return order; // the same entry twice
    if (hadReal && input.replace !== true) {
      const name = before.provider === 'manual' ? before.carrierName || 'a courier' : before.provider === 'jeebly' ? 'Jeebly' : 'Eco Express';
      throw new HttpError(
        409,
        `${order.id} is already booked with ${name} (AWB ${before.awbNumber}). Replace it with ${awb}? Cancel the old booking with the courier if it is not used.`,
        {},
        { code: 'tracking_replace', needsReplaceConfirm: true, current: before.awbNumber }
      );
    }
    const provider = input.carrier === 'other' ? 'manual' : input.carrier;
    order.courier = {
      ...before,
      provider,
      carrierName,
      awbNumber: awb,
      trackingUrl,
      // A Jeebly AWB from Jeebly's portal is a live shipment: its label, tracking and cancel work through the API.
      carrierEnv: provider === 'jeebly' ? 'live' : undefined,
      status: 'Booked with the carrier (entered by hand)',
      bookingState: 'booked',
      simulated: false,
      testKind: undefined,
      enteredByHand: true,
      labelGenerated: true,
      dispatchedAt: before.dispatchedAt || new Date().toISOString(),
    };
    auditFn(hadReal ? 'order.tracking_replaced' : 'order.tracking_entered', {
      by: actor,
      orderId: id,
      provider,
      ...(carrierName ? { carrierName } : {}),
      awb,
      link: Boolean(trackingUrl),
      ...(hadReal ? { replaced: before.awbNumber } : {}),
      ...(before.simulated && before.awbNumber ? { replacedTest: before.awbNumber } : {}),
    });
    writeOrder(order);
    logEvent(id, actor, 'tracking_entered', { provider, awb, ...(hadReal ? { replaced: before.awbNumber } : {}) });
    return getOrder(id)!;
  });
  bump('orders');
  return saved;
}

/**
 * The carrier's answer to cancelling a booking (src/lib/server/jeeblyOps.ts, audited there first): on
 * the order's courier status and history. A real booking Jeebly did not cancel flags the order for
 * the owner (cancel it in the portal).
 */
export function noteCarrierCancel(id: string, actor: string, cancelled: boolean, message: string): void {
  let flagged = false as boolean;
  inTransaction(() => {
    const order = getOrder(id);
    if (!order) return;
    order.courier.status = cancelled ? 'Cancelled with the carrier' : 'Not cancelled with the carrier – cancel it in the portal';
    const uncertain = order.courier.bookingState === 'uncertain';
    if (cancelled) order.courier.bookingState = undefined;
    writeOrder(order);
    logEvent(id, actor, 'carrier_cancel', { cancelled, awb: order.courier.awbNumber });
    // Jeebly confirmed the cancel: a "booked after it was cancelled" flag has nothing left to do.
    if (cancelled && order.attention?.kind === 'booked_after_cancel') getDb().prepare('UPDATE orders SET needs_attention = NULL WHERE id = ?').run(id);
    if (!cancelled && (!order.courier.simulated || uncertain)) {
      setAttention(id, 'booked_after_cancel', message.slice(0, 400));
      flagged = true;
    }
  });
  if (flagged) notifyAttention(getOrder(id));
  else bump('orders');
}

/** Flag an order for the owner (shown in the hub until "Mark as handled"). Inside the caller's transaction. */
function setAttention(id: string, kind: OrderAttention['kind'], text: string): void {
  getDb().prepare('UPDATE orders SET needs_attention = ? WHERE id = ?').run(JSON.stringify({ kind, text, at: new Date().toISOString() }), id);
}

/** Tell the owner (email to the admin address when mail is set up); never throws or waits. */
function notifyAttention(order: Order | undefined): void {
  bump('orders');
  if (!order?.attention) return;
  const { id } = order;
  const { text } = order.attention;
  void import('./adminAlerts').then(({ alertOwner }) => alertOwner(`Order ${id} needs your attention`, `${text}\n\nOpen the Admin Hub → Orders → ${id}.`)).catch(() => undefined);
}

/** Orders flagged for the owner (not yet marked as handled). */
export function ordersNeedingAttention(): number {
  return getDb().prepare('SELECT COUNT(*) FROM orders WHERE needs_attention IS NOT NULL').pluck().get() as number;
}

// ── Card payments (Stripe) ──────────────────────────────────────────────────
//
// Only Stripe's word moves a card order: its signed webhook (src/app/api/stripe/webhook), or this
// server asking Stripe (src/lib/server/payments.ts). Each change below is one transaction with its
// conditions in the UPDATE (so it happens once, even with two copies of the shop running), and is
// written to the audit log before it counts: if the log can't be written, nothing is saved and
// Stripe (or the next check) tries again.

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');


/** What Stripe says about a PaymentIntent (amount in fils; never what a browser says). */
export interface IntentFacts {
  id: string;
  amount: number;
  currency: string;
  /** metadata.orderId, set by this server when it made the intent. */
  orderId?: string;
  /** "Apple Pay · Visa •••• 4242", when known. */
  label?: string;
}

/** A Stripe event, applied once: its id is recorded in the same transaction as its effect. */
export interface StripeEventRef {
  id: string;
  type: string;
}

export type CardOutcome = 'paid' | 'paid_after_cancel' | 'already' | 'mismatch' | 'unknown' | 'failed' | 'cancelled' | 'refunded' | 'refund_pending' | 'refund_failed' | 'partial' | 'ignored' | 'duplicate' | 'disputed';

function applyOnce(event: StripeEventRef | undefined, orderId: string | null, fn: () => CardOutcome): CardOutcome {
  return inTransaction(() => {
    const db = getDb();
    if (event) {
      const fresh = db.prepare('INSERT INTO stripe_events (id, type, order_id, at, outcome) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING').run(event.id, event.type, orderId, new Date().toISOString(), 'applying').changes === 1;
      if (!fresh) return 'duplicate';
    }
    const outcome = fn();
    if (event) db.prepare('UPDATE stripe_events SET outcome = ? WHERE id = ?').run(outcome, event.id);
    return outcome;
  });
}

/** The PaymentIntent Stripe made for this order, and a hash of its client secret (the paying browser's proof). */
export function recordCardIntent(id: string, ref: string, clientSecret: string, livemode?: boolean): void {
  const r = getDb()
    .prepare("UPDATE orders SET payment_ref = ?, card_secret_hash = ?, card_livemode = COALESCE(?, card_livemode) WHERE id = ? AND card_state IN ('pending', 'failed') AND (payment_ref IS NULL OR payment_ref = ?)")
    .run(ref, sha256(clientSecret), livemode === undefined ? null : livemode ? 1 : 0, id, ref);
  if (r.changes !== 1) throw new HttpError(409, 'This card payment can no longer be started. Please start checkout again.', {}, { code: 'card_closed' });
  logEvent(id, 'stripe', 'card_intent', { ref });
  // Best effort: nothing is paid yet (payment.paid is audited before it counts).
  audit('payment.card_started', { orderId: id, ref, ...(livemode === undefined ? {} : { mode: livemode ? 'live' : 'test' }) });
}

/** Does this client secret belong to this order (the browser paying for it holds it)? */
export function cardSecretMatches(id: string, clientSecret: unknown): boolean {
  if (typeof clientSecret !== 'string' || !clientSecret || clientSecret.length > 300) return false;
  const row = getDb().prepare('SELECT card_secret_hash FROM orders WHERE id = ?').get(id) as { card_secret_hash: string | null } | undefined;
  if (!row?.card_secret_hash) return false;
  return crypto.timingSafeEqual(Buffer.from(row.card_secret_hash, 'hex'), Buffer.from(sha256(clientSecret), 'hex'));
}

export function orderByPaymentRef(ref: string): Order | undefined {
  return parse(getDb().prepare(`SELECT ${COLUMNS} FROM orders WHERE payment_ref = ?`).get(ref) as Row | undefined);
}

/** Card orders still unpaid, made before `before` (ISO): the sweep cancels them. */
export function unpaidCardOrders(before: string): Array<{ id: string; ref: string | null }> {
  return (
    getDb().prepare("SELECT id, payment_ref FROM orders WHERE card_state IN ('pending', 'failed') AND created_at < ? ORDER BY created_at LIMIT 100").all(before) as Array<{ id: string; payment_ref: string | null }>
  ).map((r) => ({ id: r.id, ref: r.payment_ref }));
}

/** Did Stripe take exactly this order's total, in AED, on the intent this server made for it? */
export function intentMatches(order: Order, pi: IntentFacts): boolean {
  // An extra to collect is added only after the card payment (setExtraCharge): the card took the total without it.
  return order.paymentMethod === 'online_card' && order.card?.ref === pi.id && pi.orderId === order.id && pi.currency === 'aed' && pi.amount === fils(order.total) - fils(order.extraCharge?.amount ?? 0);
}

/**
 * Stripe says the payment succeeded. Idempotent: an order already paid (or refunded) stays as it is,
 * and an event seen before changes nothing. A mismatch (another amount, currency or intent) is
 * recorded and audited, never counted as paid. Paid after the order was cancelled (only possible
 * around a rollback): recorded as paid, so the owner refunds it from the hub.
 */
export function markCardPaid(orderId: string, pi: IntentFacts, actor: string, event?: StripeEventRef): CardOutcome {
  const outcome = applyOnce(event, orderId, () => {
    const order = getOrder(orderId);
    if (!order || !order.card) return 'unknown';
    // Paid already on this very payment (Stripe sends an event again): nothing to check or change.
    const settled = order.card.state === 'paid' || order.card.state === 'refund_pending' || order.card.state === 'refunded';
    if (settled && order.card.ref === pi.id && pi.orderId === order.id && pi.amount === fils(order.card.paidAmount ?? 0)) return 'already';
    if (!intentMatches(order, pi)) {
      logEvent(orderId, actor, 'card_mismatch', { ref: pi.id, amount: aed(pi.amount), currency: pi.currency });
      auditOrThrow('payment.mismatch', { orderId, ref: pi.id, amountFils: pi.amount, currency: pi.currency, expectedFils: fils(order.total), via: actor });
      return 'mismatch';
    }
    if (order.card.state === 'paid' || order.card.state === 'refund_pending' || order.card.state === 'refunded') return 'already';
    const at = new Date().toISOString();
    const changed = getDb()
      .prepare("UPDATE orders SET card_state = 'paid', paid_fils = ?, paid_at = ?, card_label = ? WHERE id = ? AND card_state IN ('pending', 'failed', 'canceled')")
      .run(pi.amount, at, pi.label?.slice(0, 80) || null, orderId).changes;
    if (changed !== 1) return 'already';
    const late = order.status === 'cancelled';
    order.paymentStatus = 'paid';
    if (order.status === 'pending_payment') order.status = 'pending_confirmation';
    writeOrder(order);
    logEvent(orderId, actor, late ? 'card_paid_after_cancel' : 'card_paid', { ref: pi.id, amount: aed(pi.amount), label: pi.label });
    auditOrThrow(late ? 'payment.paid_after_cancel' : 'payment.paid', { orderId, ref: pi.id, amountFils: pi.amount, via: actor, ...(event ? { event: event.id } : {}) });
    // Paid though the order was cancelled: the money is the customer's to get back. Said to the owner.
    if (late) setAttention(orderId, 'paid_after_cancel', `AED ${aed(pi.amount)} was paid by card after this order was cancelled. Refund it (“Cancel & refund”), or check with the customer.`);
    return late ? 'paid_after_cancel' : 'paid';
  });
  if (outcome === 'paid' || outcome === 'paid_after_cancel') bump('orders');
  if (outcome === 'paid_after_cancel') notifyAttention(getOrder(orderId));
  return outcome;
}

/** A try was declined: noted, and the customer may try again until the order times out. Never un-pays. */
export function markCardFailed(orderId: string, pi: { id: string; declineCode?: string }, actor: string, event?: StripeEventRef): CardOutcome {
  return applyOnce(event, orderId, () => {
    const order = getOrder(orderId);
    if (!order?.card || order.card.ref !== pi.id) return 'unknown';
    if (order.card.state !== 'pending' && order.card.state !== 'failed') return 'ignored';
    const changed = getDb().prepare("UPDATE orders SET card_state = 'failed' WHERE id = ? AND card_state = 'pending'").run(orderId).changes;
    logEvent(orderId, actor, 'card_declined', pi.declineCode ? { reason: pi.declineCode.slice(0, 40) } : undefined);
    auditOrThrow('payment.card_declined', { orderId, ref: pi.id, via: actor, ...(pi.declineCode ? { declineCode: pi.declineCode.slice(0, 40) } : {}), ...(event ? { event: event.id } : {}) });
    if (changed) bump('orders');
    return 'failed';
  });
}

/**
 * An unpaid card order is over (Stripe cancelled the payment, the customer left checkout, it timed
 * out, or the owner cancelled it): cancelled, and its pieces back on sale, exactly once (the UPDATE
 * only matches an open payment). The caller has stopped the payment at Stripe first, so it can't
 * be paid later.
 */
export function cancelCardOrder(orderId: string, actor: string, reason: string, event?: StripeEventRef, attention?: { kind: OrderAttention['kind']; text: string }): CardOutcome {
  const outcome = applyOnce(event, orderId, () => {
    const changed = getDb().prepare("UPDATE orders SET card_state = 'canceled' WHERE id = ? AND card_state IN ('pending', 'failed')").run(orderId).changes;
    if (changed !== 1) return 'ignored';
    const order = getOrder(orderId)!;
    if (order.status !== 'cancelled') {
      releaseStock(order, 'cancelled');
      order.status = 'cancelled';
      writeOrder(order);
    }
    if (attention) setAttention(orderId, attention.kind, attention.text);
    logEvent(orderId, actor, 'card_cancelled', { reason });
    auditOrThrow('payment.card_cancelled', { orderId, reason, by: actor, ...(event ? { event: event.id } : {}) });
    return 'cancelled';
  });
  if (outcome === 'cancelled') {
    invalidateProducts();
    if (attention) notifyAttention(getOrder(orderId));
  }
  return outcome;
}

/** What is left to refund of a paid card order, in fils (paid, less any refund already made). */
export function refundableFils(order: Order): number {
  // A payment moved to another order (moveCredit) is not refunded too.
  return Math.max(0, fils(order.card?.paidAmount ?? 0) - fils(order.card?.refundedAmount ?? 0) - creditOutFils(order));
}

// ── The refunds ledger ──────────────────────────────────────────────────────

export interface RefundRow {
  orderId: string;
  /** Fils; negative when a refund failed afterwards (the money came back to the shop). */
  amountFils: number;
  at: string;
  source: 'stripe' | 'hub';
  stripeRefundId: string | null;
  /** Filled in from an order refunded before the ledger existed: the date is the best known one. */
  dateApprox: boolean;
}

/**
 * Bring the refunds ledger (card_refunds) to `totalFils` refunded so far for this order: one row
 * for the difference, dated now (a negative one when a refund failed). Called in the transaction
 * that changes the order's refunded amount, so the two always agree. A Stripe refund id is kept
 * once per direction (a refund, and its reversal if it failed).
 */
function ledgerRefund(orderId: string, totalFils: number, source: RefundRow['source'], refundId?: string | null): number {
  const db = getDb();
  const sum = db.prepare('SELECT COALESCE(SUM(amount_fils), 0) FROM card_refunds WHERE order_id = ?').pluck().get(orderId) as number;
  const delta = totalFils - sum;
  if (!delta) return 0;
  let id = refundId ?? null;
  if (id && db.prepare(`SELECT 1 FROM card_refunds WHERE stripe_refund_id = ? AND amount_fils ${delta > 0 ? '>' : '<'} 0`).get(id)) id = null;
  db.prepare('INSERT INTO card_refunds (order_id, amount_fils, at, source, stripe_refund_id) VALUES (?, ?, ?, ?, ?)').run(orderId, delta, new Date().toISOString(), source, id);
  // A credit note for it (or a negative one for a refund that failed), when the order has a tax invoice.
  syncVatDocumentsQuietly(orderId);
  return delta;
}

const LEDGER_GAPS = `
  SELECT o.id, o.refunded_at, o.updated_at,
    CASE WHEN o.card_state = 'refunded' THEN COALESCE(o.refunded_fils, o.paid_fils, 0) ELSE COALESCE(o.refunded_fils, 0) END AS want,
    COALESCE((SELECT SUM(r.amount_fils) FROM card_refunds r WHERE r.order_id = o.id), 0) AS have
  FROM orders o
  WHERE o.payment_method = 'online_card' AND (o.refunded_fils IS NOT NULL OR o.card_state = 'refunded' OR EXISTS (SELECT 1 FROM card_refunds r WHERE r.order_id = o.id))`;

/**
 * Orders refunded before the ledger existed (or by an older version during an update's overlap):
 * one row each for what the ledger is missing, dated when the order says it was refunded (or last
 * changed), marked approximate. Idempotent: an order whose ledger already adds up is left alone.
 */
export function backfillRefundLedger(): number {
  type Gap = { id: string; refunded_at: string | null; updated_at: string; want: number; have: number };
  const gaps = () => (getDb().prepare(LEDGER_GAPS).all() as Gap[]).filter((g) => g.want !== g.have);
  if (!gaps().length) return 0;
  const added = inTransaction(() => {
    const insert = getDb().prepare("INSERT INTO card_refunds (order_id, amount_fils, at, source, date_approx) VALUES (?, ?, ?, 'stripe', 1)");
    const found = gaps();
    for (const g of found) insert.run(g.id, g.want - g.have, g.refunded_at || g.updated_at);
    return found.length;
  });
  if (added) logEvent_('info', 'refund_ledger_filled_in', { orders: added });
  return added;
}

/** Every row of the refunds ledger, oldest first. */
export function refundLedger(): RefundRow[] {
  return (getDb().prepare('SELECT order_id, amount_fils, at, source, stripe_refund_id, date_approx FROM card_refunds ORDER BY at, id').all() as Array<{ order_id: string; amount_fils: number; at: string; source: RefundRow['source']; stripe_refund_id: string | null; date_approx: number }>).map((r) => ({
    orderId: r.order_id,
    amountFils: r.amount_fils,
    at: r.at,
    source: r.source,
    stripeRefundId: r.stripe_refund_id,
    dateApprox: r.date_approx === 1,
  }));
}

/** Stripe says how much of the charge is refunded so far (e.g. a partial refund in its dashboard): noted. */
export function noteRefundedSoFar(orderId: string, refundedFils: number): void {
  // Money back to a customer is in the audit log before it is on the order (or neither is), and a
  // commit that fails after the entry is written gets its "rolled back" entry.
  const changed = auditedTransaction((auditOrThrow) => {
    const before = getDb().prepare('SELECT refunded_fils FROM orders WHERE id = ?').pluck().get(orderId) as number | null | undefined;
    if (getDb().prepare('UPDATE orders SET refunded_fils = ? WHERE id = ? AND COALESCE(refunded_fils, 0) <> ?').run(refundedFils, orderId, refundedFils).changes !== 1) return false;
    ledgerRefund(orderId, refundedFils, 'stripe');
    auditOrThrow('payment.refunded_so_far', { orderId, fromFils: before ?? 0, toFils: refundedFils, via: 'stripe' });
    return true;
  });
  if (changed) bump('orders');
}

/**
 * "Cancel & refund" from the hub, with Stripe's answer to the refund: refunded (Stripe says
 * succeeded) or refund pending (its webhook says when), and the order is cancelled (pieces back on
 * sale if they never left). Full refunds only. The same refund again changes nothing.
 */
export function recordCardRefund(orderId: string, refund: { id: string; status: string; amount: number }, actor: string, expectedFils?: number): { order: Order; outcome: CardOutcome } {
  const result = inTransaction(() => {
    const order = getOrder(orderId);
    if (!order?.card) throw new HttpError(404, 'Order not found.');
    if (order.card.state === 'refunded' || (order.card.state === 'refund_pending' && order.card.refundRef === refund.id)) return { order, outcome: 'already' as CardOutcome };
    if (order.card.state !== 'paid' && order.card.state !== 'refund_pending') throw new HttpError(409, 'Only a paid card order can be refunded.');
    // What was left to refund (paid, less a partial refund already made in Stripe's dashboard).
    const left = expectedFils ?? refundableFils(order);
    if (refund.amount !== left || left <= 0) {
      throw new HttpError(502, 'Stripe answered with a different refund amount. Check the payment in your Stripe dashboard.');
    }
    const done = refund.status === 'succeeded';
    // What has gone back to the card once this refund is through: everything paid, less what was moved onto another order.
    const paidFils = fils(order.card.paidAmount ?? 0) - creditOutFils(order);
    getDb()
      .prepare("UPDATE orders SET card_state = ?, refund_ref = ?, refunded_at = ?, refunded_fils = ? WHERE id = ? AND card_state IN ('paid', 'refund_pending')")
      .run(done ? 'refunded' : 'refund_pending', refund.id, done ? new Date().toISOString() : null, done ? paidFils : paidFils - left || null, orderId);
    // In the ledger once Stripe says the money went back (a pending one when its webhook says so).
    ledgerRefund(orderId, done ? paidFils : paidFils - left, done ? 'hub' : 'stripe', done ? refund.id : null);
    if (order.status !== 'cancelled' && order.status !== 'delivered') {
      releaseStock(order, 'cancelled');
      order.status = 'cancelled';
      writeOrder(order);
    }
    logEvent(orderId, actor, done ? 'card_refunded' : 'card_refund_pending', { ref: refund.id, amount: aed(refund.amount) });
    auditOrThrow(done ? 'payment.refunded' : 'payment.refund_pending', { orderId, refund: refund.id, amountFils: refund.amount, by: actor });
    return { order: getOrder(orderId)!, outcome: (done ? 'refunded' : 'refund_pending') as CardOutcome };
  });
  invalidateProducts();
  bump('orders');
  return result;
}

/** A real (or unanswered) Jeebly booking that cancelling the order must cancel with Jeebly too. */
export function jeeblyToCancel(order: Order): boolean {
  const c = order.courier;
  return c.provider === 'jeebly' && ((c.bookingState === 'booked' && Boolean(c.awbNumber) && !c.simulated) || c.bookingState === 'uncertain');
}

/**
 * Stripe says a charge was refunded (its webhook; also refunds made in the Stripe dashboard).
 * A full refund marks the order refunded, once; a partial one is only noted (the shop refunds in full).
 */
export function markCardRefunded(ref: string, charge: { amount: number; amountRefunded: number; refundId?: string }, actor: string, event?: StripeEventRef): CardOutcome {
  const found = orderByPaymentRef(ref);
  const outcome = applyOnce(event, found?.id ?? null, () => {
    const order = found && getOrder(found.id);
    if (!order?.card) return 'unknown';
    if (order.card.state === 'refunded') return 'already';
    // The refund's event came before the payment's (Stripe does not promise the order): not used
    // up as "ignored", or the order would later count as paid though the money went back. Refused,
    // so Stripe sends it again, after the payment is recorded.
    if (order.card.state === 'pending' || order.card.state === 'failed') throw new HttpError(503, 'The payment is not recorded yet.');
    if (order.card.state !== 'paid' && order.card.state !== 'refund_pending') return 'ignored';
    if (charge.amountRefunded < (order.card.paidAmount !== undefined ? fils(order.card.paidAmount) : charge.amount)) {
      // A partial refund (Stripe's dashboard): noted, so "Cancel & refund" offers only what is left.
      if (order.card.state === 'paid' && fils(order.card.refundedAmount ?? 0) !== charge.amountRefunded) {
        getDb().prepare('UPDATE orders SET refunded_fils = ? WHERE id = ?').run(charge.amountRefunded, order.id);
        ledgerRefund(order.id, charge.amountRefunded, 'stripe', charge.refundId);
        auditOrThrow('payment.refunded_so_far', { orderId: order.id, ref, fromFils: fils(order.card.refundedAmount ?? 0), toFils: charge.amountRefunded, via: actor, ...(event ? { event: event.id } : {}) });
      }
      logEvent(order.id, actor, 'card_partly_refunded', { amount: aed(charge.amountRefunded) });
      return 'partial';
    }
    getDb()
      .prepare("UPDATE orders SET card_state = 'refunded', refunded_at = ?, refunded_fils = ?, refund_ref = COALESCE(refund_ref, ?) WHERE id = ? AND card_state IN ('paid', 'refund_pending')")
      .run(new Date().toISOString(), charge.amountRefunded, charge.refundId ?? null, order.id);
    // The hub's own refund (pending until now), or one made in Stripe's dashboard.
    ledgerRefund(order.id, charge.amountRefunded, order.card.refundRef ? 'hub' : 'stripe', order.card.refundRef ?? charge.refundId);
    // Refunded in full (also from Stripe's dashboard): the order is cancelled, its pieces back on
    // sale if they never left, exactly once (a cancelled or delivered order stays as it is).
    if (order.status !== 'cancelled' && order.status !== 'delivered') {
      releaseStock(order, 'cancelled');
      order.status = 'cancelled';
      writeOrder(order);
      // Its Jeebly booking is cancelled with Jeebly next (once Stripe is answered: the webhook
      // route), flagged until Jeebly confirms, so a cancel that never runs is not missed.
      if (jeeblyToCancel(order)) {
        setAttention(order.id, 'booked_after_cancel', `Refunded in Stripe, so the order was cancelled: its Jeebly booking${order.courier.awbNumber ? ` (AWB ${order.courier.awbNumber})` : ''} is being cancelled with Jeebly. If this note stays, check the Jeebly portal for reference ${order.id} and cancel it there.`);
      }
    }
    logEvent(order.id, actor, 'card_refunded', { amount: aed(charge.amountRefunded) });
    auditOrThrow('payment.refunded', { orderId: order.id, ref, amountFils: charge.amountRefunded, via: actor, ...(event ? { event: event.id } : {}) });
    return 'refunded';
  });
  if (outcome === 'refunded') {
    invalidateProducts();
    bump('orders');
  }
  return outcome;
}

/**
 * Stripe says a refund failed after all (charge.refund.updated / refund.failed: e.g. the card was
 * closed). The order goes back to paid (the money is still with the shop), audited, flagged and the
 * owner told: refund it again, or another way. Once per refund (the state only moves from refunded
 * or refund pending, for this refund).
 */
export function markRefundFailed(ref: string, refund: { id: string; amount: number; reason?: string }, actor: string, event?: StripeEventRef): CardOutcome {
  const found = orderByPaymentRef(ref);
  const outcome = applyOnce(event, found?.id ?? null, () => {
    const order = found && getOrder(found.id);
    if (!order?.card) return 'unknown';
    if ((order.card.state !== 'refunded' && order.card.state !== 'refund_pending') || (order.card.refundRef && order.card.refundRef !== refund.id)) return 'ignored';
    // What stays refunded once this one failed (a partial refund made before it still counts).
    const stillRefunded = Math.max(0, (order.card.state === 'refunded' ? fils(order.card.refundedAmount ?? order.card.paidAmount ?? 0) : fils(order.card.refundedAmount ?? 0) + refund.amount) - refund.amount);
    const changed = getDb()
      .prepare("UPDATE orders SET card_state = 'paid', refunded_at = NULL, refund_ref = NULL, refunded_fils = ? WHERE id = ? AND card_state IN ('refunded', 'refund_pending')")
      .run(stillRefunded || null, order.id).changes;
    if (changed !== 1) return 'ignored';
    // A refund already booked comes off again, on the day it failed (a negative row).
    ledgerRefund(order.id, stillRefunded, 'stripe', refund.id);
    const text = `Stripe could not refund AED ${aed(refund.amount)} to the customer's card${refund.reason ? ` (${refund.reason.replace(/_/g, ' ')})` : ''}: the money is still in your Stripe account. Refund it again, or pay the customer back another way.`;
    setAttention(order.id, 'refund_failed', text);
    logEvent(order.id, actor, 'card_refund_failed', { refund: refund.id, amount: aed(refund.amount), reason: refund.reason });
    auditOrThrow('payment.refund_failed', { orderId: order.id, ref, refund: refund.id, amountFils: refund.amount, reason: refund.reason, via: actor, ...(event ? { event: event.id } : {}) });
    return 'refund_failed';
  });
  if (outcome === 'refund_failed') notifyAttention(found && getOrder(found.id));
  return outcome;
}

/**
 * Stripe says the customer's bank disputed the payment (a chargeback): flagged on the order and
 * emailed to the owner, once per event, audited. Nothing else changes: the dispute is answered in
 * Stripe's dashboard, and if it is lost Stripe's refund event follows.
 */
export function markCardDisputed(ref: string, dispute: { id: string; amount: number; reason?: string; withdrawn?: boolean }, actor: string, event?: StripeEventRef): CardOutcome {
  const found = orderByPaymentRef(ref);
  const outcome = applyOnce(event, found?.id ?? null, () => {
    const order = found && getOrder(found.id);
    if (!order?.card) return 'unknown';
    const text = `The customer's bank disputed this card payment (AED ${aed(dispute.amount)}${dispute.reason ? `, ${dispute.reason.replace(/_/g, ' ')}` : ''})${dispute.withdrawn ? ' and Stripe has taken the money back for now' : ''}. Answer it in your Stripe dashboard (Disputes) before the deadline shown there, and do not send the parcel until it is settled.`;
    setAttention(order.id, 'card_dispute', text);
    logEvent(order.id, actor, 'card_disputed', { dispute: dispute.id, amount: aed(dispute.amount), reason: dispute.reason, withdrawn: Boolean(dispute.withdrawn) });
    auditOrThrow('payment.disputed', { orderId: order.id, ref, dispute: dispute.id, amountFils: dispute.amount, reason: dispute.reason, withdrawn: Boolean(dispute.withdrawn), via: actor, ...(event ? { event: event.id } : {}) });
    return 'disputed';
  });
  if (outcome === 'disputed') notifyAttention(found && getOrder(found.id));
  return outcome;
}

/** How many refunds of this order failed (each new try gets its own idempotency key). */
export function failedRefunds(orderId: string): number {
  return getDb().prepare("SELECT COUNT(*) FROM order_events WHERE order_id = ? AND event = 'card_refund_failed'").pluck().get(orderId) as number;
}

/**
 * The owner cancels a paid card order whose payment the Stripe account now saved can't see (the
 * keys were switched between test and live, or removed): no refund goes through the shop, the owner
 * refunds it in the Stripe dashboard of the account it was paid to. Audited before it counts; the
 * order is cancelled (its pieces back if they never left) and flagged until marked handled. Once.
 */
export function cancelPaidWithoutStripe(orderId: string, actor: string, why: string): Order {
  const result = inTransaction(() => {
    const order = getOrder(orderId);
    if (!order?.card) throw new HttpError(404, 'Order not found.');
    if (order.card.refundOutsideAt) return order;
    if (order.card.state !== 'paid') throw new HttpError(409, 'Only a paid card order can be cancelled this way.');
    if (order.status === 'delivered') throw new HttpError(409, 'This order was delivered: refund it from your Stripe dashboard if the parcel comes back.');
    auditOrThrow('payment.cancelled_without_refund', { orderId, ref: order.card.ref, amountFils: refundableFils(order), why, by: actor });
    const at = new Date().toISOString();
    getDb().prepare("UPDATE orders SET refund_outside_at = ? WHERE id = ? AND card_state = 'paid' AND refund_outside_at IS NULL").run(at, orderId);
    if (order.status !== 'cancelled') {
      releaseStock(order, 'cancelled');
      order.status = 'cancelled';
      writeOrder(order);
    }
    setAttention(
      orderId,
      'refund_outside_stripe',
      `Cancelled without a refund through the shop (${why}). Refund AED ${aed(refundableFils(order))} (payment ${order.card.ref ?? ''}) in the Stripe dashboard of the account it was paid to${order.card.mode ? ` (${order.card.mode} mode)` : ''}.`
    );
    logEvent(orderId, actor, 'card_cancelled_without_refund', { why, ref: order.card.ref });
    return getOrder(orderId)!;
  });
  invalidateProducts();
  bump('orders');
  return result;
}

/** Card orders still open (unpaid, or paid and not yet delivered or cancelled), by Stripe mode. */
export function openCardOrders(): { test: number; live: number; unknown: number } {
  const rows = getDb()
    .prepare("SELECT card_livemode AS m, COUNT(*) AS n FROM orders WHERE card_state IN ('pending', 'failed') OR (card_state IN ('paid', 'refund_pending') AND status NOT IN ('delivered', 'cancelled')) GROUP BY card_livemode")
    .all() as Array<{ m: number | null; n: number }>;
  const out = { test: 0, live: 0, unknown: 0 };
  for (const r of rows) out[r.m === 1 ? 'live' : r.m === 0 ? 'test' : 'unknown'] += r.n;
  return out;
}

/** How it was paid ("Apple Pay · Visa •••• 4242"), from Stripe, once known. */
export function setCardLabel(orderId: string, label: string): void {
  if (getDb().prepare('UPDATE orders SET card_label = ? WHERE id = ? AND card_label IS NULL').run(label.slice(0, 80), orderId).changes) bump('orders');
}

/** Card takings between two times (ISO), for the daily summary: paid, and refunded. */
export function cardTakings(from: string, to: string): { paid: number; paidFils: number; refunded: number; refundedFils: number } {
  const db = getDb();
  const paid = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(paid_fils), 0) AS f FROM orders WHERE paid_at >= ? AND paid_at < ? AND card_state IN ('paid', 'refund_pending', 'refunded')").get(from, to) as { n: number; f: number };
  // Refunds by the day the money went back (the ledger: partial ones too, less any that failed).
  const refunded = db.prepare('SELECT COUNT(DISTINCT CASE WHEN amount_fils > 0 THEN order_id END) AS n, COALESCE(SUM(amount_fils), 0) AS f FROM card_refunds WHERE at >= ? AND at < ?').get(from, to) as { n: number; f: number };
  return { paid: paid.n, paidFils: paid.f, refunded: refunded.n, refundedFils: refunded.f };
}

// ── What customers may see ──────────────────────────────────────────────────

/** A placed order as shown to the customer who placed it (no internal notes). */
export function customerView(order: Order) {
  const { adminNotes: _notes, paymentReceiptUrl: _receipt, whatsappCheck: _check, card: _card, bankTransfer: _bank, attention: _attention, ...rest } = order;
  void _attention;
  void _notes;
  void _receipt;
  void _check;
  void _card;
  void _bank;
  return {
    ...rest,
    // The printable receipt (a tax invoice once VAT is on and it is issued): the customer's own private link.
    documentPath: documentPath(order.id),
    documentLabel: orderVat(order.id) ? 'Tax invoice' : 'Receipt',
    courier: trackingView(order),
    ...(order.whatsappCheck ? { whatsappCheck: whatsAppView(order.whatsappCheck) } : {}),
    ...(order.card ? { card: cardView(order.card) } : {}),
    ...(order.bankTransfer ? { bankTransfer: bankView(order.bankTransfer) } : {}),
    ...(order.photoOrder ? { photoOrder: photoView(order.photoOrder) } : {}),
  };
}

/** The customer's side of an order from a photo: the amount they typed, and whether the shop has confirmed it (not who). */
export function photoView(p: PhotoOrder): Pick<PhotoOrder, 'photos' | 'pieces' | 'agreedTotal' | 'note'> & { amountConfirmed: boolean; fixedPrice?: true } {
  return { photos: p.photos, pieces: p.pieces, agreedTotal: p.agreedTotal, ...(p.note ? { note: p.note } : {}), amountConfirmed: Boolean(p.confirmedAt), ...(p.dealId ? { fixedPrice: true as const } : {}) };
}

/** The customer's side of a bank transfer: where it stands, and their own private page while it is open. */
export function bankView(bank: NonNullable<Order['bankTransfer']>): Pick<NonNullable<Order['bankTransfer']>, 'state' | 'uploads' | 'payPath'> {
  return { state: bank.state, uploads: bank.uploads, ...(bank.payPath ? { payPath: bank.payPath } : {}) };
}

/** The customer's side of a card payment: paid or not, and how (no Stripe references). */
export function cardView(card: CardPayment): Pick<CardPayment, 'state' | 'label'> {
  return { state: card.state, ...(card.label ? { label: card.label } : {}) };
}

/** The customer's side of the WhatsApp confirmation (not who confirmed it). */
function whatsAppView(check: NonNullable<Order['whatsappCheck']>) {
  return { status: check.status, code: check.code, hold: check.hold, ...(check.cancelAt ? { cancelAt: check.cancelAt } : {}), ...(check.openBy ? { openBy: check.openBy } : {}) };
}

function trackingView(order: Order) {
  const c = order.courier;
  // Only a real booking reaches the customer: a test (sandbox or practice) AWB is not a shipment.
  // Nor a booking that was cancelled (the order cancelled, or handed over in person instead).
  const gone = order.status === 'cancelled' || Boolean(order.handedOver) || c.status === 'Cancelled with the carrier';
  const real = !c.simulated && c.bookingState !== 'uncertain' && Boolean(c.awbNumber) && !gone;
  return {
    awbNumber: real ? c.awbNumber : '',
    trackingUrl: real ? c.trackingUrl : '',
    // The courier's name is not shown to customers (the tracking link is enough), except with a
    // link the owner typed in themselves (another courier's page needs its name).
    ...(real && c.enteredByHand && c.trackingUrl ? { carrier: c.provider === 'manual' ? c.carrierName || '' : c.provider === 'jeebly' ? 'Jeebly' : 'Eco Express' } : {}),
    status: real ? (order.status === 'delivered' ? 'Delivered' : 'Booked with the courier') : CUSTOMER_STATUS[order.status],
    dispatchedAt: c.dispatchedAt,
    deliveredAt: c.deliveredAt,
  };
}

/** What Track Order says about delivery while there is no real tracking number. */
const CUSTOMER_STATUS: Record<OrderStatus, string> = {
  pending_payment: 'Waiting for payment',
  pending_confirmation: 'Order placed – awaiting confirmation',
  confirmed: 'Confirmed – being prepared for delivery',
  dispatched: 'With our delivery team',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

/**
 * Track Order: needs both the order number and the phone number on it (the one on it now, or one
 * it had before the owner changed it: "Use the number it came from", a correction). Shows status
 * and delivery only: no address, email or full name.
 */
export function lookupOrder(id: string, phone: string) {
  const order = getOrder(id.trim().toUpperCase());
  if (!order) return null;
  if (order.customer.phone !== phone && !hadPhone(order.id, phone)) return null;
  return trackingSummary(order);
}

/** The order the private tracking link opens (/track/<token>), shown like Track Order's. */
export function lookupTracked(token: unknown) {
  const id = openTrackOrderId(token);
  const order = id ? getOrder(id) : undefined;
  return order ? trackingSummary(order) : null;
}

/** What Track Order shows: first name, area, pieces and the courier's tracking; never the address or phone. */
function trackingSummary(order: Order) {
  return {
    id: order.id,
    createdAt: order.createdAt,
    status: order.status,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    total: order.total,
    firstName: order.customer.fullName.split(/\s+/)[0],
    emirate: order.customer.emirate,
    area: order.customer.area,
    items: order.items.map((i) => ({ title: i.title, image: i.image, profileName: i.profileName, ...(i.dimensions ? { dimensions: i.dimensions } : {}), color: i.color, quantity: i.quantity, totalPrice: i.totalPrice })),
    courier: trackingView(order),
    ...(order.whatsappCheck ? { whatsappCheck: whatsAppView(order.whatsappCheck) } : {}),
    ...(order.card ? { card: cardView(order.card) } : {}),
    ...(order.bankTransfer ? { bankTransfer: bankView(order.bankTransfer) } : {}),
    ...(order.photoOrder ? { photoOrder: photoView(order.photoOrder) } : {}),
  };
}

/** The number was on the order before the owner changed it (its phone_changed history). */
function hadPhone(orderId: string, phone: string): boolean {
  return Boolean(
    getDb()
      .prepare("SELECT 1 FROM order_events WHERE order_id = ? AND event = 'phone_changed' AND (json_extract(detail, '$.from') = ? OR json_extract(detail, '$.to') = ?) LIMIT 1")
      .get(orderId, phone, phone)
  );
}

// ── Customers (admin CRM), built from orders ────────────────────────────────

export function listCustomers(): Customer[] {
  const byPhone = new Map<string, Customer>();
  // Oldest first, so the latest order's name and address win.
  for (const o of allOrders().reverse()) {
    const c = byPhone.get(o.customer.phone) ?? {
      id: `cust-${o.customer.phone.replace(/\D/g, '')}`,
      fullName: o.customer.fullName,
      phone: o.customer.phone,
      email: o.customer.email,
      emirate: o.customer.emirate,
      area: o.customer.area,
      totalOrders: 0,
      totalSpent: 0,
      lastOrderDate: o.createdAt,
      defaultAddress: { buildingVilla: '', flatVillaNo: '', streetAddress: '' },
    };
    c.fullName = o.customer.fullName;
    c.email = o.customer.email || c.email;
    c.emirate = o.customer.emirate;
    c.area = o.customer.area;
    c.lastOrderDate = o.createdAt;
    c.defaultAddress = {
      buildingVilla: o.customer.buildingVilla,
      flatVillaNo: o.customer.flatVillaNo,
      streetAddress: o.customer.streetAddress,
      landmark: o.customer.landmark,
    };
    if (o.status !== 'cancelled') {
      c.totalOrders += 1;
      c.totalSpent = aed(fils(c.totalSpent) + fils(o.total));
    }
    byPhone.set(o.customer.phone, c);
  }
  return [...byPhone.values()].sort((a, b) => b.lastOrderDate.localeCompare(a.lastOrderDate));
}

export interface CustomerPage {
  customers: Customer[];
  /** Every customer the shop has (not only the ones matching the search). */
  total: number;
  /** The `offset` of the next page, or null when this was the last. */
  next: number | null;
}

/**
 * A page of customers (one per phone, the latest order's name and address, cancelled orders not
 * counted), newest order first, worked out by the database: no order is read into the hub for it.
 * `q` looks in the name, phone, emirate and area. The same figures as listCustomers() (the backup's
 * customers.csv), which reads every order.
 */
export function customersPage({ q = '', offset = 0, limit = 60 }: { q?: string; offset?: number; limit?: number } = {}): CustomerPage {
  const n = Math.min(Math.max(1, Math.floor(limit) || 60), 200);
  const skip = Math.min(Math.max(0, Math.floor(offset) || 0), 1_000_000);
  const text = q.trim().slice(0, 60);
  const digits = /^[\d\s+()-]+$/.test(text) ? text.replace(/\D/g, '').replace(/^0+/, '') : '';
  const like = likeText(text);
  const db = getDb();
  // SQLite gives the other columns of the row MAX() picked: the customer's latest order.
  const rows = db
    .prepare(
      `WITH c AS (
         SELECT phone, data, MAX(created_at) AS last,
           SUM(status <> 'cancelled') AS n,
           SUM(CASE WHEN status <> 'cancelled' THEN CAST(ROUND(json_extract(data, '$.total') * 100) AS INTEGER) ELSE 0 END) AS spent
         FROM orders GROUP BY phone)
       SELECT phone, data, last, n, spent FROM c
       WHERE ? = '' OR json_extract(data, '$.customer.fullName') LIKE ? ESCAPE '\\' OR json_extract(data, '$.customer.emirate') LIKE ? ESCAPE '\\'
         OR json_extract(data, '$.customer.area') LIKE ? ESCAPE '\\' OR (? <> '' AND phone LIKE ? ESCAPE '\\')
       ORDER BY last DESC, phone LIMIT ? OFFSET ?`
    )
    .all(text, like, like, like, digits, likeText(digits), n + 1, skip) as Array<{ phone: string; data: string; last: string; n: number; spent: number }>;
  const emailOf = db.prepare("SELECT json_extract(data, '$.customer.email') AS email FROM orders WHERE phone = ? AND COALESCE(json_extract(data, '$.customer.email'), '') <> '' ORDER BY created_at DESC LIMIT 1");
  const customers = rows.slice(0, n).map((r): Customer => {
    const c = (JSON.parse(r.data) as Order).customer;
    return {
      id: `cust-${r.phone.replace(/\D/g, '')}`,
      fullName: c.fullName,
      phone: r.phone,
      email: c.email || (emailOf.get(r.phone) as { email?: string } | undefined)?.email || undefined,
      emirate: c.emirate,
      area: c.area,
      totalOrders: r.n,
      totalSpent: aed(r.spent),
      lastOrderDate: r.last,
      defaultAddress: { buildingVilla: c.buildingVilla, flatVillaNo: c.flatVillaNo, streetAddress: c.streetAddress, landmark: c.landmark },
    };
  });
  const total = (db.prepare('SELECT COUNT(DISTINCT phone) AS n FROM orders').get() as { n: number }).n;
  return { customers, total, next: rows.length > n ? skip + n : null };
}

/** Every order of one customer (by phone), newest first, a page at a time: the Customers tab's history. */
export function customerOrders(phone: string, { before, limit = 30 }: { before?: string; limit?: number } = {}): { orders: Order[]; next: string | null } {
  const n = Math.min(Math.max(1, Math.floor(limit) || 30), 100);
  const from = parseCursor(before);
  const rows = (
    from
      ? getDb().prepare(`SELECT ${COLUMNS}, created_at FROM orders WHERE phone = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ${NEWEST} LIMIT ?`).all(phone, from.at, from.at, from.id, n + 1)
      : getDb().prepare(`SELECT ${COLUMNS}, created_at FROM orders WHERE phone = ? ${NEWEST} LIMIT ?`).all(phone, n + 1)
  ) as Array<Row & { created_at: string }>;
  return { orders: rows.slice(0, n).map(fromRow), next: rows.length > n ? cursorOf(rows[n - 1]) : null };
}

// ── Bulk orders (Money → Invoices) ──────────────────────────────────────────

/** The line's product id on a bulk order: not a catalogue product (nothing is reserved or put back). */
export const BULK_PRODUCT_ID = 'bulk-order';
export const BULK_LIMITS = { lines: 50, quantity: 100_000, unitAed: 1_000_000, totalAed: 5_000_000, description: 160 };
const BULK_PAID = ['cash', 'bank_transfer', 'card', 'cheque', 'unpaid'] as const;
const BULK_FIELDS = ['customer', 'lines', 'deliveryFee', 'discount', 'date', 'paidWith', 'reference', 'delivered', 'note'];
const BULK_CUSTOMER = ['fullName', 'company', 'trn', 'phone', 'email', 'emirate', 'area', 'address'];

/** An amount in AED: a number or text ("1,250.50"), two decimals at most, 0 to max. In fils. */
function bulkFils(v: unknown, field: string, max: number, { required = false } = {}): number {
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${field} is required.`);
    return 0;
  }
  const t = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.replace(/,/g, '').trim() : '';
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) throw new HttpError(400, `${field}: an amount in AED, like 125 or 99.50.`);
  const [w, d = ''] = t.split('.');
  const f = Number(w) * 100 + Number(d.padEnd(2, '0'));
  if (f > max * 100) throw new HttpError(400, `${field}: at most AED ${max.toLocaleString('en-US')}.`);
  return f;
}

/**
 * A bulk order the owner received outside the shop (a hotel, a company, a reseller): the customer,
 * the lines as typed (description, quantity, unit price), delivery and a discount, the date of the
 * sale and how it was paid (or not yet). It is an order like the shop's own: it counts in the sales
 * (Money → Reports), its invoice is the same, it is backed up; its lines touch no stock (sold from
 * stock: Inventory → stock → "Sold offline"). Every amount is worked out here in fils. One key makes
 * at most one order (a double tap returns the first). Audited in the same transaction.
 */
export function createBulkOrder(body: Obj, actor: string, idempotencyKey: string): { order: Order; created: boolean } {
  const unknown = Object.keys(body).filter((k) => !BULK_FIELDS.includes(k));
  if (unknown.length) throw new HttpError(400, `Unknown field: ${unknown[0].slice(0, 40)}.`);
  const c = body.customer;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new HttpError(400, 'The customer is required.');
  const cu = c as Obj;
  const extra = Object.keys(cu).filter((k) => !BULK_CUSTOMER.includes(k));
  if (extra.length) throw new HttpError(400, `Unknown customer field: ${extra[0].slice(0, 40)}.`);
  const fullName = text(cu.fullName, 'Customer name', 120, { required: true });
  const company = text(cu.company, 'Company', 120);
  const trn = text(cu.trn, 'TRN', 20);
  if (trn && !/^\d{15}$/.test(trn.replace(/[\s-]/g, ''))) throw new HttpError(400, 'TRN: the 15 digits of the customer’s UAE tax registration number.');
  const rawPhone = text(cu.phone, 'Phone', 32, { required: true });
  // A UAE number written the local way (04 123 4567, 050 123 4567) gets +971; others need their country code.
  const digits = rawPhone.replace(/[^\d+]/g, '');
  const phone = normalizePhoneNumber(/^0[1-9]/.test(digits) ? `+971${digits.slice(1)}` : rawPhone);
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new HttpError(400, 'Phone: a full number, e.g. +971 50 123 4567.');
  const email = text(cu.email, 'Email', 254);
  if (email && !isCustomerEmail(email)) throw new HttpError(400, 'Email: one address, like name@company.com.');
  const emirate = text(cu.emirate, 'Emirate', 30, { required: true });
  if (!(EMIRATES_LIST as string[]).includes(emirate)) throw new HttpError(400, 'Emirate: one of the seven.');
  const area = text(cu.area, 'Area', 100);
  const address = text(cu.address, 'Address', 300);

  if (!Array.isArray(body.lines) || !body.lines.length) throw new HttpError(400, 'Add at least one line.');
  if (body.lines.length > BULK_LIMITS.lines) throw new HttpError(400, `At most ${BULK_LIMITS.lines} lines.`);
  const lines = body.lines.map((l, i) => {
    if (!l || typeof l !== 'object' || Array.isArray(l)) throw new HttpError(400, `Line ${i + 1} is not a line.`);
    const lo = l as Obj;
    const bad = Object.keys(lo).filter((k) => !['description', 'quantity', 'unitPrice'].includes(k));
    if (bad.length) throw new HttpError(400, `Line ${i + 1}: unknown field ${bad[0].slice(0, 40)}.`);
    const description = text(lo.description, `Line ${i + 1}: description`, BULK_LIMITS.description, { required: true });
    const q = typeof lo.quantity === 'string' ? Number(lo.quantity) : lo.quantity;
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > BULK_LIMITS.quantity) throw new HttpError(400, `Line ${i + 1}: the quantity is a whole number from 1 to ${BULK_LIMITS.quantity.toLocaleString('en-US')}.`);
    const unit = bulkFils(lo.unitPrice, `Line ${i + 1}: unit price`, BULK_LIMITS.unitAed, { required: true });
    return { description, quantity: q, unit, total: unit * q };
  });
  const subtotalFils = lines.reduce((s, l) => s + l.total, 0);
  const deliveryFils = bulkFils(body.deliveryFee, 'Delivery', 100_000);
  const discountFils = bulkFils(body.discount, 'Discount', BULK_LIMITS.totalAed);
  const totalFils = subtotalFils + deliveryFils - discountFils;
  if (totalFils < 1) throw new HttpError(400, 'The total must be more than zero (the discount is more than the lines).');
  if (totalFils > BULK_LIMITS.totalAed * 100) throw new HttpError(400, `The total is over AED ${BULK_LIMITS.totalAed.toLocaleString('en-US')}: check the quantities and prices.`);

  const today = uaeDate(Date.now());
  const date = body.date === undefined || body.date === '' ? today : text(body.date, 'Date', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '2015-01-01' || date > today || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))) throw new HttpError(400, 'Date: the day of the sale, not after today.');
  const paidWith = body.paidWith as (typeof BULK_PAID)[number];
  if (!BULK_PAID.includes(paidWith)) throw new HttpError(400, 'Paid with: cash, bank transfer, card, cheque, or not paid yet.');
  const reference = text(body.reference, 'Payment reference', 80);
  const note = text(body.note, 'Note', 500);
  if (body.delivered !== undefined && typeof body.delivered !== 'boolean') throw new HttpError(400, 'delivered must be true or false.');
  const delivered = body.delivered !== false;
  const key = text(idempotencyKey, 'Key', 80, { required: true });
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new HttpError(400, 'key is required (one per save).');
  if (vatSettings().enabled) throw new HttpError(409, 'With VAT on, a bulk order needs a tax invoice with its VAT: not available here yet. Ask your accountant to issue it.', {}, { code: 'bulk_vat' });

  return auditedTransaction((auditOrThrow) => {
    const prior = parse(getDb().prepare(`SELECT ${COLUMNS} FROM orders WHERE idempotency_key = ?`).get(`bulk-${key}`) as Row | undefined);
    if (prior) return { order: prior, created: false };
    let id = newOrderId();
    while (getOrder(id)) id = newOrderId();
    const now = new Date().toISOString();
    // The sale's own day (noon in the UAE), so it is counted in the right month in Money → Reports.
    const createdAt = date === today ? now : new Date(`${date}T08:00:00Z`).toISOString();
    const paid = paidWith !== 'unpaid';
    const order = {
      id,
      createdAt,
      customer: {
        fullName,
        phone,
        ...(email ? { email } : {}),
        emirate: emirate as Emirate,
        area,
        streetAddress: address,
        buildingVilla: '',
        flatVillaNo: '',
        ...(company ? { company } : {}),
        ...(trn ? { trn: trn.replace(/[\s-]/g, '') } : {}),
      },
      items: lines.map((l) => ({
        productId: BULK_PRODUCT_ID,
        title: l.description,
        image: '',
        profileId: 'bulk',
        profileName: '',
        mattressSize: '',
        fittedSheet: '',
        flatSheet: '',
        pillowcases: '',
        unitPrice: aed(l.unit),
        quantity: l.quantity,
        totalPrice: aed(l.total),
        productType: 'bulk' as const,
      })),
      subtotal: aed(subtotalFils),
      deliveryFee: aed(deliveryFils),
      codFee: 0,
      discount: aed(discountFils),
      total: aed(totalFils),
      // Cash is booked with cash on delivery, the rest with bank transfers (Reports by payment method).
      paymentMethod: paidWith === 'cash' ? 'cod' : 'bank_transfer',
      paymentStatus: paid ? 'paid' : 'pending',
      status: delivered ? 'delivered' : 'confirmed',
      source: { source: 'bulk' },
      bulk: { by: actor, at: now, paidWith, ...(reference ? { reference } : {}), ...(note ? { note } : {}) },
      ...(note ? { adminNotes: note } : {}),
      courier: {
        provider: 'manual',
        serviceType: 'Scheduled',
        awbNumber: '',
        trackingUrl: '',
        status: delivered ? 'Delivered (bulk order)' : 'Bulk order – to deliver',
        pickupDate: delivered ? date : uaeDate(Date.now(), 1),
        weightKg: 0,
        pieces: lines.reduce((s, l) => s + l.quantity, 0),
        labelGenerated: false,
        codAmountCollected: 0,
        ...(delivered ? { deliveredAt: createdAt } : {}),
      },
    } as unknown as Order;
    writeOrder(order, `bulk-${key}`);
    logEvent(id, actor, 'bulk_created', { totalFils, lines: lines.length, paidWith, date });
    auditOrThrow('order.bulk_created', { by: actor, orderId: id, totalFils, lines: lines.length, paidWith, date, delivered });
    return { order: getOrder(id)!, created: true };
  });
}

/** The bulk orders (newest first), for Money → Invoices. Past orders from a sheet are not listed there (Money → Past orders). */
export function listBulkOrders(limit = 200): Order[] {
  return (getDb().prepare(`SELECT ${COLUMNS} FROM orders WHERE json_extract(data, '$.bulk') IS NOT NULL AND json_extract(data, '$.imported') IS NULL ORDER BY created_at DESC LIMIT ?`).all(Math.min(Math.max(1, limit), 1000)) as Row[]).map(fromRow);
}

// ── Past orders from a sheet (Money → Past orders) ──────────────────────────

/** One past order, already checked (src/lib/orderImport.ts checkImport): amounts in fils, the day in the UAE. */
export interface PastOrderInput {
  /** What makes it the same order when the sheet is uploaded again: at most one order per key. */
  key: string;
  row: number;
  ref: string;
  date: string;
  name: string;
  phone: string;
  email: string;
  emirate: string;
  area: string;
  address: string;
  lines: Array<{ title: string; size: string; colour: string; quantity: number; unitFils: number }>;
  deliveryFils: number;
  discountFils: number;
  paidWith: 'cash' | 'bank_transfer' | 'card' | 'cheque' | 'unpaid';
  reference: string;
  channel: string;
  status: 'delivered' | 'to_deliver' | 'cancelled';
  notes: string;
}

const PAST_KEY = /^import-[0-9a-f]{40}$/;

/** The order already made from each of these keys (an earlier import of the same sheet). */
export function pastOrdersByKey(keys: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const find = getDb().prepare('SELECT id FROM orders WHERE idempotency_key = ?');
  for (const k of keys) {
    const r = find.get(k) as { id: string } | undefined;
    if (r) out.set(k, r.id);
  }
  return out;
}

/** An order of the shop's own (not a past order) for the same phone, UAE day and total: the sheet's order may already be here. */
export function shopOrderLike(phone: string, date: string, totalFils: number): string | null {
  const from = new Date(`${date}T00:00:00+04:00`).toISOString();
  const to = new Date(Date.parse(from) + 86_400_000).toISOString();
  const r = getDb()
    .prepare("SELECT id FROM orders WHERE phone = ? AND total_fils = ? AND created_at >= ? AND created_at < ? AND json_extract(data, '$.imported') IS NULL ORDER BY created_at LIMIT 1")
    .get(phone, totalFils, from, to) as { id: string } | undefined;
  return r?.id ?? null;
}

/**
 * Past orders from the owner's sheet, saved together or not at all. Each is an order like a bulk
 * order (createBulkOrder): counted in the sales on the day it was sold, its customer in Customers,
 * its lines as written, no stock touched, nothing sent to the customer, no courier booked, no
 * invoice number used. A key that already has an order is left alone (the same sheet uploaded
 * twice adds nothing). Every value was checked before (checkImport) and is checked again here;
 * every amount is whole fils. One audit entry for the import, written in the same transaction.
 */
export function createImportedOrders(list: PastOrderInput[], actor: string, batch: string): { created: string[]; already: string[]; totalFils: number } {
  if (!/^imp-[0-9a-z-]{8,40}$/.test(batch)) throw new HttpError(400, 'batch is not valid.');
  if (!list.length) throw new HttpError(400, 'There is nothing to import.');
  if (list.length > 5000) throw new HttpError(400, 'At most 5,000 orders in one import.');
  if (vatSettings().enabled) throw new HttpError(409, 'With VAT on, an order needs a tax invoice with its VAT: past orders cannot be imported here. Ask your accountant how to record them.', {}, { code: 'import_vat' });
  const today = uaeDate(Date.now());
  for (const o of list) {
    const at = `Row ${o.row}`;
    if (!PAST_KEY.test(o.key)) throw new HttpError(400, `${at}: key is not valid.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date) || o.date < '2015-01-01' || o.date > today || !Number.isFinite(Date.parse(`${o.date}T00:00:00Z`))) throw new HttpError(400, `${at}: the date is not valid.`);
    if (!o.name || o.name.length > 120) throw new HttpError(400, `${at}: the customer’s name is required.`);
    if (!/^\+[1-9]\d{7,14}$/.test(o.phone)) throw new HttpError(400, `${at}: the phone number is not valid.`);
    if (o.email && !isCustomerEmail(o.email)) throw new HttpError(400, `${at}: the email is not valid.`);
    if (!(EMIRATES_LIST as string[]).includes(o.emirate)) throw new HttpError(400, `${at}: the emirate is not valid.`);
    if (!BULK_PAID.includes(o.paidWith)) throw new HttpError(400, `${at}: how it was paid is not valid.`);
    if (!['delivered', 'to_deliver', 'cancelled'].includes(o.status)) throw new HttpError(400, `${at}: the status is not valid.`);
    if (!o.lines.length || o.lines.length > BULK_LIMITS.lines) throw new HttpError(400, `${at}: 1 to ${BULK_LIMITS.lines} items in one order.`);
    for (const l of o.lines) {
      if (!l.title || l.title.length > BULK_LIMITS.description) throw new HttpError(400, `${at}: the item is required.`);
      if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > BULK_LIMITS.quantity) throw new HttpError(400, `${at}: the quantity is not valid.`);
      if (!Number.isInteger(l.unitFils) || l.unitFils < 0 || l.unitFils > BULK_LIMITS.unitAed * 100) throw new HttpError(400, `${at}: the price is not valid.`);
    }
    for (const f of [o.deliveryFils, o.discountFils]) if (!Number.isInteger(f) || f < 0 || f > BULK_LIMITS.totalAed * 100) throw new HttpError(400, `${at}: an amount is not valid.`);
    const total = o.lines.reduce((s, l) => s + l.unitFils * l.quantity, 0) + o.deliveryFils - o.discountFils;
    if (total < 0 || total > BULK_LIMITS.totalAed * 100) throw new HttpError(400, `${at}: the total is not valid.`);
  }

  return auditedTransaction((auditOrThrow) => {
    const created: string[] = [];
    const already: string[] = [];
    let totalFils = 0;
    const now = new Date().toISOString();
    const byKey = getDb().prepare('SELECT id FROM orders WHERE idempotency_key = ?');
    for (const o of list) {
      const prior = byKey.get(o.key) as { id: string } | undefined;
      if (prior) {
        already.push(prior.id);
        continue;
      }
      let id = newOrderId();
      while (getOrder(id)) id = newOrderId();
      const subtotalFils = o.lines.reduce((s, l) => s + l.unitFils * l.quantity, 0);
      const orderFils = subtotalFils + o.deliveryFils - o.discountFils;
      // The sale's own day (noon in the UAE), so it is counted in the right month in Money → Reports.
      const createdAt = new Date(`${o.date}T08:00:00Z`).toISOString();
      const delivered = o.status === 'delivered';
      const cancelled = o.status === 'cancelled';
      const paid = o.paidWith !== 'unpaid' && !cancelled;
      const order = {
        id,
        createdAt,
        customer: {
          fullName: o.name,
          phone: o.phone,
          ...(o.email ? { email: o.email } : {}),
          emirate: o.emirate as Emirate,
          area: o.area.slice(0, 100),
          streetAddress: o.address.slice(0, 300),
          buildingVilla: '',
          flatVillaNo: '',
        },
        items: o.lines.map((l) => ({
          productId: BULK_PRODUCT_ID,
          title: l.title,
          image: '',
          profileId: 'bulk',
          profileName: l.size.slice(0, 40),
          mattressSize: '',
          fittedSheet: '',
          flatSheet: '',
          pillowcases: '',
          ...(l.colour ? { color: l.colour.slice(0, 40) } : {}),
          unitPrice: aed(l.unitFils),
          quantity: l.quantity,
          totalPrice: aed(l.unitFils * l.quantity),
          productType: 'bulk' as const,
        })),
        subtotal: aed(subtotalFils),
        deliveryFee: aed(o.deliveryFils),
        codFee: 0,
        discount: aed(o.discountFils),
        total: aed(orderFils),
        // Cash is booked with cash on delivery, the rest with bank transfers (Reports by payment method).
        paymentMethod: o.paidWith === 'cash' ? 'cod' : 'bank_transfer',
        paymentStatus: paid ? 'paid' : 'pending',
        status: cancelled ? 'cancelled' : delivered ? 'delivered' : 'confirmed',
        source: { source: o.channel ? o.channel.slice(0, 40).toLowerCase() : 'past order', campaign: 'imported from a sheet' },
        bulk: { by: actor, at: now, paidWith: cancelled ? 'unpaid' : o.paidWith, ...(o.reference ? { reference: o.reference.slice(0, 80) } : {}), ...(o.notes ? { note: o.notes.slice(0, 500) } : {}) },
        imported: { batch, at: now, by: actor, row: o.row, ...(o.ref ? { ref: o.ref.slice(0, 40) } : {}), ...(o.channel ? { channel: o.channel.slice(0, 40) } : {}) },
        ...(o.notes || o.ref ? { adminNotes: [o.ref ? `Your order no. ${o.ref.slice(0, 40)}` : '', o.notes.slice(0, 500)].filter(Boolean).join(' · ') } : {}),
        courier: {
          provider: 'manual',
          serviceType: 'Scheduled',
          awbNumber: '',
          trackingUrl: '',
          status: cancelled ? 'Cancelled (past order)' : delivered ? 'Delivered (past order)' : 'Past order – to deliver',
          pickupDate: o.date,
          weightKg: 0,
          pieces: o.lines.reduce((s, l) => s + l.quantity, 0),
          labelGenerated: false,
          codAmountCollected: 0,
          ...(delivered ? { deliveredAt: createdAt } : {}),
        },
      } as unknown as Order;
      writeOrder(order, o.key);
      logEvent(id, actor, 'imported', { batch, row: o.row, totalFils: orderFils, lines: o.lines.length, paidWith: o.paidWith, date: o.date, status: o.status });
      created.push(id);
      if (!cancelled) totalFils += orderFils;
    }
    if (created.length) auditOrThrow('order.imported', { by: actor, batch, orders: created.length, already: already.length, totalFils, first: created[0], last: created[created.length - 1] });
    return { created, already, totalFils };
  });
}

export interface ImportBatch {
  batch: string;
  at: string;
  by: string;
  orders: number;
  totalFils: number;
  from: string;
  to: string;
  /** Orders of it changed since (an invoice issued, a status changed, an edit): Undo leaves those. */
  touched: number;
}

const UNTOUCHED = `(SELECT COUNT(*) FROM order_events e WHERE e.order_id = o.id) = 1
  AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id)
  AND NOT EXISTS (SELECT 1 FROM courier_shipments c WHERE c.order_id = o.id)`;

/** The imports made so far (newest first), each with what it added. */
export function listImportBatches(): ImportBatch[] {
  const rows = getDb()
    .prepare(
      `SELECT json_extract(o.data, '$.imported.batch') AS batch, MIN(json_extract(o.data, '$.imported.at')) AS at, MIN(json_extract(o.data, '$.imported.by')) AS by,
         COUNT(*) AS orders, SUM(CASE WHEN o.status <> 'cancelled' THEN o.total_fils ELSE 0 END) AS total, MIN(o.created_at) AS first, MAX(o.created_at) AS last,
         SUM(CASE WHEN ${UNTOUCHED} THEN 0 ELSE 1 END) AS touched
       FROM orders o WHERE json_extract(o.data, '$.imported.batch') IS NOT NULL GROUP BY batch ORDER BY at DESC LIMIT 200`
    )
    .all() as Array<{ batch: string; at: string; by: string; orders: number; total: number; first: string; last: string; touched: number }>;
  return rows.map((r) => ({ batch: r.batch, at: r.at, by: r.by, orders: r.orders, totalFils: r.total, from: uaeDate(Date.parse(r.first)), to: uaeDate(Date.parse(r.last)), touched: r.touched }));
}

/**
 * Undo an import: its orders are removed, as if the sheet had never been uploaded (the sheet can be
 * corrected and uploaded again). Only orders nobody has touched since are removed: one with an
 * invoice, a courier record or any change after the import stays (cancel it like any order).
 * Audited in the same transaction; asking again removes nothing more.
 */
export function undoImportBatch(batch: string, actor: string): { removed: number; kept: number } {
  if (!/^imp-[0-9a-z-]{8,40}$/.test(batch)) throw new HttpError(400, 'batch is not valid.');
  return auditedTransaction((auditOrThrow) => {
    const db = getDb();
    const all = (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE json_extract(data, '$.imported.batch') = ?").get(batch) as { n: number }).n;
    if (!all) throw new HttpError(404, 'That import was not found (it may already be undone).');
    const ids = (db.prepare(`SELECT o.id FROM orders o WHERE json_extract(o.data, '$.imported.batch') = ? AND ${UNTOUCHED}`).all(batch) as Array<{ id: string }>).map((r) => r.id);
    const totalFils = ids.length ? (db.prepare(`SELECT COALESCE(SUM(total_fils), 0) AS t FROM orders WHERE id IN (${ids.map(() => '?').join(',')}) AND status <> 'cancelled'`).get(...ids) as { t: number }).t : 0;
    const dropEvents = db.prepare('DELETE FROM order_events WHERE order_id = ?');
    const dropVat = db.prepare('DELETE FROM order_vat WHERE order_id = ?');
    const dropOrder = db.prepare('DELETE FROM orders WHERE id = ?');
    for (const id of ids) {
      dropEvents.run(id);
      dropVat.run(id);
      dropOrder.run(id);
    }
    if (ids.length) {
      auditOrThrow('order.import_undone', { by: actor, batch, removed: ids.length, kept: all - ids.length, totalFils });
      bump('orders');
    }
    return { removed: ids.length, kept: all - ids.length };
  });
}

// ── Handed over in person ───────────────────────────────────────────────────

/**
 * "Handed over in person": the owner gave the order to the customer (collected, or brought by hand),
 * so no courier is involved. The order goes straight to delivered, from any open status; for cash on
 * delivery the cash taken is recorded (what was due on delivery) and the order marked paid, unless
 * the owner says it is not paid yet. An order booked with a courier is handed over only once that
 * booking is cancelled: by Jeebly (the route cancels it first, through its API) or, with
 * { courierCancelled: true }, by the owner in the courier's portal (recorded as the owner's word).
 * Refused for a card payment Stripe has not confirmed, or an order from a photo whose amount is not
 * confirmed. The customer was there, so a WhatsApp confirmation still open does not hold it back.
 * Audited in the same transaction; asking again changes nothing.
 */
const HANDOVER_FIELDS = ['cashReceived', 'note', 'cancelCourier', 'courierCancelled'];

/** A real courier booking still stands (not a test, not cancelled with the carrier). */
export function courierStillBooked(order: Order): boolean {
  const c = order.courier;
  if (c.simulated || c.status === 'Cancelled with the carrier') return false;
  // A booking request the carrier never answered may have gone through, even with no AWB yet.
  if (c.bookingState === 'uncertain') return true;
  if (!c.awbNumber) return false;
  return c.bookingState === 'booked' || Boolean(c.enteredByHand);
}

/** The handover request's fields, checked (before anything is cancelled with a courier for it). */
export function checkHandoverBody(body: Obj): void {
  const unknown = Object.keys(body).filter((k) => !HANDOVER_FIELDS.includes(k));
  if (unknown.length) throw new HttpError(400, `Unknown field: ${unknown[0].slice(0, 40)}.`);
  for (const k of ['cashReceived', 'cancelCourier', 'courierCancelled']) {
    if (body[k] !== undefined && typeof body[k] !== 'boolean') throw new HttpError(400, `${k} must be true or false.`);
  }
  text(body.note, 'Note', 300);
}

/** What stops a handover whatever the courier says: an unconfirmed photo amount, an unpaid card. */
export function assertHandoverReady(order: Order): void {
  if (order.photoOrder && !order.photoOrder.confirmedAt) {
    throw new HttpError(409, `${order.id} is an order from a photo: confirm the amount first (“Confirm amount”).`, {}, { code: 'photo_amount' });
  }
  assertCardAllows(order, 'delivered');
}

export function handOverOrder(id: string, body: Obj, actor: string): { order: Order; changed: boolean } {
  checkHandoverBody(body);
  const ownerCancelled = body.courierCancelled === true;
  const note = text(body.note, 'Note', 300);
  const result = auditedTransaction((auditOrThrow) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'Order not found.');
    if (order.status === 'delivered' && order.handedOver) return { order, changed: false };
    if (order.status === 'delivered' || order.status === 'cancelled') throw new HttpError(409, `${id} is ${order.status}.`, {}, { code: 'order_closed' });
    const c = order.courier;
    const booked = courierStillBooked(order);
    if (booked && !ownerCancelled) {
      throw new HttpError(
        409,
        c.awbNumber
          ? `${id} is booked with the courier (AWB ${c.awbNumber}): cancel that booking first, so the courier does not come for it.`
          : `${id} was sent to the courier and no answer came back, so it may be booked: check the courier's portal (reference ${id}), cancel it there if it is, then confirm.`,
        {},
        { code: 'courier_booked' }
      );
    }
    assertHandoverReady(order);
    const now = new Date().toISOString();
    const isCod = order.paymentMethod === 'cod';
    const cashReceived = isCod && body.cashReceived !== false;
    const cashFils = cashReceived ? dueOnDeliveryFils(order) : 0;
    const from = order.status;
    order.status = 'delivered';
    order.courier = { ...c, status: 'Handed over in person (no courier)', deliveredAt: now, ...(booked ? { bookingState: undefined } : {}) };
    order.handedOver = { at: now, by: actor, ...(cashReceived ? { cash: aed(cashFils) } : {}), ...(note ? { note } : {}) };
    if (cashReceived) {
      order.paymentStatus = 'paid';
      order.courier.codAmountCollected = aed(cashFils);
    }
    writeOrder(order);
    // The owner cancelled the booking in the portal: the "cancel it in the portal" flag is done.
    if (booked && order.attention?.kind === 'booked_after_cancel') getDb().prepare('UPDATE orders SET needs_attention = NULL WHERE id = ?').run(id);
    logEvent(id, actor, 'handed_over', { from, cashFils, note: note || undefined, ...(booked ? { courierCancelledBy: 'owner', awb: c.awbNumber || undefined } : {}) });
    auditOrThrow('order.handed_over', { by: actor, orderId: id, from, cashFils, paymentMethod: order.paymentMethod, paymentStatus: order.paymentStatus, ...(booked ? { courierCancelled: 'owner_confirmed', awb: c.awbNumber } : c.status === 'Cancelled with the carrier' ? { courierCancelled: 'carrier_confirmed', awb: c.awbNumber } : {}) });
    return { order: getOrder(id)!, changed: true };
  });
  if (result.changed) bump('orders');
  return result;
}
