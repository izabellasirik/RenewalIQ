import { describe, expect, it } from 'vitest';
import { statementFrom, validateStatementRequest, MAX_STATEMENT_TEXT } from '../../../../supabase/functions/extract-document-vision/statement';
import { fromAi } from '../readStatementAI';

describe('AI statement answer, checked', () => {
  it('keeps real lines; drops $0, blank and junk; unknown categories become Other …', () => {
    const ai = statementFrom({
      period_start: '2026-11-24', period_end: '2026-11-30',
      lines: [
        { kind: 'expense', description: ' Casey  - base ', amount: 500, category: 'Payroll' },
        { kind: 'income', description: 'Carrier commissions', amount: 12400.456, category: 'Carrier commission' },
        { kind: 'expense', description: 'Max', amount: 0, category: 'Payroll' },
        { kind: 'expense', description: '', amount: 10, category: 'Rent' },
        { kind: 'weird', description: 'Coffee', amount: -12.5, category: 'Snacks' },
        { kind: 'expense', description: 'NaN', amount: 'lots', category: 'Rent' },
      ],
    })!;
    expect(ai.periodStart).toBe('2026-11-24');
    expect(ai.lines).toEqual([
      { kind: 'expense', description: 'Casey - base', amountCents: 50000, category: 'Payroll' },
      { kind: 'income', description: 'Carrier commissions', amountCents: 1240046, category: 'Carrier commission' },
      { kind: 'expense', description: 'Coffee', amountCents: 1250, category: 'Other expense' },
    ]);
  });
  it('nothing usable → null; a start after the end is dropped', () => {
    expect(statementFrom({ lines: [] })).toBeNull();
    expect(statementFrom('nope')).toBeNull();
    expect(statementFrom({ period_start: '2026-12-05', period_end: '2026-11-30', lines: [{ kind: 'expense', description: 'Rent', amount: 5, category: 'Rent' }] })!.periodStart).toBe('2026-11-30');
  });
  it('the request needs text, not too long', () => {
    expect(validateStatementRequest({}).ok).toBe(false);
    expect(validateStatementRequest({ statementText: 'x'.repeat(MAX_STATEMENT_TEXT + 1) }).ok).toBe(false);
    expect(validateStatementRequest({ statementText: 'Rent $500' }).ok).toBe(true);
  });
});

describe('AI lines in the preview', () => {
  it('carrier / agent commission replace the policies’ amounts for the period, like a statement the app reads', () => {
    const s = fromAi({ periodStart: '2026-11-24', periodEnd: '2026-11-30', lines: [
      { kind: 'income', description: 'Carrier commissions', amountCents: 100, category: 'Carrier commission' },
      { kind: 'expense', description: 'Ben', amountCents: 50, category: 'Agent commission' },
      { kind: 'expense', description: 'Rent', amountCents: 70, category: 'Rent' },
    ] });
    expect(s).toMatchObject({ date: '2026-11-30', from: '2026-11-24' });
    expect(s.lines.map((l) => !!l.replaces)).toEqual([true, true, false]);
  });
});
