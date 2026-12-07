import { describe, expect, it } from 'vitest';
import { canSubmit, phoneOf, portalHref, riskLines, submissionMailto, telHref } from '../submissionDraft';
import { EMPTY_MARKET_FINDER_FILTERS } from '../marketFinderInput';

describe('next step on a matched market', () => {
  it('only markets with a route can take a submission', () => {
    expect([canSubmit('ready'), canSubmit('partial'), canSubmit(null), canSubmit('not_ready'), canSubmit('inactive')]).toEqual([true, true, true, false, false]);
  });
  it('a portal link only when it is a web address', () => {
    expect(portalHref({ portalUrl: 'https://agents.example.com' })).toBe('https://agents.example.com');
    expect(portalHref({ portalUrl: 'agents.example.com' })).toBeNull();
    expect(portalHref({ portalUrl: 'javascript:alert(1)' })).toBeNull();
  });
  it('calls the submissions / underwriting contact first', () => {
    const contacts = [{ name: 'Billing', role: 'Cancellations / billing', phone: '555-111-2222' }, { name: 'Sam Lee', role: 'Underwriter', phone: '555-333-4444' }];
    expect(phoneOf({ contacts })).toEqual({ phone: '555-333-4444', who: 'Sam Lee' });
    expect(phoneOf({ contacts: [{ name: 'No phone', email: 'a@b.co' }] })).toBeNull();
    expect(telHref('1-866-915-9387')).toBe('tel:18669159387');
    expect(telHref('760-599-7242 ext. 373')).toBe('tel:7605997242,373');
  });
  it('the email is a draft to the market with the risk as searched; the agent fills in the client', () => {
    const href = submissionMailto('submissions@market.example', 'Sample Mutual', ['Domicile: TX', '5 units'], 'Sample Agency');
    expect(href.startsWith('mailto:submissions@market.example?subject=')).toBe(true);
    const body = decodeURIComponent(href.split('&body=')[1]);
    expect(decodeURIComponent(href.split('subject=')[1].split('&')[0])).toBe('New business submission — trucking risk — Sample Agency');
    expect(body).toContain('new trucking submission for Sample Mutual');
    expect(body).toContain('• Domicile: TX\n• 5 units');
    expect(body).toContain('Insured: \nDOT #: ');
  });
});

describe('the search as risk lines', () => {
  it('names each filter; blanks are left out', () => {
    expect(riskLines({ ...EMPTY_MARKET_FINDER_FILTERS, domicileState: 'TX', fleetSize: '5', yearsInBusiness: '2', yearsInBusinessMonths: '6', minDriverExperienceYears: '1', operationTypes: ['Dry Van', 'Reefer'], telematics: 'yes', coverageNeeded: ['Auto Liability'] })).toEqual([
      'Domicile: TX', 'Fleet: 5 units', 'Years in business: 2 years 6 months', 'Operations: Dry Van, Reefer', 'Least CDL experience: 1 year', 'Telematics: yes', 'Coverage needed: Auto Liability',
    ]);
    expect(riskLines({ ...EMPTY_MARKET_FINDER_FILTERS, newVenture: true, yearsInBusiness: '3' })).toEqual(['New venture']);
    expect(riskLines(EMPTY_MARKET_FINDER_FILTERS)).toEqual([]);
  });
});
