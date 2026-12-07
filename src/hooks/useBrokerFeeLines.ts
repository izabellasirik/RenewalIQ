import { useEffect, useState } from 'react';
import { fetchBrokerFeeSplits } from '../services/supabase/partnersRepo';
import type { BrokerFeeLine } from '../services/finance/money';

/**
 * The Broker fees tab's split for a period, for Income & expenses and Profit & loss: each policy's fee (income)
 * and the referral partner's and agent's shares (expenses). Empty while loading or when it can't be read.
 */
export function useBrokerFeeLines(from: string, to: string): BrokerFeeLine[] {
  const [lines, setLines] = useState<BrokerFeeLine[]>([]);
  useEffect(() => {
    let live = true;
    void fetchBrokerFeeSplits(from || null, to || null).then((r) => {
      if (!live) return;
      setLines(r.ok ? r.data.map((s) => ({ date: s.boundDate, feeCents: s.brokerFeeCents, partnerCents: s.partnerCents ?? 0, agentCents: s.agentCents ?? 0, client: s.clientName })) : []);
    });
    return () => {
      live = false;
    };
  }, [from, to]);
  return lines;
}
