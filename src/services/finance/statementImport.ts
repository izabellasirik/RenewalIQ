import type { MoneyEntry, MoneyKind } from './money';

/**
 * Reading an income & expense statement (PDF, Excel or CSV — like the agency's weekly statements) into
 * entries for Income & expenses. Read from the file's own text, no AI: section headings say income or
 * expense ("INCOME", "EXPENSES - STAFF & REFERRALS"), each line with a description and an amount is an
 * entry, totals and the result section are skipped. Nothing is saved until the admin ticks what to add.
 */

export interface StatementLine {
  key: string;
  kind: MoneyKind;
  category: string;
  description: string;
  amountCents: number;
  /** The heading it was under, as written. */
  section: string;
  /** Carrier commission / agent payouts: saved for the statement's period, they take the place of the
   *  amounts worked out from the policies on those dates (no double counting). */
  replaces?: boolean;
}

export interface ParsedStatement {
  /** YYYY-MM-DD — the statement's period end (or the date it was prepared), when it says one. */
  date: string | null;
  /** YYYY-MM-DD — the period's first day; the same as `date` when the statement names one day. */
  from: string | null;
  period: string;
  lines: StatementLine[];
  /** Lines left out (a $0 amount), for the admin to see. */
  skipped: string[];
}


const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONEY = /^\(?-?\$?\s?-?[\d,]+(\.\d{1,2})?\)?$/;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

function cents(text: string): number | null {
  const t = text.replace(/\s/g, '');
  if (!MONEY.test(t) || !/\d/.test(t)) return null;
  const n = Math.round(Number(t.replace(/[^\d.]/g, '')) * 100);
  return Number.isFinite(n) ? (t.includes('-') || t.startsWith('(') ? -n : n) : null;
}

const key2 = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** "November 16–22, 2026" → the 22nd; "Nov 30 – Dec 6, 2026" → Dec 6; else "Prepared November 23, 2026". */
function statementDate(text: string): { date: string | null; from: string | null; period: string } {
  const month = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
  const range = new RegExp(`${month}\\s+(\\d{1,2})\\s*[–—-]\\s*(?:${month}\\s+)?(\\d{1,2}),?\\s*(\\d{4})`, 'i').exec(text);
  const mIndex = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3)));
  if (range) {
    const startMonth = mIndex(range[1]);
    const endMonth = range[3] ? mIndex(range[3]) : startMonth;
    const year = Number(range[5]);
    // "Dec 28 – Jan 3, 2027": the start is in the year before.
    return { date: key2(year, endMonth, Number(range[4])), from: key2(startMonth > endMonth ? year - 1 : year, startMonth, Number(range[2])), period: clean(range[0]) };
  }
  const single = new RegExp(`${month}\\s+(\\d{1,2}),?\\s*(\\d{4})`, 'i').exec(text);
  if (single) {
    const d = key2(Number(single[3]), mIndex(single[1]), Number(single[2]));
    return { date: d, from: d, period: clean(single[0]) };
  }
  const numeric = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
  if (!numeric) return { date: null, from: null, period: '' };
  const d = key2(Number(numeric[3]), Number(numeric[1]) - 1, Number(numeric[2]));
  return { date: d, from: d, period: numeric[0] };
}

/** The category an entry gets, and whether it takes the place of the amounts worked out from the policies. */
function categorize(kind: MoneyKind, section: string, description: string): { category: string; replaces?: boolean } {
  const d = description.toLowerCase();
  const s = section.toLowerCase();
  if (kind === 'income') {
    if (/carrier\s+commission/.test(d)) return { category: 'Carrier commission', replaces: true };
    if (/broker\s+fee/.test(d)) return { category: 'Broker fees', replaces: true };
    if (/contingen|bonus/.test(d)) return { category: 'Contingency / bonus' };
    return { category: 'Other income' };
  }
  if (/referral|partner/.test(d)) return { category: 'Referral partners', replaces: true };
  if (/producer|sales|agent|commission/.test(s) || /\(\d+\s+sales?\)/.test(d)) {
    return { category: 'Agent commission', replaces: true };
  }
  if (/staff|payroll|salar|wage/.test(s) || /\bbase\b|\bdays?\b|salary|payroll/.test(d)) return { category: 'Payroll' };
  if (/rent/.test(d)) return { category: 'Rent' };
  if (/software|subscription/.test(d)) return { category: 'Software & subscriptions' };
  if (/marketing|ads?\b/.test(d)) return { category: 'Marketing' };
  return { category: 'Other expense' };
}

