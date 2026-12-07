import { normalizeDateKey } from '../workflow/dates';
import { agentCommissionCents, carrierCommissionCents, parseMoneyCents, type PolicyRow } from '../workflow/policies';
import type { LedgerTransaction } from './ledger';

/**
 * The agency's income and expenses (0059) and its profit and loss. Admin-only records the owner keeps
 * so they can see whether the agency makes or loses money — records only, nothing here moves money.
 *
 * Profit = income − expenses − agent commission. Two amounts aren't recorded by hand — they come from
 * the policies and endorsements of the period, so they must not also be entered here: the carrier
 * commission (net × that carrier's % on the bound date; none while it isn't set) is income, and the agent
 * commission (the agent's split of that carrier commission) is a cost. With commission records (0064) both are the
 * amounts frozen in the records — corrections and cancellations included, in the period they're dated —
 * so later rate changes never move a past month; anything not recorded yet is estimated (and counted).
 */

export type MoneyKind = 'income' | 'expense';

export interface MoneyEntry {
  id: string;
  kind: MoneyKind;
  /** YYYY-MM-DD */
  date: string;
  category: string;
  description: string;
  amountCents: number;
  notes: string;
  /** Files attached to the entry (0092): receipts, invoices, statements. */
  receipts: MoneyReceipt[];
  /** The dates an imported statement line covers (0097) — carrier / agent commission from a statement counts instead of the policies' on these dates. */
  coversFrom?: string;
  coversTo?: string;
  createdAt: string;
  updatedAt: string;
}

/** A file attached to an income or expense, kept in the agency's private receipts folder. */
export interface MoneyReceipt {
  /** <agency id>/<folder>/<file> in the agency-receipts bucket. */
  path: string;
  name: string;
  size?: number;
  type?: string;
}
/** At most this many files per entry, each up to MAX_RECEIPT_BYTES (the database and the bucket enforce both). */
export const MAX_RECEIPTS = 10;
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** Recorded income. Carrier commission on policies isn't one: it's added from the policies themselves. */
export const INCOME_CATEGORIES = ['Agency fees', 'Contingency / bonus', 'Other income'] as const;
/** The income line worked out from the policies and endorsements (never recorded by hand). */
export const CARRIER_COMMISSION_CATEGORY = 'Carrier commission (policies & endorsements)';
/** Income recorded by hand as carrier commission (the category the form offered before it was added automatically). */
export const isRecordedCarrierCommission = (e: Pick<MoneyEntry, 'kind' | 'category'>) => e.kind === 'income' && /^\s*carrier\s+commission/i.test(e.category);
/** Agent commission recorded by hand (e.g. the payouts on an imported statement). */
export const isRecordedAgentCommission = (e: Pick<MoneyEntry, 'kind' | 'category'>) => e.kind === 'expense' && /^\s*(agent|producer)\s+(commission|payout)/i.test(e.category);

/** Broker fees recorded by hand (or imported from a statement). */
export const isRecordedBrokerFees = (e: Pick<MoneyEntry, 'kind' | 'category'>) => e.kind === 'income' && /^\s*broker\s+fees?\b/i.test(e.category);
/** Referral partner payouts recorded by hand (or imported from a statement). */
export const isRecordedPartnerPayouts = (e: Pick<MoneyEntry, 'kind' | 'category'>) => e.kind === 'expense' && /^\s*referral\s+partners?\b/i.test(e.category);
/** A recorded line of a kind the app also adds automatically (commission, broker fees, partner payouts): from a statement, it replaces those for its period. */
export const replacesAutomatic = (e: Pick<MoneyEntry, 'kind' | 'category'>) => isRecordedCarrierCommission(e) || isRecordedAgentCommission(e) || isRecordedBrokerFees(e) || isRecordedPartnerPayouts(e);
/** The automatic lines from the Broker fees tab (policies with a broker fee, by bound date). */
export const BROKER_FEES_CATEGORY = 'Broker fees';
export const PARTNER_PAYOUTS_CATEGORY = 'Referral partners';
export const AGENT_FEE_SHARE_CATEGORY = 'Agent broker-fee share';

