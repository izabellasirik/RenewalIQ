import type { AccessStatus, MarketAccess } from '../../types';
import type { MarketFinderFilters } from './marketFinderInput';

/**
 * Market Finder → a matched market's next step: open its portal, email a submission, or call. The email is a
 * draft in the agent's own email app (mailto:) — never sent from RenewalIQ. It carries the risk as searched;
 * the agent adds the client's name and attaches the application before sending.
 */

/** Markets that can take a submission now (a route on file, or partly). */
export const canSubmit = (status: AccessStatus | null | undefined) => status !== 'not_ready' && status !== 'inactive';

export const portalHref = (access: Pick<MarketAccess, 'portalUrl'>) => (access.portalUrl && /^https?:\/\/\S+$/i.test(access.portalUrl) ? access.portalUrl : null);

/** The first phone on file: a contact's, submissions / underwriting first. */
export function phoneOf(access: Pick<MarketAccess, 'contacts'>): { phone: string; who: string } | null {
  const withPhone = access.contacts.filter((c) => c.phone && /\d{3}.*\d{4}/.test(c.phone));
  const pick = withPhone.find((c) => /submi|underwrit|\buw\b|rep|desk|quote/i.test(c.role ?? '')) ?? withPhone[0];
  return pick ? { phone: pick.phone!, who: pick.name || pick.role || '' } : null;
}

/** tel: link for a phone as written ("1-866-915-9387", "760-599-7242 ext. 373"). */
export function telHref(phone: string): string {
  const m = /^(.*?)(?:\s*(?:ext\.?|x)\s*(\d+))?$/i.exec(phone.trim());
  const digits = (m?.[1] ?? phone).replace(/[^\d+]/g, '');
  return `tel:${digits}${m?.[2] ? `,${m[2]}` : ''}`;
}

/** mailto: a new-business submission draft to the market, with the risk as searched (one line per filter). */
export function submissionMailto(email: string, marketName: string, risk: string[], agencyName?: string | null): string {
  const subject = `New business submission — trucking risk${agencyName ? ` — ${agencyName}` : ''}`;
  const body = [
    'Hello,',
    '',
    `Please find a new trucking submission for ${marketName}.`,
    '',
    'Insured: ',
    'DOT #: ',
    'Effective date: ',
    '',
    ...(risk.length ? ['Risk:', ...risk.map((r) => `• ${r}`), ''] : []),
    'Application, MVRs and loss runs attached.',
    '',
    'Thank you,',
  ].join('\n');
  return `mailto:${encodeURIComponent(email).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

const span = (years: string, months: string) => {
  const y = Number(years) || 0;
  const m = Number(months) || 0;
  if (!y && !m) return '';
  return [y ? `${y} year${y === 1 ? '' : 's'}` : '', m ? `${m} month${m === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ');
};

/** The Market Finder search as lines for the submission email ("Domicile: TX", "Fleet: 5 units"). */
export function riskLines(f: MarketFinderFilters): string[] {
  const yib = span(f.yearsInBusiness, f.yearsInBusinessMonths);
  const cdl = span(f.minDriverExperienceYears, f.minDriverExperienceMonths);
  const tri = (v: string) => (v === 'yes' ? 'yes' : v === 'no' ? 'no' : '');
  return [
    f.domicileState && `Domicile: ${f.domicileState}`,
    f.operatingStates.length > 0 && `Operating states: ${f.operatingStates.join(', ')}`,
    f.fleetSize && `Fleet: ${f.fleetSize} unit${f.fleetSize === '1' ? '' : 's'}`,
    f.newVenture ? 'New venture' : yib && `Years in business: ${yib}`,
    f.operationTypes.length > 0 && `Operations: ${f.operationTypes.join(', ')}`,
    f.cargoText.trim() && `Cargo: ${f.cargoText.trim()}`,
    f.operatingRadius.trim() && `Radius: ${f.operatingRadius.trim()}`,
    cdl && `Least CDL experience: ${cdl}`,
    f.minDriverAge && `Youngest driver: ${f.minDriverAge}`,
    tri(f.telematics) && `Telematics: ${tri(f.telematics)}`,
    tri(f.dashcams) && `Dash cameras: ${tri(f.dashcams)}`,
    f.coverageNeeded.length > 0 && `Coverage needed: ${f.coverageNeeded.join(', ')}`,
  ].filter((x): x is string => !!x);
}
