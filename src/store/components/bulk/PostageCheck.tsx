import { useState } from "react";
import { formatCents } from "../../lib/money";
import { netAfterPostageCents, parseCardCount } from "../../lib/bulkBuying";
import { parseDollarsToCents } from "../../lib/sortingService";

// "Is it worth shipping?" — any buyer's per-1,000 offer, less the postage the
// seller was quoted. Every number is the seller's own: nothing here is our rate.

export default function PostageCheck({ cards }: { cards: number }) {
  const [typedCards, setTypedCards] = useState("");
  const [rate, setRate] = useState("");
  const [postage, setPostage] = useState("");

  const count = parseCardCount(typedCards) ?? cards;
  const rateCents = parseDollarsToCents(rate) ?? 0;
  const postageCents = parseDollarsToCents(postage) ?? 0;
  const ready = count > 0 && rateCents > 0 && postageCents > 0;
  const gross = Math.round((count / 1000) * rateCents);
  const net = netAfterPostageCents(count, rateCents, postageCents);
  const keepPercent = gross > 0 ? Math.round((net / gross) * 100) : 0;

  return (
    <div className="gg-bulkcalc">
      <div className="gg-form-grid">
        <div className="gg-field">
          <label htmlFor="post-cards">How many cards?</label>
          <input
            id="post-cards"
            inputMode="numeric"
            autoComplete="off"
            placeholder={cards > 0 ? cards.toLocaleString("en-US") : "e.g. 5,000"}
            value={typedCards}
            onChange={(e) => setTypedCards(e.target.value)}
          />
        </div>
        <div className="gg-field">
          <label htmlFor="post-rate">The buyer&rsquo;s offer per 1,000 ($)</label>
          <input id="post-rate" inputMode="decimal" autoComplete="off" value={rate} onChange={(e) => setRate(e.target.value)} />
        </div>
        <div className="gg-field">
          <label htmlFor="post-cost">Total postage you&rsquo;d pay ($)</label>
          <input id="post-cost" inputMode="decimal" autoComplete="off" value={postage} onChange={(e) => setPostage(e.target.value)} />
        </div>
      </div>
      <div className="gg-bulkcalc__result" aria-live="polite">
        {!ready ? (
          <p className="gg-card-meta">Fill in all three to see what you&rsquo;d keep.</p>
        ) : net > 0 ? (
          <>
            <p className="gg-bulkcalc__count">
              You&rsquo;d keep <strong>{formatCents(net)}</strong>
            </p>
            <p className="gg-card-meta">
              {formatCents(gross)} for the cards, less {formatCents(postageCents)} postage: {keepPercent}% of the offer.
              {keepPercent < 50 ? " More than half goes to the carrier, so a meetup is worth asking about." : ""}
            </p>
          </>
        ) : (
          <>
            <p className="gg-bulkcalc__count">Not worth mailing</p>
            <p className="gg-card-meta">
              {net === 0
                ? `Postage would use up the whole ${formatCents(gross)}.`
                : `Postage would cost ${formatCents(-net)} more than the ${formatCents(gross)} you'd be paid.`}{" "}
              Look for a buyer who&rsquo;ll meet you or cover shipping.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
