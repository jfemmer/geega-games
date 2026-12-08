import { useState } from "react";
import { Link } from "../../lib/router";
import { formatCents } from "../../lib/money";
import {
  BULK_CATEGORIES,
  bulkEstimateCents,
  bulkQuotePath,
  parseCardCount,
  type BulkCategory,
  type PublicBulkRates,
} from "../../lib/bulkBuying";

// A rough value from the owner's own bulk rates. Renders nothing at all until
// the owner has set rates and turned this on (admin → Acquisitions → Bulk
// rates), so no rate is ever shown that the owner didn't approve.

export default function BulkValueEstimate({ rates }: { rates: PublicBulkRates }) {
  const [typed, setTyped] = useState<Partial<Record<BulkCategory, string>>>({});
  if (!rates.estimatorEnabled) return null;

  const shown = BULK_CATEGORIES.flatMap((c) => {
    const rate = rates.rates.find((r) => r.category === c.key);
    return rate ? [{ ...c, rate: rate.ratePerThousandCents }] : [];
  });
  const counts: Partial<Record<BulkCategory, number>> = {};
  for (const c of shown) counts[c.key] = parseCardCount(typed[c.key] ?? "") ?? 0;
  const totalCards = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  const cents = bulkEstimateCents(rates.rates, counts);
  const belowMinimum = rates.minimumCards !== null && totalCards > 0 && totalCards < rates.minimumCards;

  return (
    <section className="gg-collect-section" id="bulk-estimate">
      <h2>What we&rsquo;d pay, roughly</h2>
      <div className="gg-referral-card gg-bulkcalc">
        {shown.map((c) => (
          <div className="gg-field gg-bulkcalc__row" key={c.key}>
            <label htmlFor={`bulk-${c.key}`}>
              {c.label}
              <span className="gg-card-meta">
                {c.hint} · {formatCents(c.rate)} per 1,000
              </span>
            </label>
            <input
              id={`bulk-${c.key}`}
              inputMode="numeric"
              autoComplete="off"
              placeholder="0"
              value={typed[c.key] ?? ""}
              onChange={(e) => setTyped((t) => ({ ...t, [c.key]: e.target.value }))}
            />
          </div>
        ))}
        <div className="gg-bulkcalc__result" aria-live="polite">
          <p className="gg-bulkcalc__count">
            Roughly <strong>{formatCents(cents)}</strong>
          </p>
          {belowMinimum && (
            <p className="gg-card-meta">
              We usually buy bulk in lots of {rates.minimumCards!.toLocaleString("en-US")} cards or more.
            </p>
          )}
          {rates.shippingNote && <p className="gg-card-meta">{rates.shippingNote}</p>}
          <Link to={bulkQuotePath(totalCards)} className="gg-btn">
            Get a real offer
          </Link>
        </div>
        <p className="gg-card-meta">
          An estimate, not an offer. What we pay depends on what&rsquo;s actually in the boxes, the
          condition, shipping costs and our own look through the cards, and we may decide not to buy.
          Cards worth more than bulk aren&rsquo;t counted here.
        </p>
      </div>
    </section>
  );
}
