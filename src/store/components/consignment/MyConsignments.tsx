import { useEffect, useId, useState } from "react";
import { Link } from "../../lib/router";
import { CHANNEL_LABELS, CONSIGNMENT_CHANNELS, type ConsignmentChannel } from "../../lib/consignmentMath";
import { consignmentLabel, describeChannelFees } from "../../lib/consignmentAgreement";
import { formatBps } from "../../lib/consignmentMath";
import { formatCents } from "../../lib/money";
import {
  accountSignPath,
  loadMyConsignments,
  setInsuranceElection,
  signedAgreementUrl,
  useEstimatorConfig,
  type MyAgreement,
  type MyConsignedCard,
  type MyConsignment,
  type MyConsignmentPayout,
  type MyConsignmentSale,
  type MinPriceUpdate,
} from "../../lib/consignmentApi";
import { PayoutEstimator } from "./PayoutEstimator";
import { InsuranceOptions } from "./ShippingInsuranceChoice";
import { MinimumPrices } from "./MinimumPrices";
import { ChannelSettings } from "./ChannelSettings";
import { insuranceCostExample, type InsuranceCostExample } from "../../lib/consignmentInsurance";

// Account > Consignments: each of the consignor's consignments with its
// status, an agreement waiting for their signature (opened right here, or an
// updated one, which says what changed), the channels in force (each with a
// switch, Section 3.3), the insurance choice in force (with a switch between
// Option A and Option B: insurance is recommended, and declining needs its
// own risk confirmation), the minimum price for each accepted card (set once
// we've graded it and estimated its value; fees not included), the terms
// they signed,
// their signed agreement (PDF), and the payout estimator limited to the
// channels they approved. Only their own consignments are ever loaded
// (my_consignments()), including the cards we received and how each line's
// inspection went, what has sold (and, once final, the full settlement:
// expenses, commission and payout), and the payouts we've sent.

const STATUS_LABELS: Record<MyConsignment["status"], string> = {
  draft: "Being set up",
  awaiting_signature: "Waiting for your signature",
  signed: "Signed: send us your cards",
  inventory_received: "Cards received",
  active: "Active",
  terminated: "Ended",
  closed: "Closed",
};

const dateLabel = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * 86_400_000).toISOString();
}