/** The amount at the end of a line written as one piece ("Diana - $500.00", "Rent: 2,500.00") put in a cell of its own.
 *  Only a dollar sign or cents count, so a date ("November 30, 2026") isn't read as an amount. */
const TRAILING_AMOUNT = /^(.*?\S)\s*[-–—:]?\s*(\(?-?\$\s?[\d,]+(?:\.\d{1,2})?\)?|\(?-?[\d,]+\.\d{2}\)?)$/;
function splitAmount(cells: string[]): string[] {
  if (cells.some((c) => cents(c) !== null)) return cells;
  const last = cells.length - 1;
  const m = last >= 0 ? TRAILING_AMOUNT.exec(clean(cells[last])) : null;
  return m && cents(m[2]) !== null ? [...cells.slice(0, last), m[1], m[2]] : cells;
}

/** Reads a statement from its lines of text (each line's cells, left to right). Null when it isn't one. */
export function parseStatement(lines: string[][]): ParsedStatement | null {
  const all = lines.map((cells) => clean(cells.join(' ')));
  const { date, from, period } = statementDate(all.slice(0, 6).join(' ') || all.join(' '));
  let kind: MoneyKind | null = null;
  let section = '';
  const out: StatementLine[] = [];
  const skipped: string[] = [];
  for (const [i, raw] of lines.entries()) {
    const cells = splitAmount(raw);
    const text = all[i];
    if (!text) continue;
    const heading = text.toUpperCase();
    // A heading: "INCOME", "EXPENSES - SALES PRODUCERS", "RESULT" (nothing after it is an entry).
    if (!cells.some((c) => cents(c) !== null)) {
      if (/^(income|revenue)\b/i.test(text) && heading === text) [kind, section] = ['income', text];
      else if (/^(expenses?|costs?|payouts?)\b/i.test(text) && heading === text) [kind, section] = ['expense', text];
      else if (/^(result|summary|net|totals?)\b/i.test(text) && heading === text) kind = null;
      continue;
    }
    if (!kind) continue;
    const amountCell = [...cells].reverse().find((c) => cents(c) !== null)!;
    const description = clean(cells.filter((c) => c !== amountCell).join(' '));
    if (!description || /^description$/i.test(description) || /\btotal\b|^less:|^net\b|subtotal/i.test(description)) continue;
    const amount = cents(amountCell)!;
    if (amount === 0) {
      skipped.push(`${description} ($0.00)`);
      continue;
    }
    const { category, replaces } = categorize(kind, section, description);
    out.push({ key: `${i}`, kind, category, description: description.slice(0, 300), amountCents: Math.abs(amount), section, ...(replaces ? { replaces } : {}) });
  }
  return out.length ? { date, from, period, lines: out, skipped } : null;
}

/** The first word of a description, as a name ("Casey - weekly base" → "casey"); null when too short to go by. */
const firstName = (d: string) => {
  const w = /^[\p{L}'’]+/u.exec(clean(d))?.[0]?.toLowerCase() ?? '';
  return w.length >= 3 ? w : null;
};

/** A line the statement doesn't say the category of ("Other …"): the category the same name had the last time
 *  it was entered (same kind), e.g. "Casey" → Payroll from last week's "Casey - weekly base". Else unchanged. */
export function rememberedCategory(line: Pick<StatementLine, 'kind' | 'category' | 'description'>, entries: Pick<MoneyEntry, 'kind' | 'category' | 'description' | 'date'>[]): string {
  if (!/^other\b/i.test(line.category)) return line.category;
  const name = firstName(line.description);
  if (!name) return line.category;
  const last = entries
    .filter((e) => e.kind === line.kind && firstName(e.description) === name && !/^other\b/i.test(e.category))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return last?.category ?? line.category;
}

/** Already in Income & expenses (same day, kind, amount and description) — not added twice. */
export function alreadyAdded(line: Pick<StatementLine, 'kind' | 'amountCents' | 'description'>, date: string, entries: Pick<MoneyEntry, 'kind' | 'date' | 'amountCents' | 'description'>[]): boolean {
  const d = clean(line.description).toLowerCase();
  return entries.some((e) => e.kind === line.kind && e.date === date && e.amountCents === line.amountCents && clean(e.description).toLowerCase() === d);
}
