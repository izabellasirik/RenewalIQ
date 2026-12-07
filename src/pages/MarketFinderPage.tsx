import { AgencyMarketsNotice } from '../components/appetite/AgencyMarketsNotice';
import { useEffect, useMemo, useRef, useState } from 'react';
import { trackEvent } from '../services/productAnalytics/trackEvent';
import { motion, AnimatePresence } from 'framer-motion';
import { BookOpen, ChevronRight, Pencil, Search, Info, Plus, RotateCcw, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PageContainer } from '../components/layout/PageContainer';
import { Button, Badge, EmptyState } from '../components/ui';
import { MarketCard } from '../components/appetite/MarketCard';
import { canSubmit, riskLines } from '../services/appetite/submissionDraft';
import { MarketDetailDrawer } from '../components/appetite/MarketDetailDrawer';
import { AddToQuotesAction } from '../components/appetite/AddToQuotesAction';
import { StateListInput } from '../components/appetite/StateListInput';
import { CarrierDrawer, carrierRowFor, type Row as CarrierRow } from './CarriersPage';
import { useAccountsStore } from '../state/useAccountsStore';
import { matchAllMarkets, VERDICT_RANK } from '../services/appetite/matchingEngine';
import {
  buildProfileFromFilters,
  hasAnyFilter,
  EMPTY_MARKET_FINDER_FILTERS,
  filterDuration,
  OPERATION_TYPE_OPTIONS,
  COVERAGE_OPTIONS,
  type MarketFinderFilters,
  type TriState,
} from '../services/appetite/marketFinderInput';
import { US_STATES } from '../utils/usStates';
import type { AppetiteRecord, MatchResult, Verdict } from '../types';
import { VERDICT_LABELS } from '../types';
import { cn } from '../utils/cn';
import { formatDuration } from '../utils/duration';

const VERDICT_ORDER: Verdict[] = ['likely_match', 'possible_match', 'needs_more_information', 'not_eligible'];

function fieldLabelClass() {
  return 'mb-1 block text-xs font-medium text-[var(--color-ink-600)]';
}

function inputClass() {
  return 'w-full rounded-lg border border-[var(--color-ink-200)] px-3 py-2 text-sm text-[var(--color-ink-900)] outline-none placeholder:text-[var(--color-ink-400)] focus:border-[var(--color-brand-500)] focus:ring-2 focus:ring-[var(--color-brand-500)]/15';
}