function PdfLink({ agreement }: { agreement: MyAgreement }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="gg-myconsign__pdf">
      <button
        type="button"
        className="gg-btn gg-btn-sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const tab = window.open("", "_blank");
          try {
            const url = await signedAgreementUrl(agreement.id);
            if (tab) tab.location.href = url;
            else window.location.href = url;
          } catch (e) {
            tab?.close();
            setError(e instanceof Error ? e.message : "Could not open the PDF.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Opening…" : "Download signed agreement (PDF)"}
      </button>
      {error && (
        <span className="gg-field-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

const CARD_STATUS: Record<MyConsignedCard["status"], string> = {
  submitted: "Expected",
  received: "Received, waiting for inspection",
  under_inspection: "Being inspected",
  accepted: "Accepted",
  rejected: "Not accepted",
  listed: "Listed for sale",
  reserved_for_sale: "In a pending sale",
  sold: "Sold",
  returned: "Returned to you",
};
const DECIDED = new Set<MyConsignedCard["status"]>(["accepted", "rejected", "listed", "reserved_for_sale", "sold", "returned"]);
const finishName = (f: string) => (f === "nonfoil" ? "Non-foil" : f[0].toUpperCase() + f.slice(1));

function YourCards({ cards }: { cards: MyConsignedCard[] }) {
  const totals = cards.reduce(
    (t, card) => ({
      received: t.received + (card.quantitySubmitted ?? 0),
      accepted: t.accepted + (DECIDED.has(card.status) ? card.quantityAccepted : 0),
      rejected: t.rejected + (DECIDED.has(card.status) ? card.quantityRejected : 0),
      waiting: t.waiting + (DECIDED.has(card.status) ? 0 : (card.quantitySubmitted ?? 0)),
    }),
    { received: 0, accepted: 0, rejected: 0, waiting: 0 },
  );
  return (
    <section className="gg-myconsign__cards" aria-label="Your cards">
      <h3>Your cards</h3>
      <p className="gg-card-meta">
        {totals.received} received · {totals.accepted} accepted · {totals.rejected} not accepted
        {totals.waiting ? ` · ${totals.waiting} waiting for inspection` : ""}
      </p>
      <ul className="gg-myconsign__cardlist">
        {cards.map((card) => {
          const decided = DECIDED.has(card.status);
          return (
            <li key={card.id} className="gg-myconsign__card">
              {card.imageUrl ? <img src={card.imageUrl} alt="" loading="lazy" width={48} height={67} /> : <span className="gg-myconsign__noimg" aria-hidden="true" />}
              <div>
                <strong>{card.cardName}</strong>
                <span className="gg-card-meta">
                  {card.setName ?? card.setCode.toUpperCase()} #{card.collectorNumber} · {finishName(card.finish)}
                </span>
                <span className="gg-card-meta">
                  {decided && card.status !== "rejected"
                    ? `${card.quantityAccepted} of ${card.quantitySubmitted ?? card.quantityAccepted} accepted${card.condition ? `, graded ${card.condition}` : ""}`
                    : `${card.quantitySubmitted ?? "?"} received${card.declaredCondition ? `, described as ${card.declaredCondition}` : ""}`}
                  {decided && card.estimatedValueCents != null ? ` · estimated ${formatCents(card.estimatedValueCents)} each` : ""}
                  {card.status === "listed" && card.listPriceCents != null ? ` · listed at ${formatCents(card.listPriceCents)}` : ""}
                  {decided && card.minPriceCents != null ? ` · your minimum ${formatCents(card.minPriceCents)}` : ""}
                </span>
                {decided && card.rejectionReason && <span className="gg-myconsign__reason">{card.status === "rejected" ? "Why: " : "Note: "}{card.rejectionReason}</span>}
              </div>
              <span className={`gg-myconsign__cardstatus gg-myconsign__cardstatus--${card.needsMinimum ? "needs-minimum" : card.status}`}>
                {card.needsMinimum ? "Set your minimum" : (CARD_STATUS[card.status] ?? card.status)}
              </span>
            </li>
          );
        })}
      </ul>
      {totals.rejected > 0 && (
        <p className="gg-card-meta">Cards we don't accept are returned to you as described in your agreement. Questions? Contact us.</p>
      )}
    </section>
  );
}

const SALE_STATUS: Record<MyConsignmentSale["status"], string> = {
  open: "Sold",
  settled: "Settled: payout coming",
  paid: "Paid to you",
  cancelled: "Cancelled",
};
const PAYOUT_METHOD: Record<string, string> = {
  paypal: "PayPal",
  venmo: "Venmo",
  zelle: "Zelle",
  check: "Check",
  ach: "Bank transfer",
  store_credit: "Store credit",
};

function saleStage(s: MyConsignmentSale, now: number): string {
  if (s.status !== "open") return SALE_STATUS[s.status];
  if (!s.deliveredAt) return s.shippedAt ? "Sold · on its way to the buyer" : "Sold · shipping soon";
  if (s.payableAt && new Date(s.payableAt).getTime() > now) return `Delivered · buyer inspection until ${dateLabel(s.payableAt)}`;
  return "Delivered · being settled";
}

function YourSales({ sales, payouts }: { sales: MyConsignmentSale[]; payouts: MyConsignmentPayout[] }) {
  const [now] = useState(() => Date.now());
  const live = sales.filter((s) => s.status !== "cancelled");
  const paid = payouts.filter((p) => !p.voided).reduce((n, p) => n + p.amountCents, 0);
  const owed = sales.filter((s) => s.status === "settled").reduce((n, s) => n + (s.settlement?.payoutCents ?? 0), 0);
  return (
    <section className="gg-myconsign__cards" aria-label="Your sales">
      <h3>Sales and payouts</h3>
      <p className="gg-card-meta">
        {live.length} sold · {formatCents(owed)} settled and on its way · {formatCents(paid)} paid to you
      </p>
      {sales.length > 0 && (
        <ul className="gg-myconsign__cardlist">
          {sales.map((s) => (
            <li key={s.id} className="gg-myconsign__sale">
              <div>
                <strong>{s.cardName}</strong>
                <span className="gg-card-meta">
                  {s.quantity} × {formatCents(s.unitPriceCents)} on {CHANNEL_LABELS[s.channel]} · {dateLabel(s.soldAt)}
                </span>
                {s.cancelReason && <span className="gg-card-meta">{s.cancelReason}</span>}
                {s.settlement && (
                  <details className="gg-myconsign__settle">
                    <summary>Your payout: {formatCents(s.settlement.payoutCents)}</summary>
                    <dl>
                      <div>
                        <dt>Final selling price</dt>
                        <dd>{formatCents(s.grossCents)}</dd>
                      </div>
                      {s.settlement.postageCents > 0 && (
                        <div>
                          <dt>Postage (after the buyer's shipping)</dt>
                          <dd>−{formatCents(s.settlement.postageCents)}</dd>
                        </div>
                      )}
                      {s.settlement.insuranceCents > 0 && (
                        <div>
                          <dt>Shipping insurance</dt>
                          <dd>−{formatCents(s.settlement.insuranceCents)}</dd>
                        </div>
                      )}
                      {s.settlement.marketplaceFeeCents > 0 && (
                        <div>
                          <dt>Marketplace fee</dt>
                          <dd>−{formatCents(s.settlement.marketplaceFeeCents)}</dd>
                        </div>
                      )}
                      {s.settlement.processingFeeCents > 0 && (
                        <div>
                          <dt>Payment processing</dt>
                          <dd>−{formatCents(s.settlement.processingFeeCents)}</dd>
                        </div>
                      )}
                      {s.settlement.otherExpenseCents > 0 && (
                        <div>
                          <dt>{s.settlement.otherExpenseNote ?? "Other approved expense"}</dt>
                          <dd>−{formatCents(s.settlement.otherExpenseCents)}</dd>
                        </div>
                      )}
                      <div>
                        <dt>Net sale amount</dt>
                        <dd>{formatCents(s.settlement.netSaleCents)}</dd>
                      </div>
                      <div>
                        <dt>Commission ({formatBps(s.settlement.commissionRateBps)})</dt>
                        <dd>−{formatCents(s.settlement.commissionCents)}</dd>
                      </div>
                      <div>
                        <dt>
                          <strong>Your payout</strong>
                        </dt>
                        <dd>
                          <strong>{formatCents(s.settlement.payoutCents)}</strong>
                        </dd>
                      </div>
                    </dl>
                  </details>
                )}
              </div>
              <span className={`gg-myconsign__cardstatus gg-myconsign__cardstatus--sale-${s.status}`}>{saleStage(s, now)}</span>
            </li>
          ))}
        </ul>
      )}
      {payouts.length > 0 && (
        <ul className="gg-myconsign__payouts">
          {payouts.map((p) => (
            <li key={p.id} className={p.voided ? "gg-myconsign__payout--void" : undefined}>
              {dateLabel(p.paidAt)}: {formatCents(p.amountCents)} by {PAYOUT_METHOD[p.method] ?? p.method} for {p.saleCount} sale{p.saleCount === 1 ? "" : "s"}
              {p.reference ? ` (ref. ${p.reference})` : ""}
              {p.voided ? " · cancelled" : ""}
            </li>
          ))}
        </ul>
      )}
      <p className="gg-card-meta">
        Each sale is paid after the buyer's inspection period ends. Your payout is the selling price less the actual transaction expenses, less our
        commission.
      </p>
    </section>
  );
}

function InsuranceSetting({
  consignmentId,
  current,
  service,
  includedCoverageCents,
  example,
  onSaved,
}: {
  consignmentId: string;
  current: boolean | null;
  service: string;
  includedCoverageCents: number;
  example: InsuranceCostExample | null;
  onSaved: (additionalInsurance: boolean) => void;
}) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<boolean | null>(current);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const covered = formatCents(includedCoverageCents);

  async function save(next: boolean, acceptRisk: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await setInsuranceElection({ consignmentId, additionalInsurance: next, acceptRisk });
      onSaved(res.additionalInsurance);
      setChoice(res.additionalInsurance);
      setAccepted(false);
      setOpen(false);
      const done = !res.changed
        ? "That's already your choice."
        : res.additionalInsurance
          ? "Insurance is on for every package we ship from now on."
          : "Saved. You've declined additional insurance for packages we ship from now on.";
      setMessage({ ok: true, text: res.changed && res.emailed ? `${done} We've emailed you a confirmation.` : done });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Could not save your choice. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const canSave = choice !== null && choice !== current && (choice || accepted);
  return (
    <section className="gg-myconsign__ins" aria-labelledby={`${ids}-title`}>
      <h3 id={`${ids}-title`}>Shipping insurance</h3>
      {current === false ? (
        <div className="gg-consign__risk gg-consign__risk--warn" role="note">
          <p>
            <strong>You've declined additional insurance.</strong> If a package with your cards worth more than {covered} is lost or damaged,
            you lose everything above that. We strongly recommend turning it on.
          </p>
          <button type="button" className="gg-btn gg-btn-sm" disabled={busy} onClick={() => void save(true, false)}>
            {busy ? "Saving…" : "Turn on insurance"}
          </button>
        </div>
      ) : current === true ? (
        <p className="gg-myconsign__insok">
          Additional insurance is on (recommended). Packages worth more than {covered} are insured for their full value.
        </p>
      ) : null}
      {message && (
        <p className={`gg-alert ${message.ok ? "gg-alert-ok" : "gg-alert-error"}`} role={message.ok ? "status" : "alert"}>
          {message.text}
        </p>
      )}
      <details className="gg-myconsign__terms" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Change my insurance choice</summary>
        <div className="gg-myconsign__insform">
          <InsuranceOptions
            name={`${ids}-ins`}
            value={choice}
            onChange={(v) => {
              setChoice(v);
              if (v) setAccepted(false);
            }}
            declineAccepted={accepted}
            onDeclineAccepted={setAccepted}
            service={service}
            includedCoverageCents={includedCoverageCents}
            example={example}
            disabled={busy}
          />
          <p className="gg-consign__hint">A change applies to packages we ship after you make it. We'll email you a confirmation.</p>
          <button
            type="button"
            className="gg-btn"
            disabled={busy || !canSave}
            onClick={() => choice !== null && void save(choice, choice === false && accepted)}
          >
            {busy ? "Saving…" : "Save my choice"}
          </button>
        </div>
      </details>
    </section>
  );
}

function ConsignmentCard({ c }: { c: MyConsignment }) {
  // The agreement in force (a newer signature replaces an older one).
  const signed = c.agreements.find((a) => a.status === "signed" && !a.supersededAt) ?? null;
  const pending = c.agreements.find((a) => a.status === "pending") ?? null;
  const replaced = c.agreements.filter((a) => a.status === "signed" && a.supersededAt);
  const terms = (signed ?? pending)?.terms;
  const ended = c.status === "terminated" || c.status === "closed";
  const [loadedAt] = useState(() => Date.now());
  const pendingExpired = pending !== null && new Date(pending.expiresAt).getTime() <= loadedAt;
  const [channels, setChannels] = useState(c.elections.channels);
  const approved = CONSIGNMENT_CHANNELS.filter((ch) => channels[ch] === true);
  const config = useEstimatorConfig();
  const [showEstimator, setShowEstimator] = useState(false);
  const [insurance, setInsurance] = useState<boolean | null>(c.elections.additionalInsurance);
  const [cards, setCards] = useState<MyConsignedCard[]>(c.cards ?? []);
  const applyMinimums = (updates: MinPriceUpdate[]) =>
    setCards((prev) =>
      prev.map((card) => {
        const u = updates.find((x) => x.lotId === card.id);
        if (!u) return card;
        return {
          ...card,
          minPriceCents: u.minPriceCents,
          minPriceSetAt: new Date().toISOString(),
          needsMinimum: false,
          listPriceCents: u.listPriceRaisedTo ?? card.listPriceCents,
        };
      }),
    );
  const example = insuranceCostExample(config.status === "ready" ? config.config : null);

  return (
    <article className="gg-dash-card gg-myconsign">
      <header className="gg-myconsign__head">
        <h2>{consignmentLabel(c.consignmentNumber)}</h2>
        <span className={`gg-myconsign__status gg-myconsign__status--${c.status}`}>{STATUS_LABELS[c.status] ?? c.status}</span>
      </header>

      {pending && pendingExpired && !ended && (
        <p className="gg-alert gg-alert-warn">
          {signed ? "The updated agreement we sent" : "Your agreement invitation"} expired on {dateLabel(pending.expiresAt)}. Contact us and we'll send
          you a new one.
        </p>
      )}

      {!signed && pending && !pendingExpired && !ended && (
        <div className="gg-alert gg-alert-warn gg-myconsign__sign">
          <p>Your agreement is waiting for you to review and sign. It's open until {dateLabel(pending.expiresAt)}.</p>
          <Link to={accountSignPath(pending.id)} className="gg-btn gg-btn-sm">
            Review and sign
          </Link>
        </div>
      )}

      {signed && pending && !pendingExpired && !ended && (
        <div className="gg-alert gg-alert-warn gg-myconsign__sign">
          <p>
            <strong>We've updated the consignment agreement (version {pending.versionNumber}).</strong>{" "}
            {pending.changeSummary ? `What changed: ${pending.changeSummary} ` : ""}
            Your current agreement stays in effect until you sign the new one. It's open until {dateLabel(pending.expiresAt)}.
          </p>
          <Link to={accountSignPath(pending.id)} className="gg-btn gg-btn-sm">
            Review and sign the update
          </Link>
        </div>
      )}

      {c.status === "signed" && (
        <div className="gg-consign__risk" role="note">
          <p>
            <strong>Next: send us your cards.</strong> Use a tracked service insured for their full value, with each card in a sleeve and
            top-loader inside a rigid package. Until we receive them, they're at your risk.
          </p>
        </div>
      )}

      {signed && (
        <dl className="gg-myconsign__facts">
          <div>
            <dt>Signed</dt>
            <dd>
              {dateLabel(signed.signedAt!)} (version {signed.versionNumber})
            </dd>
          </div>
          <div>
            <dt>Sales channels</dt>
            <dd>
              {CONSIGNMENT_CHANNELS.map((ch: ConsignmentChannel) => `${CHANNEL_LABELS[ch]}: ${channels[ch] ? "Yes" : "No"}`).join(" · ")}
            </dd>
          </div>
          <div>
            <dt>Additional insurance</dt>
            <dd>{insurance ? "Approved (Option A, recommended)" : "Declined (Option B): you bear any loss above the included coverage"}</dd>
          </div>
          <div>
            <dt>Term</dt>
            <dd>
              {c.termStartedAt
                ? `${c.initialTermDays} days, ${dateLabel(c.termStartedAt)} to ${dateLabel(addDays(c.termStartedAt, c.initialTermDays))}, then month to month`
                : `${c.initialTermDays} days, starting when we post your accepted cards`}
            </dd>
          </div>
        </dl>
      )}

      {signed && terms && (
        <details className="gg-myconsign__terms">
          <summary>Your commission rates and fees</summary>
          <ul>
            {[...terms.commissionTiers]
              .sort((a, b) => (a.maxPriceCents ?? Infinity) - (b.maxPriceCents ?? Infinity))
              .map((t, i, all) => (
                <li key={i}>
                  {t.maxPriceCents == null
                    ? `Cards sold for ${i > 0 ? `${formatCents(all[i - 1].maxPriceCents! + 1)} or more` : "any price"}`
                    : `Cards sold for ${formatCents(t.maxPriceCents)} or less`}
                  : {formatBps(t.rateBps)} of the Net Sale Amount
                </li>
              ))}
            {approved.map((ch) =>
              terms.channels[ch] ? (
                <li key={ch}>
                  {CHANNEL_LABELS[ch]}: {describeChannelFees(terms.channels[ch]!)}
                </li>
              ) : null,
            )}
            <li>Buyer inspection period: {terms.inspectionDays} days after delivery, then payment.</li>
          </ul>
        </details>
      )}

      {signed && terms && !ended && (
        <ChannelSettings consignmentId={c.id} channels={channels} terms={terms} onChanged={setChannels} />
      )}

      {signed && terms && c.status !== "closed" && (
        <InsuranceSetting
          consignmentId={c.id}
          current={insurance}
          service={terms.insurance.service}
          includedCoverageCents={terms.insurance.includedCoverageCents}
          example={example}
          onSaved={setInsurance}
        />
      )}

      {signed?.hasPdf || signed ? (
        <div className="gg-myconsign__actions">
          {signed && <PdfLink agreement={signed} />}
          {signed?.pdfSha256 && <p className="gg-myconsign__hash">PDF fingerprint (SHA-256): {signed.pdfSha256}</p>}
        </div>
      ) : null}

      {replaced.length > 0 && (
        <details className="gg-myconsign__terms">
          <summary>Earlier signed agreements ({replaced.length})</summary>
          <ul className="gg-myconsign__earlier">
            {replaced.map((a) => (
              <li key={a.id}>
                <span>
                  Version {a.versionNumber}, signed {dateLabel(a.signedAt!)}, replaced {dateLabel(a.supersededAt!)}. Its terms still apply to sales made
                  before it was replaced.
                </span>
                <PdfLink agreement={a} />
              </li>
            ))}
          </ul>
        </details>
      )}

      {signed && !ended && (
        <MinimumPrices
          consignmentId={c.id}
          cards={cards}
          config={config.status === "ready" ? config.config : null}
          approved={approved}
          insured={insurance === true}
          onSaved={applyMinimums}
        />
      )}

      {cards.length > 0 && <YourCards cards={cards} />}

      {((c.sales?.length ?? 0) > 0 || (c.payouts?.length ?? 0) > 0) && <YourSales sales={c.sales ?? []} payouts={c.payouts ?? []} />}

      {signed && approved.length > 0 && (
        <div className="gg-myconsign__estimator">
          <button type="button" className="gg-btn gg-btn-ghost gg-btn-sm" aria-expanded={showEstimator} onClick={() => setShowEstimator((v) => !v)}>
            {showEstimator ? "Hide the payout estimator" : "Estimate a payout"}
          </button>
          {showEstimator &&
            (config.status === "ready" ? (
              <PayoutEstimator key={String(insurance)} config={config.config} allowedChannels={approved} insuranceElection={insurance} />
            ) : config.status === "loading" ? (
              <p role="status">Loading…</p>
            ) : (
              <p className="gg-field-error">{config.message}</p>
            ))}
        </div>
      )}
    </article>
  );
}

export function MyConsignments() {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ready"; rows: MyConsignment[] }>({
    status: "loading",
  });
  useEffect(() => {
    let cancelled = false;
    loadMyConsignments().then(
      (rows) => !cancelled && setState({ status: "ready", rows }),
      (e: unknown) => !cancelled && setState({ status: "error", message: e instanceof Error ? e.message : "Could not load your consignments." }),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === "loading") return <p role="status">Loading your consignments…</p>;
  if (state.status === "error")
    return (
      <p className="gg-alert gg-alert-error" role="alert">
        {state.message}
      </p>
    );
  if (state.rows.length === 0) {
    return (
      <div className="gg-dash-card">
        <h2>No consignments yet</h2>
        <p className="gg-card-meta">
          Consigning lets us sell your cards for you, for a commission, on the channels you choose. Interested? <Link to="/contact">Get in touch</Link>{" "}
          and we'll set one up and email you an agreement to review.
        </p>
      </div>
    );
  }
  return (
    <div className="gg-myconsign-list">
      {state.rows.map((c) => (
        <ConsignmentCard key={c.id} c={c} />
      ))}
    </div>
  );
}

export default MyConsignments;
