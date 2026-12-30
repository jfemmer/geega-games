import { useId, useState } from "react";
import { formatCents } from "../../lib/money";
import { CONDITION_LABELS } from "../../lib/conditionLabels";
import { dollarsToCents } from "../../lib/consignmentReceiving";
import { MAX_MINIMUM_CENTS, minimumNotes, payoutAtMinimum } from "../../lib/consignmentMinimums";
import type { ConsignmentChannel } from "../../lib/consignmentMath";
import type { EstimatorConfig } from "../../lib/consignmentConfig";
import { setMinPrices, type MinPriceUpdate, type MyConsignedCard } from "../../lib/consignmentApi";

// Account > Consignments: the consignor's minimum price for each accepted
// card. Once we've graded a card and estimated its value, the consignor sees
// both and sets the lowest price they'll accept from a buyer, per card. The
// minimum doesn't include fees: marketplace fees, processing, postage, any
// insurance and our commission come out of the sale, so each entry shows
// about what they'd receive at that price. Cards wait unlisted until their
// minimum is set (agreement Section 2.8); set minimums can be changed for
// unsold cards, and the server raises a listing that's below a new minimum.

const finishName = (f: string) => (f === "nonfoil" ? "Non-foil" : f[0].toUpperCase() + f.slice(1));
const conditionName = (c: string | null) => (c ? (CONDITION_LABELS[c] ?? c) : "Not graded");

type Entry = { text: string; error: string | null };

