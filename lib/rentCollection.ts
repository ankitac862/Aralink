// Rent-collection maths for the landlord dashboard ring.
//
// For each month in the selected period, every active lease owes its own rent
// (form_data.baseRent — the agreed lease amount, never the listing rent).
// Payments are matched to a lease (by lease_id, else by tenant) and only count
// against that lease, so one tenant paying extra can't hide another who hasn't
// paid. A payment made before a lease starts is credited to its first month.
// Rent payments we can't match to a lease (older, untagged entries) still
// reduce what's overdue, exactly like before, so nothing previously counted
// as paid suddenly shows up as owing.

export interface RentLease {
  id: string;
  tenant_id: string | null;
  effective_date: string | null; // YYYY-MM-DD
  expiry_date: string | null; // YYYY-MM-DD
  form_data: { baseRent?: number | string } | null;
}

export interface RentTxn {
  type: string;
  category: string;
  amount: number | string;
  date: string; // YYYY-MM-DD
  status: string;
  lease_id?: string | null;
  tenant_id?: string | null;
}

export interface MonthBucket {
  start: string; // YYYY-MM-DD (may be clamped to a custom range)
  end: string; // YYYY-MM-DD
}

export interface RentCollectionResult {
  /** Rent money actually received in the period (all paid rent transactions). */
  received: number;
  /** Rent owed for the period across active leases. */
  due: number;
  /** Part of `due` that is settled (by payments in the period, advance credit, or untagged payments). */
  covered: number;
  /** due − covered. */
  overdue: number;
  /** Part of `covered` that came from payments made before a lease started. */
  paidInAdvance: number;
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};

export const leaseRent = (lease: RentLease): number => {
  const rent = num(lease.form_data?.baseRent);
  return rent > 0 ? rent : 0;
};

/** Rent this lease owes for the month bucket (0 if it hasn't started or has already ended). */
export function leaseDueForMonth(lease: RentLease, month: MonthBucket): number {
  const rent = leaseRent(lease);
  if (!rent) return 0;
  if (!lease.effective_date || lease.effective_date > month.end) return 0; // hasn't started (moved in) yet
  if (lease.expiry_date && lease.expiry_date < month.start) return 0; // ended before this month
  return rent;
}

const isPaidRent = (t: RentTxn) => t.type === 'income' && t.category === 'rent' && t.status === 'paid';

/** Which of the given leases a payment belongs to, or null if it can't be matched. */
export function matchLease(txn: RentTxn, leases: RentLease[]): RentLease | null {
  if (txn.lease_id) {
    const direct = leases.find((l) => l.id === txn.lease_id);
    if (direct) return direct;
  }
  if (!txn.tenant_id) return null;
  const candidates = leases
    .filter((l) => l.tenant_id === txn.tenant_id)
    .sort((a, b) => (a.effective_date || '').localeCompare(b.effective_date || ''));
  if (candidates.length === 0) return null;
  // Prefer the latest lease that had started by the payment date; a payment
  // made before any of them started is an advance on the earliest one.
  const started = candidates.filter((l) => l.effective_date && l.effective_date <= txn.date);
  return started.length ? started[started.length - 1] : candidates[0];
}

export function computeRentCollection(
  leases: RentLease[],
  txns: RentTxn[],
  months: MonthBucket[],
): RentCollectionResult {
  const empty = { received: 0, due: 0, covered: 0, overdue: 0, paidInAdvance: 0 };
  if (months.length === 0) return empty;

  const periodStart = months[0].start;
  const periodEnd = months[months.length - 1].end;

  // Paid rent with its matched lease (all dates — advance payments can predate the period).
  const paid = txns.filter(isPaidRent).map((t) => ({ t, lease: matchLease(t, leases), amount: num(t.amount) }));
  const inPeriod = paid.filter(({ t }) => t.date >= periodStart && t.date <= periodEnd);

  const received = inPeriod.reduce((s, p) => s + p.amount, 0);
  // Untagged payments in the period — pooled, as before.
  const unmatchedPool = inPeriod.filter((p) => !p.lease).reduce((s, p) => s + p.amount, 0);

  let due = 0;
  let covered = 0;
  let paidInAdvance = 0;
  let shortfall = 0;

  for (const month of months) {
    for (const lease of leases) {
      const owed = leaseDueForMonth(lease, month);
      if (!owed) continue;
      due += owed;

      const paidThisMonth = paid
        .filter((p) => p.lease === lease && p.t.date >= month.start && p.t.date <= month.end)
        .reduce((s, p) => s + p.amount, 0);

      // First month of the lease: credit payments made before it started
      // (and before this bucket, so nothing is counted twice).
      const isFirstMonth = !!lease.effective_date && lease.effective_date.slice(0, 7) === month.start.slice(0, 7);
      const credit = isFirstMonth
        ? paid
            .filter((p) => p.lease === lease && p.t.date < lease.effective_date! && p.t.date < month.start)
            .reduce((s, p) => s + p.amount, 0)
        : 0;

      const fromMonth = Math.min(owed, paidThisMonth);
      const fromCredit = Math.min(owed - fromMonth, credit);
      covered += fromMonth + fromCredit;
      paidInAdvance += fromCredit;
      shortfall += owed - fromMonth - fromCredit;
    }
  }

  const fromPool = Math.min(shortfall, unmatchedPool);
  covered += fromPool;
  const overdue = shortfall - fromPool;

  return { received, due, covered, overdue, paidInAdvance };
}
