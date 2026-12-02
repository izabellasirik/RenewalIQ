import { supabase } from '../supabase/client';
import { MAX_STATEMENT_TEXT, type StatementAi } from '../../../supabase/functions/extract-document-vision/statement';
import type { ParsedStatement } from './statementImport';
import { formatDateRange } from '../workflow/dates';

/**
 * Income & expenses → Import statement → "Read with AI": for a statement the app can't read itself (any layout,
 * a scan or a photo). Only when the admin clicks it. The file is read to text here, in the browser (scans and photos
 * by OCR); only that text goes to the AI (extract-document-vision, mode "money_statement"), which lists the lines.
 * Nothing is saved here: the lines go to the same preview, to be checked and edited first.
 */
export async function readStatementWithAi(file: File): Promise<{ ok: true; statement: ParsedStatement } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: 'Cloud sync is not configured in this environment.' };
  if (file.size > 15 * 1024 * 1024) return { ok: false, message: 'That file is over 15 MB.' };
  let text = '';
  try {
    text = await statementText(file);
  } catch {
    return { ok: false, message: 'Couldn’t read that file. Try a PDF, Excel, CSV or a photo of the statement.' };
  }
  if (text.replace(/\W/g, '').length < 10) return { ok: false, message: 'No text was found in that file. If it’s a photo, try a sharper one.' };
  const { data, error } = await supabase.functions.invoke('extract-document-vision', { body: { mode: 'money_statement', statementText: text.slice(0, MAX_STATEMENT_TEXT) } });
  const ai = (data as { statement?: StatementAi } | null)?.statement;
  if (error || !ai?.lines?.length) {
    const status = (error as { context?: { status?: number } } | null)?.context?.status;
    return { ok: false, message: status === 502 ? 'AI found no income or expense lines in this file.' : 'AI reading isn’t available right now. Try again in a moment.' };
  }
  return { ok: true, statement: fromAi(ai) };
}

/** The file's text, a line per row: a PDF's lines (scanned pages by OCR), a spreadsheet's rows, a photo by OCR. */
async function statementText(file: File): Promise<string> {
  const { parseFile } = await import('../ingestion/parseFile');
  const raw = await parseFile(file, { ocr: true });
  if (raw.layout?.length) return raw.layout.map((l) => l.cells.map((c) => c.text).join(' | ')).join('\n');
  if (raw.tables?.length) return raw.tables.flatMap((t) => [t.sheetName ?? '', t.headers.join(' | '), ...t.rows.map((r) => r.map((c) => c ?? '').join(' | '))]).join('\n');
  return raw.text ?? '';
}

const REPLACES = /^(carrier commission|agent commission)$/i;

/** AI's lines as the preview's: carrier commission / agent payouts take the place of the policies' amounts, as when the app reads them. */
export function fromAi(ai: StatementAi): ParsedStatement {
  const range = ai.periodEnd ? formatDateRange(ai.periodStart ?? ai.periodEnd, ai.periodEnd) : '';
  return {
    date: ai.periodEnd,
    from: ai.periodStart ?? ai.periodEnd,
    period: range,
    skipped: [],
    lines: ai.lines.map((l, i) => ({ key: `ai${i}`, kind: l.kind, category: l.category, description: l.description, amountCents: l.amountCents, section: '', ...(REPLACES.test(l.category) ? { replaces: true } : {}) })),
  };
}