function PayoutLine({
  minCents,
  estimatedValueCents,
  config,
  approved,
  insured,
}: {
  minCents: number;
  estimatedValueCents: number | null;
  config: EstimatorConfig | null;
  approved: readonly ConsignmentChannel[];
  insured: boolean;
}) {
  const payout = config ? payoutAtMinimum(config, approved, minCents, insured) : null;
  const notes = minimumNotes(minCents, estimatedValueCents, payout);
  return (
    <>
      {payout && (
        <p className="gg-mins__payout">
          If it sells for {formatCents(minCents)}, you'd receive about{" "}
          <strong>
            {payout.lowCents === payout.highCents ? formatCents(payout.lowCents) : `${formatCents(payout.lowCents)}–${formatCents(payout.highCents)}`}
          </strong>
          {payout.lowCents === payout.highCents ? "" : ", depending on where it sells,"} after fees, postage and our commission. An estimate.
        </p>
      )}
      {notes.includes("above_estimate") && <p className="gg-mins__note">That's above our estimate, so it may take longer to sell.</p>}
      {notes.includes("nothing_left") && (
        <p className="gg-mins__note">At {formatCents(minCents)}, fees and postage would use up the sale, so you'd receive nothing for it.</p>
      )}
    </>
  );
}

export function MinimumPrices({
  consignmentId,
  cards,
  config,
  approved,
  insured,
  onSaved,
}: {
  consignmentId: string;
  cards: MyConsignedCard[];
  config: EstimatorConfig | null;
  approved: readonly ConsignmentChannel[];
  insured: boolean;
  onSaved: (updates: MinPriceUpdate[]) => void;
}) {
  const ids = useId();
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [editing, setEditing] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const priceable = cards.filter((c) => c.status === "accepted" || c.status === "listed");
  if (priceable.length === 0) return null;
  const waiting = priceable.filter((c) => c.needsMinimum);
  const rows = [...waiting, ...priceable.filter((c) => !c.needsMinimum)];
  const isOpen = (c: MyConsignedCard) => c.needsMinimum || editing.has(c.id);
  const typed = rows.filter((c) => isOpen(c) && (entries[c.id]?.text ?? "").trim() !== "");

  const setText = (id: string, text: string) => setEntries((prev) => ({ ...prev, [id]: { text, error: null } }));

  async function save() {
    setMessage(null);
    const prices: { lotId: string; minPriceCents: number }[] = [];
    const next = { ...entries };
    let bad = false;
    for (const c of typed) {
      const cents = dollarsToCents(next[c.id]?.text);
      if (cents == null || cents < 1 || cents > MAX_MINIMUM_CENTS) {
        next[c.id] = { text: next[c.id]?.text ?? "", error: "Enter a dollar amount, like 12.50." };
        bad = true;
      } else {
        prices.push({ lotId: c.id, minPriceCents: cents });
      }
    }
    setEntries(next);
    if (bad || prices.length === 0) return;
    setBusy(true);
    try {
      const res = await setMinPrices({ consignmentId, prices });
      onSaved(res.updated);
      setEntries({});
      setEditing(new Set());
      const raised = res.updated.filter((u) => u.listed && u.listPriceRaisedTo != null);
      const parts = [`Saved ${res.updated.length} minimum price${res.updated.length === 1 ? "" : "s"}.`];
      if (raised.length) parts.push(`We raised the listing price to your new minimum for ${raised.map((u) => u.cardName).join(", ")}.`);
      parts.push(
        res.stillWaiting > 0
          ? `${res.stillWaiting} card${res.stillWaiting === 1 ? " still needs" : "s still need"} a minimum.`
          : "We'll list your cards once they're ready.",
      );
      setMessage({ ok: true, text: parts.join(" ") });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Could not save your minimum prices. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="gg-mins" aria-labelledby={`${ids}-title`}>
      <h3 id={`${ids}-title`}>{waiting.length ? "Set your minimum prices" : "Your minimum prices"}</h3>
      {waiting.length > 0 ? (
        <p className="gg-mins__intro">
          {waiting.length === 1
            ? "We've graded your card. Set the lowest price you'll accept from a buyer, per card."
            : `We've graded ${waiting.length} of your cards. For each one, set the lowest price you'll accept from a buyer, per card.`}{" "}
          <strong>Fees aren't included:</strong> marketplace fees, payment processing, postage, any insurance and
          our commission come out of the sale, so you'll receive less than your minimum. We won't list a card until you set its minimum.
        </p>
      ) : (
        <p className="gg-mins__intro">
          Your minimum is the lowest price a buyer pays for one card, before fees and our commission. You can change it for cards that haven't
          sold.
        </p>
      )}
      <ul className="gg-mins__list">
        {rows.map((card) => {
          const open = isOpen(card);
          const entry = entries[card.id] ?? { text: "", error: null };
          const cents = dollarsToCents(entry.text);
          const est = card.estimatedValueCents ?? null;
          const inputId = `${ids}-${card.id}`;
          return (
            <li key={card.id} className={`gg-mins__card${card.needsMinimum ? " is-waiting" : ""}`}>
              {card.imageUrl ? (
                <img src={card.imageUrl} alt="" loading="lazy" width={64} height={89} />
              ) : (
                <span className="gg-myconsign__noimg" aria-hidden="true" />
              )}
              <div className="gg-mins__body">
                <strong>{card.cardName}</strong>
                <span className="gg-card-meta">
                  {card.setName ?? card.setCode.toUpperCase()} #{card.collectorNumber} · {finishName(card.finish)} · {card.quantityAccepted}{" "}
                  {card.quantityAccepted === 1 ? "card" : "cards"}
                </span>
                <dl className="gg-mins__facts">
                  <div>
                    <dt>Condition</dt>
                    <dd>
                      {conditionName(card.condition)}
                      {card.declaredCondition && card.condition && card.declaredCondition !== card.condition && (
                        <span className="gg-card-meta"> (you described it as {conditionName(card.declaredCondition)})</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Our estimated value</dt>
                    <dd>{est != null ? `${formatCents(est)} per card` : "Not available"}</dd>
                  </div>
                </dl>
                {open ? (
                  <div className="gg-mins__entry">
                    <label className="gg-mins__label" htmlFor={inputId}>
                      Your minimum per card
                    </label>
                    <div className="gg-mins__row">
                      <span className="gg-mins__money">
                        <span aria-hidden="true">$</span>
                        <input
                          id={inputId}
                          inputMode="decimal"
                          autoComplete="off"
                          aria-label={`Your minimum per card for ${card.cardName}`}
                          aria-invalid={entry.error ? true : undefined}
                          placeholder={card.minPriceCents != null ? (card.minPriceCents / 100).toFixed(2) : undefined}
                          value={entry.text}
                          disabled={busy}
                          onChange={(e) => setText(card.id, e.target.value)}
                        />
                      </span>
                      {est != null && (
                        <button type="button" className="gg-btn gg-btn-ghost gg-btn-sm" disabled={busy} onClick={() => setText(card.id, (est / 100).toFixed(2))}>
                          Use {formatCents(est)}
                        </button>
                      )}
                      {!card.needsMinimum && (
                        <button
                          type="button"
                          className="gg-pe-link"
                          disabled={busy}
                          onClick={() => {
                            setEditing((prev) => {
                              const next = new Set(prev);
                              next.delete(card.id);
                              return next;
                            });
                            setText(card.id, "");
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                    {entry.error ? (
                      <p className="gg-field-error" role="alert">
                        {entry.error}
                      </p>
                    ) : (
                      typeof cents === "number" &&
                      cents > 0 && <PayoutLine minCents={cents} estimatedValueCents={est} config={config} approved={approved} insured={insured} />
                    )}
                  </div>
                ) : (
                  <p className="gg-mins__set">
                    Your minimum: <strong>{formatCents(card.minPriceCents ?? 0)}</strong> per card{" "}
                    <button
                      type="button"
                      className="gg-pe-link"
                      onClick={() => setEditing((prev) => new Set(prev).add(card.id))}
                      aria-label={`Change the minimum for ${card.cardName}`}
                    >
                      Change
                    </button>
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {message && (
        <p className={`gg-alert ${message.ok ? "gg-alert-ok" : "gg-alert-error"}`} role={message.ok ? "status" : "alert"}>
          {message.text}
        </p>
      )}
      {typed.length > 0 && (
        <button type="button" className="gg-btn gg-mins__save" disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : `Save ${typed.length === 1 ? "minimum price" : `${typed.length} minimum prices`}`}
        </button>
      )}
    </section>
  );
}

export default MinimumPrices;
