/**
 * Rent-due banner state for the tenant home screen. Pure: no I/O, no clock.
 * Rules: docs/superpowers/specs/2026-12-15-tenant-notices-design.md → "Rent status rules".
 *
 * - Due dates are the lease's rent day each month, from the first one on/after the lease start.
 * - The tracked due date is the latest one on or before today + SHOW_DAYS_BEFORE.
 * - Payments dated from EARLY_PAYMENT_DAYS before it up to today count toward it; for the
 *   lease's first rent, anything paid before it counts too (paid before moving in).
 */

export type RentDueState = 'none' | 'paid' | 'reported' | 'upcoming' | 'due_today' | 'overdue';

export interface RentStatusPayment {
  amount: number;
  /** YYYY-MM-DD */
  date: string;
  /** confirmed = approved report or rent the landlord recorded; awaiting = reported, not yet approved */
  kind: 'confirmed' | 'awaiting';
}

export interface RentStatusInput {
  rent: number;
  /** Day of the month rent is due (1–31; clamped to the month's length). */
  payDay: number;
  startDate: string | null;
  endDate: string | null;
  payments: RentStatusPayment[];
}

export interface RentDue {
  state: RentDueState;
  /** The rent date being tracked (YYYY-MM-DD); null when state is 'none'. */
  dueDate: string | null;
  rent: number;
  /** Still unpaid after confirmed and awaiting payments. */
  left: number;
  /** Reported by the tenant, waiting for the landlord. */
  awaiting: number;
  /** Days from today to dueDate (negative once overdue). */
  daysUntil: number;
}

/** The banner appears this many days before the due date. */
export const SHOW_DAYS_BEFORE = 5;
/** Payments up to this many days before a due date count toward it. */
export const EARLY_PAYMENT_DAYS = 14;

const DAY_MS = 86400000;
const pad = (n: number) => String(n).padStart(2, '0');
const toUTC = (ymd: string) => {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUTC = (ms: number) => {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};
const addDays = (ymd: string, n: number) => fromUTC(toUTC(ymd) + n * DAY_MS);
const daysBetween = (from: string, to: string) => Math.round((toUTC(to) - toUTC(from)) / DAY_MS);
/** The rent date in a month; month0 may be out of range (it rolls over the year). */
const dueInMonth = (year: number, month0: number, payDay: number) => {
  const first = new Date(Date.UTC(year, month0, 1));
  const y = first.getUTCFullYear();
  const m0 = first.getUTCMonth();
  const lastDay = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  return `${y}-${pad(m0 + 1)}-${pad(Math.min(payDay, lastDay))}`;
};
const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);

export function computeRentStatus(input: RentStatusInput | null, today: string): RentDue {
  const rent = input && Number.isFinite(Number(input.rent)) ? Number(input.rent) : 0;
  const none: RentDue = { state: 'none', dueDate: null, rent, left: 0, awaiting: 0, daysUntil: 0 };
  if (!input || rent <= 0 || !input.startDate) return none;

  const payDay = Math.min(31, Math.max(1, Math.round(Number(input.payDay)) || 1));
  const start = input.startDate.slice(0, 10);
  const [sy, sm] = start.split('-').map(Number);

  // First rent date on or after the lease start.
  let firstDue = dueInMonth(sy, sm - 1, payDay);
  if (firstDue < start) firstDue = dueInMonth(sy, sm, payDay);

  // Tracked rent date: the latest one on or before today + SHOW_DAYS_BEFORE.
  const horizon = addDays(today, SHOW_DAYS_BEFORE);
  if (firstDue > horizon) return none;
  const [hy, hm] = horizon.split('-').map(Number);
  let due = dueInMonth(hy, hm - 1, payDay);
  if (due > horizon) due = dueInMonth(hy, hm - 2, payDay);
  if (due < firstDue) due = firstDue;

  const end = input.endDate ? input.endDate.slice(0, 10) : null;
  if (end && end < due) return none;

  const from = due === firstDue ? '0000-01-01' : addDays(due, -EARLY_PAYMENT_DAYS);
  let confirmed = 0;
  let awaiting = 0;
  for (const p of input.payments || []) {
    const date = String(p.date || '').slice(0, 10);
    if (!date || date < from || date > today) continue;
    if (p.kind === 'confirmed') confirmed += cents(p.amount);
    else awaiting += cents(p.amount);
  }

  const rentCents = cents(rent);
  const daysUntil = daysBetween(today, due);
  const base = {
    dueDate: due,
    rent,
    left: Math.max(0, rentCents - confirmed - awaiting) / 100,
    awaiting: awaiting / 100,
    daysUntil,
  };

  if (confirmed >= rentCents) return { ...base, state: 'paid', left: 0 };
  if (confirmed + awaiting >= rentCents) return { ...base, state: 'reported' };
  if (daysUntil > 0) return { ...base, state: 'upcoming' };
  if (daysUntil === 0) return { ...base, state: 'due_today' };
  return { ...base, state: 'overdue' };
}