function ToggleChips({ options, selected, onToggle }: { options: readonly string[]; selected: string[]; onToggle: (value: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const isActive = selected.includes(opt);
        return (
          <button
            key={opt}
            type="button"
            onClick={() => onToggle(opt)}
            className={cn(
              'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
              isActive
                ? 'border-[var(--color-brand-700)] bg-[var(--color-brand-800)]/8 text-[var(--color-brand-800)]'
                : 'border-[var(--color-ink-200)] text-[var(--color-ink-600)] hover:border-[var(--color-ink-300)]'
            )}
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

function TriStateToggle({ value, onChange }: { value: TriState; onChange: (v: TriState) => void }) {
  const options: { key: TriState; label: string }[] = [
    { key: 'unknown', label: 'Unknown' },
    { key: 'yes', label: 'Yes' },
    { key: 'no', label: 'No' },
  ];
  return (
    <div className="inline-flex rounded-lg border border-[var(--color-ink-200)] p-0.5">
      {options.map((opt) => (
        <button
          key={opt.key}
          type="button"
          onClick={() => onChange(opt.key)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
            value === opt.key ? 'bg-[var(--color-brand-800)] text-white' : 'text-[var(--color-ink-600)] hover:bg-[var(--color-ink-50)]'
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function toggleInArray(arr: string[], value: string): string[] {
  return arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];
}

interface FilterChip {
  id: string;
  label: string;
  onRemove: () => void;
}

function buildFilterChips(filters: MarketFinderFilters, update: <K extends keyof MarketFinderFilters>(key: K, value: MarketFinderFilters[K]) => void): FilterChip[] {
  const chips: FilterChip[] = [];

  if (filters.domicileState) chips.push({ id: 'domicileState', label: filters.domicileState, onRemove: () => update('domicileState', '') });

  filters.operatingStates.forEach((s) => {
    chips.push({ id: `opState-${s}`, label: `Operates in ${s}`, onRemove: () => update('operatingStates', filters.operatingStates.filter((x) => x !== s)) });
  });

  if (filters.fleetSize) chips.push({ id: 'fleetSize', label: `${filters.fleetSize} Power Units`, onRemove: () => update('fleetSize', '') });

  if (filters.newVenture) {
    chips.push({ id: 'newVenture', label: 'New Venture', onRemove: () => update('newVenture', false) });
  } else {
    const yib = filterDuration(filters.yearsInBusiness, filters.yearsInBusinessMonths);
    if (yib)
      chips.push({
        id: 'yearsInBusiness',
        label: `${formatDuration(yib)} in Business`,
        onRemove: () => {
          update('yearsInBusiness', '');
          update('yearsInBusinessMonths', '');
        },
      });
  }

  if (filters.operatingRadius.trim()) chips.push({ id: 'operatingRadius', label: filters.operatingRadius.trim(), onRemove: () => update('operatingRadius', '') });

  filters.operationTypes.forEach((t) => {
    chips.push({ id: `opType-${t}`, label: t, onRemove: () => update('operationTypes', filters.operationTypes.filter((x) => x !== t)) });
  });

  filters.cargoText
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .forEach((c) => {
      chips.push({
        id: `cargo-${c}`,
        label: c,
        onRemove: () =>
          update(
            'cargoText',
            filters.cargoText
              .split(',')
              .map((s) => s.trim())
              .filter((x) => x && x !== c)
              .join(', ')
          ),
      });
    });

  const minExp = filterDuration(filters.minDriverExperienceYears, filters.minDriverExperienceMonths);
  if (minExp)
    chips.push({
      id: 'minExp',
      label: `${formatDuration({ ...minExp, orMore: true })} driver experience`,
      onRemove: () => {
        update('minDriverExperienceYears', '');
        update('minDriverExperienceMonths', '');
      },
    });
  if (filters.minDriverAge) chips.push({ id: 'minAge', label: `Driver age ${filters.minDriverAge}+`, onRemove: () => update('minDriverAge', '') });
  if (filters.telematics !== 'unknown') chips.push({ id: 'telematics', label: `Telematics: ${filters.telematics === 'yes' ? 'Yes' : 'No'}`, onRemove: () => update('telematics', 'unknown') });
  if (filters.dashcams !== 'unknown') chips.push({ id: 'dashcams', label: `Dashcams: ${filters.dashcams === 'yes' ? 'Yes' : 'No'}`, onRemove: () => update('dashcams', 'unknown') });

  filters.coverageNeeded.forEach((c) => {
    chips.push({ id: `coverage-${c}`, label: c, onRemove: () => update('coverageNeeded', filters.coverageNeeded.filter((x) => x !== c)) });
  });

  return chips;
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-brand-800)]/8 py-1 pl-3 pr-1.5 text-xs font-medium text-[var(--color-brand-800)]">
      {label}
      <button onClick={onRemove} className="rounded-full p-0.5 hover:bg-[var(--color-brand-800)]/15 cursor-pointer" aria-label={`Remove ${label}`}>
        <X size={11} />
      </button>
    </span>
  );
}

function NeutralMarketList({ records, onOpen, onEdit }: { records: AppetiteRecord[]; onOpen: (record: AppetiteRecord) => void; /** Agency admins only. */ onEdit?: (record: AppetiteRecord) => void }) {
  return (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-400)]">All Markets</p>
      <div className="divide-y divide-[var(--color-ink-100)] overflow-hidden rounded-lg border border-[var(--color-ink-100)] bg-white">
        {records.map((r) => (
          <div key={r.id} className="flex items-center hover:bg-[var(--color-ink-50)]">
            <button
              type="button"
              onClick={() => onOpen(r)}
              className="flex min-w-0 flex-1 items-center justify-between gap-3 px-4 py-2.5 text-left focus-visible:bg-[var(--color-ink-50)] focus-visible:outline-none cursor-pointer"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-[var(--color-ink-800)]">{r.marketName}</p>
                {r.parentCompany !== r.marketName && <p className="truncate text-xs text-[var(--color-ink-400)]">{r.parentCompany}</p>}
              </div>
              <span className="flex shrink-0 items-center gap-2">
                <Badge tone="neutral">{r.marketType === 'direct' ? 'Direct' : 'MGA'}</Badge>
                {!onEdit && <ChevronRight size={14} className="text-[var(--color-ink-300)]" />}
              </span>
            </button>
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(r)}
                className="mr-3 inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[var(--color-brand-700)] hover:bg-[var(--color-brand-800)]/8 cursor-pointer"
                aria-label={`Edit ${r.marketName}`}
              >
                <Pencil size={12} /> Edit
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function MarketFinderPage() {
  const isAgencyAdmin = useAccountsStore((s) => s.agencyAccess?.role === 'admin');
  const inAgency = useAccountsStore((s) => !!s.agencyAccess);
  const navigate = useNavigate();
  const effectiveAppetiteRecords = useAccountsStore((s) => s.effectiveAppetiteRecords);
  const loadEffectiveAppetiteRecords = useAccountsStore((s) => s.loadEffectiveAppetiteRecords);
  useEffect(() => {
    loadEffectiveAppetiteRecords();
  }, [loadEffectiveAppetiteRecords]);

  const [filters, setFilters] = useState<MarketFinderFilters>(EMPTY_MARKET_FINDER_FILTERS);
  const [selected, setSelected] = useState<MatchResult | null>(null);
  /** A market opened from All Markets (no filters yet) — shown without a match verdict. */
  const [browsedRecordId, setBrowsedRecordId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editRow, setEditRow] = useState<CarrierRow | 'new' | null>(null);
  const reloadCarrierAppetite = useAccountsStore((s) => s.reloadCarrierAppetite);

  function update<K extends keyof MarketFinderFilters>(key: K, value: MarketFinderFilters[K]) {
    setFilters((f) => ({ ...f, [key]: value }));
  }

  const filtersActive = hasAnyFilter(filters);

  // Live: every filter change re-runs the SAME matchAllMarkets engine used by account-specific
  // Carrier Appetite — no staging/"apply" step, no second matching implementation.
  const visibleResults = useMemo(() => {
    if (!filtersActive) return [];
    const profile = buildProfileFromFilters(filters);
    let results = matchAllMarkets(effectiveAppetiteRecords, profile);

    if (filters.coverageNeeded.length > 0) {
      const wanted = filters.coverageNeeded.map((c) => c.toLowerCase());
      results = results.filter((r) => {
        const record = effectiveAppetiteRecords.find((rec) => rec.id === r.appetiteRecordId);
        const lines = record?.linesOffered;
        if (!lines || lines.value === null) return true; // unconfirmed lines never excluded — don't guess
        return lines.value.some((line) => wanted.includes(line.toLowerCase()));
      });
    }

    // Markets the agency can't submit to yet (no appointment / route) go last, whatever their fit.
    const blocked = (r: (typeof results)[number]) => (canSubmit(r.access?.status) ? 0 : 1);
    return [...results].sort((a, b) => blocked(a) - blocked(b) || VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] || b.verifiedMatchCount - a.verifiedMatchCount || b.matchScore - a.matchScore);
  }, [filters, filtersActive, effectiveAppetiteRecords]);

  // Founder Analytics: Market Finder updates live, so filter changes alone are not a search. A search
  // counts as completed only when the broker opens a market from its results — once per set of filters.
  // Market Finder isn't tied to an account; the account counts come from "Add to Quotes".
  const searchSignature = filtersActive ? JSON.stringify(filters) : '';
  const usedSearches = useRef(new Set<string>());
  function recordSearchUsed() {
    if (!searchSignature || usedSearches.current.has(searchSignature)) return;
    usedSearches.current.add(searchSignature);
    trackEvent('market_search_completed', { metadata: { source: 'market_finder', count: visibleResults.length } });
  }

  // After an edit (or any appetite change) the open market shows its recalculated verdict.
  useEffect(() => {
    setSelected((cur) => (cur ? (visibleResults.find((r) => r.appetiteRecordId === cur.appetiteRecordId) ?? cur) : cur));
  }, [visibleResults]);

  const countsByVerdict = useMemo(() => {
    const counts: Record<Verdict, number> = { likely_match: 0, possible_match: 0, needs_more_information: 0, not_eligible: 0 };
    for (const r of visibleResults) counts[r.verdict]++;
    return counts;
  }, [visibleResults]);

  const chips = useMemo(() => buildFilterChips(filters, update), [filters]);
  const agencyName = useAccountsStore((s) => s.agencyAccess?.agencyName ?? null);
  const risk = useMemo(() => riskLines(filters), [filters]);
  const selectedRecordId = selected?.appetiteRecordId ?? browsedRecordId;
  const selectedRecord = selectedRecordId ? effectiveAppetiteRecords.find((r) => r.id === selectedRecordId) ?? null : null;

  function handleClear() {
    setFilters(EMPTY_MARKET_FINDER_FILTERS);
  }

  return (
    <PageContainer>
      {/*
        Grid layout, three top-level items placed explicitly (not relying on `order-*`):
          - header: page title/subtitle/disclaimer
          - filters: the filter panel
          - results: chips/count/cards
        DOM order is header → filters → results, which is exactly the desired stacked order below
        `lg:` (single column, no explicit placement active) — phones and portrait/narrow tablets,
        where the app shell's fixed 256px Sidebar (see components/layout/Sidebar.tsx) would leave
        too little room for a 300px filters column plus usable results. At `lg:` (1024px) and up,
        explicit grid placement moves the header above the results in a second column while filters
        spans the full height of the first column, so filters is reachable at the top of the page
        and stays put via its own sticky+scroll region, without depending on how long the results
        column gets.
      */}
      <AgencyMarketsNotice />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[300px_1fr] lg:items-start">
        <div className="lg:col-start-2 lg:row-start-1">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-ink-900)]">Market Finder</h1>
            {inAgency && (
              <Button variant="secondary" icon={<BookOpen size={15} />} onClick={() => navigate('/market-finder/directory')}>
                Market directory
              </Button>
            )}
            {/* Agency admins add a market here, and edit one by opening it (the database enforces who can). */}
            {isAgencyAdmin && (
              <Button icon={<Plus size={15} />} onClick={() => setEditRow('new')}>
                Add Market
              </Button>
            )}
          </div>
          <p className="mt-2 flex items-start gap-1.5 text-xs text-[var(--color-ink-400)]">
            <Info size={13} className="mt-0.5 shrink-0" />
            Carrier appetite changes frequently. RenewalIQ recommendations are based on the latest information available and should be confirmed with the market before binding.
          </p>
        </div>

        <div className="flex flex-col gap-4 rounded-xl border border-[var(--color-ink-100)] bg-white p-4 lg:sticky lg:top-4 lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:max-h-[calc(100dvh-5.5rem)] lg:overflow-y-auto lg:overscroll-contain scrollbar-thin">
          <p className="text-sm font-semibold text-[var(--color-ink-900)]">Filters</p>

          <div>
            <label className={fieldLabelClass()}>Domicile State</label>
            <select value={filters.domicileState} onChange={(e) => update('domicileState', e.target.value)} className={inputClass()}>
              <option value="">Any</option>
              {US_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name} ({s.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={fieldLabelClass()}>Operating States</label>
            <StateListInput value={filters.operatingStates} onChange={(states) => update('operatingStates', states)} placeholder="e.g. NJ, NY, PA" className={inputClass()} />
          </div>

          <div>
            <label className={fieldLabelClass()}>Fleet Size</label>
            <input type="number" min={0} value={filters.fleetSize} onChange={(e) => update('fleetSize', e.target.value)} placeholder="Units" className={inputClass()} />
          </div>

          <div>
            <p className={fieldLabelClass()}>Years in Business</p>
            <div className="grid grid-cols-2 gap-2.5">
              <input type="number" min={0} value={filters.yearsInBusiness} onChange={(e) => update('yearsInBusiness', e.target.value)} placeholder="Years" aria-label="Years in business — years" className={inputClass()} disabled={filters.newVenture} />
              <input type="number" min={0} max={11} value={filters.yearsInBusinessMonths} onChange={(e) => update('yearsInBusinessMonths', e.target.value)} placeholder="Months" aria-label="Years in business — months" className={inputClass()} disabled={filters.newVenture} />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-[var(--color-ink-600)]">
            <input
              type="checkbox"
              checked={filters.newVenture}
              onChange={(e) => update('newVenture', e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[var(--color-ink-300)] accent-[var(--color-brand-700)]"
            />
            New venture (no exact years known)
          </label>

          <div>
            <label className={fieldLabelClass()}>Operating Radius</label>
            <input value={filters.operatingRadius} onChange={(e) => update('operatingRadius', e.target.value)} placeholder="e.g. 500 miles or Regional" className={inputClass()} />
          </div>

          <div>
            <label className={fieldLabelClass()}>Operation Type</label>
            <ToggleChips options={OPERATION_TYPE_OPTIONS} selected={filters.operationTypes} onToggle={(v) => update('operationTypes', toggleInArray(filters.operationTypes, v))} />
          </div>

          <div>
            <label className={fieldLabelClass()}>Cargo / Commodity</label>
            <input value={filters.cargoText} onChange={(e) => update('cargoText', e.target.value)} placeholder="e.g. steel, produce" className={inputClass()} />
          </div>

          <div>
            <p className={fieldLabelClass()}>Min. Driver Experience</p>
            <div className="grid grid-cols-2 gap-2.5">
              <input type="number" min={0} value={filters.minDriverExperienceYears} onChange={(e) => update('minDriverExperienceYears', e.target.value)} placeholder="Years" aria-label="Minimum driver experience — years" className={inputClass()} />
              <input type="number" min={0} max={11} value={filters.minDriverExperienceMonths} onChange={(e) => update('minDriverExperienceMonths', e.target.value)} placeholder="Months" aria-label="Minimum driver experience — months" className={inputClass()} />
            </div>
          </div>

          <div>
            <label className={fieldLabelClass()}>Min. Driver Age</label>
            <input type="number" min={0} value={filters.minDriverAge} onChange={(e) => update('minDriverAge', e.target.value)} placeholder="Age" className={inputClass()} />
          </div>

          <div>
            <p className={fieldLabelClass()}>Telematics</p>
            <TriStateToggle value={filters.telematics} onChange={(v) => update('telematics', v)} />
          </div>
          <div>
            <p className={fieldLabelClass()}>Dashcams</p>
            <TriStateToggle value={filters.dashcams} onChange={(v) => update('dashcams', v)} />
          </div>

          <div>
            <label className={fieldLabelClass()}>Coverage Needed</label>
            <ToggleChips options={COVERAGE_OPTIONS} selected={filters.coverageNeeded} onToggle={(v) => update('coverageNeeded', toggleInArray(filters.coverageNeeded, v))} />
          </div>

          <Button variant="secondary" icon={<RotateCcw size={14} />} onClick={handleClear} disabled={!filtersActive} className="mt-1">
            Clear Filters
          </Button>
        </div>

        <div className="min-w-0 lg:col-start-2 lg:row-start-2">
          {!filtersActive ? (
            <div className="flex flex-col gap-6">
              <NeutralMarketList
                records={effectiveAppetiteRecords}
                onOpen={(record) => {
                  setSelected(null);
                  setBrowsedRecordId(record.id);
                  setDrawerOpen(true);
                }}
                onEdit={
                  isAgencyAdmin
                    ? (record) => {
                        // After saving (or cancelling), the form returns to this market's details.
                        setSelected(null);
                        setBrowsedRecordId(record.id);
                        setEditRow(carrierRowFor(record, useAccountsStore.getState().agencyCarriers));
                      }
                    : undefined
                }
              />
            </div>
          ) : (
            <>
              {chips.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {chips.map((c) => (
                    <Chip key={c.id} label={c.label} onRemove={c.onRemove} />
                  ))}
                </div>
              )}

              <div className="mb-4">
                {visibleResults.length === 0 ? (
                  <p className="text-sm text-[var(--color-ink-500)]">0 markets match these filters</p>
                ) : (
                  <p className="text-sm text-[var(--color-ink-600)]">
                    {VERDICT_ORDER.filter((v) => countsByVerdict[v] > 0)
                      .map((v) => `${countsByVerdict[v]} ${VERDICT_LABELS[v]}`)
                      .join(' · ')}
                  </p>
                )}
              </div>

              {visibleResults.length === 0 ? (
                <EmptyState icon={<Search size={22} strokeWidth={1.5} />} title="No markets to show" description="Try removing a filter." />
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  <AnimatePresence mode="popLayout">
                    {visibleResults.map((result) => (
                      <motion.div
                        key={result.appetiteRecordId}
                        layout
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.18 }}
                      >
                        <MarketCard
                          result={result}
                          risk={risk}
                          agencyName={agencyName}
                          onClick={() => {
                            setBrowsedRecordId(null);
                            setSelected(result);
                            recordSearchUsed();
                            trackEvent('carrier_match_opened', { metadata: { source: 'market_finder' } });
                            setDrawerOpen(true);
                          }}
                          onEdit={
                            isAgencyAdmin
                              ? () => {
                                  const record = effectiveAppetiteRecords.find((r) => r.id === result.appetiteRecordId);
                                  if (!record) return;
                                  setBrowsedRecordId(null);
                                  setSelected(result);
                                  setEditRow(carrierRowFor(record, useAccountsStore.getState().agencyCarriers));
                                }
                              : undefined
                          }
                        />
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <MarketDetailDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        record={selectedRecord}
        result={selected}
        actions={(record) => <AddToQuotesAction key={record.id} record={record} />}
        onEdit={
          isAgencyAdmin
            ? (record) => {
                setDrawerOpen(false);
                setEditRow(carrierRowFor(record, useAccountsStore.getState().agencyCarriers));
              }
            : undefined
        }
      />
      {/* The same carrier form as Manage Appetite; saving updates matching at once and reopens the market. */}
      <CarrierDrawer
        row={editRow}
        onClose={() => {
          // Back to the market it was opened from (not after "Add Market").
          if (editRow !== 'new') setDrawerOpen(true);
          setEditRow(null);
        }}
        onSaved={async () => {
          const wasNew = editRow === 'new';
          setEditRow(null);
          await reloadCarrierAppetite();
          if (!wasNew) setDrawerOpen(true);
        }}
        onArchived={async () => {
          setEditRow(null);
          setSelected(null);
          setBrowsedRecordId(null);
          await reloadCarrierAppetite();
        }}
      />
    </PageContainer>
  );
}