/** One policy's broker fee split (from the Broker fees tab). */
export interface BrokerFeeLine {
  date: string;
  feeCents: number;
  partnerCents: number;
  agentCents: number;
  client: string;
}

/** The statement periods carrier / agent commission was imported for: on those dates the policies' amounts don't count. */
export function statementCover(entries: Pick<MoneyEntry, 'kind' | 'category' | 'coversFrom' | 'coversTo'>[]) {
  const ranges = (pick: (e: Pick<MoneyEntry, 'kind' | 'category'>) => boolean) =>
    entries.filter((e) => pick(e) && e.coversFrom && e.coversTo).map((e) => ({ from: e.coversFrom!, to: e.coversTo! }));
  const carrier = ranges(isRecordedCarrierCommission);
  const agent = ranges(isRecordedAgentCommission);
  const fee = ranges(isRecordedBrokerFees);
  const partner = ranges(isRecordedPartnerPayouts);
  const find = (list: { from: string; to: string }[], date: string) => list.find((r) => date >= r.from && date <= r.to) ?? null;
  return {
    carrier: (date: string) => find(carrier, date),
    agent: (date: string) => find(agent, date),
    fee: (date: string) => find(fee, date),
    partner: (date: string) => find(partner, date),
  };
}
export const EXPENSE_CATEGORIES = [
  'Rent',
  'Payroll',
  'Marketing',
  'Software & subscriptions',
  'Office & utilities',
  'Licenses & insurance',
  'Professional services',
  'Travel',
  'Bank fees',
  'Other expense',
] as const;

export interface MoneyInput {
  kind: MoneyKind;
  date: string;
  category: string;
  description: string;
  amount: string;
  notes: string;
}

export type MoneyFields = Pick<MoneyEntry, 'kind' | 'date' | 'category' | 'description' | 'amountCents' | 'notes'> & Partial<Pick<MoneyEntry, 'coversFrom' | 'coversTo'>>;

export function checkMoneyEntry(input: MoneyInput): { ok: true; fields: MoneyFields } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const date = normalizeDateKey(input.date.trim() || null);
  if (!input.date.trim()) errors.push('Choose the date.');
  else if (!date) errors.push('The date isn’t a valid date.');
  else if (date < '2000-01-01' || date > `${new Date().getFullYear() + 2}-12-31`) errors.push(`Check the year — ${date.slice(0, 4)} looks like a typo.`);
  const category = input.category.trim();
  if (!category) errors.push('Choose or type a category.');
  else if (category.length > 80) errors.push('The category is too long.');
  const description = input.description.trim();
  if (description.length > 300) errors.push('The description is too long.');
  const notes = input.notes.trim();
  if (notes.length > 2000) errors.push('The notes are too long.');
  const amount = parseMoneyCents(input.amount);
  if (amount === null) errors.push('Enter the amount.');
  else if (Number.isNaN(amount)) errors.push('Enter the amount as a number, e.g. 2,500.00.');
  else if (amount <= 0) errors.push('The amount must be more than zero.');
  else if (amount >= 100_000_000_000) errors.push('The amount is too large.');
  if (errors.length || !date || amount === null || Number.isNaN(amount)) return { ok: false, errors };
  return { ok: true, fields: { kind: input.kind, date, category, description, amountCents: amount, notes } };
}

const inRange = (d: string, from: string, to: string) => (!from || d >= from) && (!to || d <= to);

export interface CategoryTotal {
  category: string;
  cents: number;
  count: number;
}

export interface MonthLine {
  /** YYYY-MM */
  month: string;
  /** From the policies and endorsements (net × the carrier's %). */
  carrierCents: number;
  /** Recorded income. */
  otherIncomeCents: number;
  /** carrierCents + otherIncomeCents */
  incomeCents: number;
  expenseCents: number;
  commissionCents: number;
  profitCents: number;
}

export interface ProfitLoss {
  /** Carrier commission + recorded income. */
  incomeCents: number;
  carrierCents: number;
  otherIncomeCents: number;
  /** Policies / endorsements in the period whose carrier has no % set yet (no commission counted for them). */
  carrierNotSetCount: number;
  /** From commission records (true), or worked out from the policies (false: no 0064). */
  fromRecords: boolean;
  /** Policies / endorsements of the period without a record yet (historical ones before the backfill), estimated. */
  estimatedCount: number;
  /** Cancellations and corrections in the period (records only). */
  adjustmentCount: number;
  /** Income entries in the period recorded by hand as carrier commission — possibly counted twice now. */
  recordedCarrierEntries: number;
  /** Broker fees recorded by hand in the period (not from a statement) while the Broker fees tab's are added — possibly counted twice. */
  recordedBrokerFeeEntries: number;
  /** Carrier and agent commission from the policies, by date (bound / recorded) — newest first. */
  byDate: PolicyDay[];
  expenseCents: number;
  commissionCents: number;
  profitCents: number;
  /** Policies / endorsements in the period whose commission couldn't be worked out (no agent or no rate). */
  commissionMissing: number;
  /** Net premium bound / endorsed in the period — for context; it isn't the agency's income. */
  premiumNetCents: number;
  income: CategoryTotal[];
  expenses: CategoryTotal[];
  months: MonthLine[];
}

export interface CarrierRateLookup {
  /** The carrier's % on a date (null where none is set). */
  rateOn: (carrier: string, dateKey: string) => number | null;
  isSet: (carrier: string, dateKey: string) => boolean;
}
const NO_RATES: CarrierRateLookup = { rateOn: () => null, isSet: () => false };

/** The agent's commission on one policy / endorsement row — their split of the carrier commission — or null with no agent, no split or no carrier %. */
export function rowCommissionCents(row: Pick<PolicyRow, 'assignedUserId' | 'policy'>, rates: Record<string, number>, carrier: CarrierRateLookup = NO_RATES): number | null {
  if (!row.assignedUserId) return null;
  const rate = rates[row.assignedUserId];
  return rate === undefined ? null : agentCommissionCents(row.policy.netPremiumCents, carrier.rateOn(row.policy.carrier, row.policy.boundDate), rate);
}

/** What the carrier pays the agency on one row: net × the carrier's % on its bound / endorsed date (null until set). */
export function rowCarrierCents(row: Pick<PolicyRow, 'policy'>, carrier: CarrierRateLookup = NO_RATES): number | null {
  return carrierCommissionCents(row.policy.netPremiumCents, carrier.rateOn(row.policy.carrier, row.policy.boundDate));
}

export interface ProfitLossOptions {
  carrier?: CarrierRateLookup;
  /** The agency's commission records (0064): used instead of working the amounts out. */
  ledger?: LedgerTransaction[];
  /** The Broker fees tab's split, per policy: the fee is income, partner and agent shares are expenses. */
  brokerFees?: BrokerFeeLine[];
}

/** One date's carrier and agent commission from the policies; replaced when a statement covers the date. */
export interface PolicyDay {
  date: string;
  carrierCents: number;
  commissionCents: number;
  clients: string[];
  carrierReplacedBy: { from: string; to: string } | null;
  agentReplacedBy: { from: string; to: string } | null;
  /** From the Broker fees tab: the fees, and what goes to referral partners and agents. */
  brokerFeeCents: number;
  partnerCents: number;
  agentFeeCents: number;
  feeReplacedBy: { from: string; to: string } | null;
  partnerReplacedBy: { from: string; to: string } | null;
}

export function profitAndLoss(entries: MoneyEntry[], rows: PolicyRow[], rates: Record<string, number>, from: string, to: string, opts: ProfitLossOptions = {}): ProfitLoss {
  const carrierLookup = opts.carrier ?? NO_RATES;
  const months = new Map<string, MonthLine>();
  const month = (key: string) => {
    const m = key.slice(0, 7);
    let line = months.get(m);
    if (!line) months.set(m, (line = { month: m, carrierCents: 0, otherIncomeCents: 0, incomeCents: 0, expenseCents: 0, commissionCents: 0, profitCents: 0 }));
    return line;
  };
  const byCat = { income: new Map<string, CategoryTotal>(), expense: new Map<string, CategoryTotal>() };
  let otherIncomeCents = 0;
  let expenseCents = 0;
  let recordedCarrierEntries = 0;
  let recordedBrokerFeeEntries = 0;
  // Carrier commission / agent payouts from an imported statement: in those columns, not other income / expenses.
  const fromStatements: { date: string; carrier: number; agent: number }[] = [];
  for (const e of entries) {
    if (!inRange(e.date, from, to)) continue;
    if (e.coversFrom && (isRecordedCarrierCommission(e) || isRecordedAgentCommission(e))) {
      fromStatements.push({ date: e.date, carrier: e.kind === 'income' ? e.amountCents : 0, agent: e.kind === 'expense' ? e.amountCents : 0 });
      continue;
    }
    const t = byCat[e.kind].get(e.category) ?? { category: e.category, cents: 0, count: 0 };
    t.cents += e.amountCents;
    t.count++;
    byCat[e.kind].set(e.category, t);
    if (e.kind === 'income') {
      if (isRecordedCarrierCommission(e) && !e.coversFrom) recordedCarrierEntries++;
      if (isRecordedBrokerFees(e) && !e.coversFrom && opts.brokerFees?.length) recordedBrokerFeeEntries++;
      otherIncomeCents += e.amountCents;
      month(e.date).otherIncomeCents += e.amountCents;
    } else {
      expenseCents += e.amountCents;
      month(e.date).expenseCents += e.amountCents;
    }
  }
  let carrierCents = 0;
  let carrierCount = 0;
  let carrierNotSetCount = 0;
  let commissionCents = 0;
  let commissionMissing = 0;
  let premiumNetCents = 0;
  let estimatedCount = 0;
  let adjustmentCount = 0;
  const cover = statementCover(entries);
  const byDate = new Map<string, PolicyDay>();
  const dayOf = (date: string) => {
    let day = byDate.get(date);
    if (!day) {
      day = { date, carrierCents: 0, commissionCents: 0, clients: [], carrierReplacedBy: cover.carrier(date), agentReplacedBy: cover.agent(date), brokerFeeCents: 0, partnerCents: 0, agentFeeCents: 0, feeReplacedBy: cover.fee(date), partnerReplacedBy: cover.partner(date) };
      byDate.set(date, day);
    }
    return day;
  };
  const add = (date: string, net: number, carrierIn: number | null, commissionIn: number | null, client = '') => {
    premiumNetCents += net;
    const day = dayOf(date);
    if (client && !day.clients.includes(client)) day.clients.push(client);
    day.carrierCents += carrierIn ?? 0;
    day.commissionCents += commissionIn ?? 0;
    // A statement imported for this date counts instead (shown as replaced, not added).
    const carrier = day.carrierReplacedBy ? 0 : carrierIn;
    const commission = day.agentReplacedBy ? 0 : commissionIn;
    carrierCount++;
    if (carrier === null) carrierNotSetCount++;
    else {
      carrierCents += carrier;
      month(date).carrierCents += carrier;
    }
    if (commission === null) {
      commissionMissing++;
      return;
    }
    commissionCents += commission;
    month(date).commissionCents += commission;
  };
  const ledger = opts.ledger;
  const recorded = new Set<string>();
  if (ledger) {
    for (const t of ledger) {
      if (t.policyId) recorded.add(`${t.submissionId}|${t.policyId}`);
      if (t.verificationStatus === 'void' || t.replacedBy || !inRange(t.eventDate, from, to)) continue;
      if (t.kind === 'cancellation' || t.kind === 'correction') adjustmentCount++;
      add(t.eventDate, t.netCents, t.reviewFlags.includes('no_carrier_rate') ? null : t.carrierCents, t.agentCents, t.clientName);
    }
  }
  for (const r of rows) {
    const d = r.policy.boundDate;
    if (!d || !inRange(d, from, to)) continue;
    if (ledger && recorded.has(`${r.accountId}|${r.policy.id}`)) continue;
    if (ledger) estimatedCount++;
    add(d, r.policy.netPremiumCents, rowCarrierCents(r, carrierLookup), rowCommissionCents(r, rates, carrierLookup), r.insured);
  }
  // The Broker fees tab: the fee is income, the partner's and agent's shares are expenses — unless a statement
  // imported for that date already has them (shown as replaced, not counted).
  const addCat = (kind: 'income' | 'expense', category: string, cents: number) => {
    const t = byCat[kind].get(category) ?? { category, cents: 0, count: 0 };
    t.cents += cents;
    t.count++;
    byCat[kind].set(category, t);
  };
  for (const f of opts.brokerFees ?? []) {
    if (!f.date || !inRange(f.date, from, to)) continue;
    const day = dayOf(f.date);
    if (f.client && !day.clients.includes(f.client)) day.clients.push(f.client);
    day.brokerFeeCents += f.feeCents;
    day.partnerCents += f.partnerCents;
    day.agentFeeCents += f.agentCents;
    if (!day.feeReplacedBy && f.feeCents) {
      otherIncomeCents += f.feeCents;
      month(f.date).otherIncomeCents += f.feeCents;
      addCat('income', BROKER_FEES_CATEGORY, f.feeCents);
    }
    if (!day.partnerReplacedBy && f.partnerCents) {
      expenseCents += f.partnerCents;
      month(f.date).expenseCents += f.partnerCents;
      addCat('expense', PARTNER_PAYOUTS_CATEGORY, f.partnerCents);
    }
    if (!day.agentReplacedBy && f.agentCents) {
      expenseCents += f.agentCents;
      month(f.date).expenseCents += f.agentCents;
      addCat('expense', AGENT_FEE_SHARE_CATEGORY, f.agentCents);
    }
  }
  for (const st of fromStatements) {
    carrierCents += st.carrier;
    month(st.date).carrierCents += st.carrier;
    commissionCents += st.agent;
    month(st.date).commissionCents += st.agent;
    if (st.carrier) carrierCount++;
  }
  if (carrierCount) byCat.income.set(CARRIER_COMMISSION_CATEGORY, { category: CARRIER_COMMISSION_CATEGORY, cents: carrierCents, count: carrierCount });
  const list = (m: Map<string, CategoryTotal>) => [...m.values()].sort((a, b) => b.cents - a.cents || a.category.localeCompare(b.category));
  const monthLines = [...months.values()]
    .map((l) => {
      const incomeCents = l.carrierCents + l.otherIncomeCents;
      return { ...l, incomeCents, profitCents: incomeCents - l.expenseCents - l.commissionCents };
    })
    .sort((a, b) => a.month.localeCompare(b.month));
  const incomeCents = carrierCents + otherIncomeCents;
  return {
    incomeCents,
    carrierCents,
    otherIncomeCents,
    carrierNotSetCount,
    fromRecords: !!ledger,
    estimatedCount,
    adjustmentCount,
    recordedCarrierEntries,
    recordedBrokerFeeEntries,
    byDate: [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date)),
    expenseCents,
    commissionCents,
    profitCents: incomeCents - expenseCents - commissionCents,
    commissionMissing,
    premiumNetCents,
    income: list(byCat.income),
    expenses: list(byCat.expense),
    months: monthLines,
  };
}

/** "2026-10" → "Oct 2026" */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}
