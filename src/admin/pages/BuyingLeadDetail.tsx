import { useEffect, useState } from "react";
import { Modal } from "../components/ui/Modal";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { Icon } from "../components/ui/Icon";
import { TextField, SelectField, TextArea } from "../components/ui/Field";
import { useToast } from "../hooks/useToast";
import { buyingLeadsRepository } from "../repositories/buyingLeads.supabase";
import { DeleteLeadSection } from "../components/leads/DeleteLeadSection";
import {
  LeadSourcePanel,
  PartnerReferralPanel,
  ReferralRewardPanel,
} from "../components/partners/LeadPartnerPanels";
import { formatCents, formatDateTime } from "../utils/format";
import {
  BUYING_LEAD_PRIORITY_LABELS,
  BUYING_LEAD_STATUS_LABELS,
  BUYING_LEAD_STATUS_TONE,
  COLLECTION_SIZE_LABELS,
  COLLECTION_TYPE_LABELS,
  CONDITION_LABELS,
  FINISH_LABELS,
  PREFERRED_CONTACT_LABELS,
  TIMELINE_LABELS,
  TRANSACTION_PREFERENCE_LABELS,
} from "../utils/labels";
import type { BuyingLeadDetail, BuyingLeadPriority, BuyingLeadStatus } from "../types";
import { creditToIssueCents, offeredCreditCents } from "../../store/lib/sellTypes";
import {
  OVERALL_CONDITIONS,
  SORTED_STATES,
  choiceLabel,
  dealCostCents,
  expectedProfitCents,
  realizedProfitCents,
} from "../../store/lib/bulkBuying";
import { CREDIT_MIN_LABEL, SINGLES_CREDIT_PERCENT, SINGLES_PAYPAL_MAX_PERCENT } from "../../store/lib/buyTerms";

// "offer_made" is deliberately absent — it's only ever reached through the
// Send Offer action below, which actually emails the seller the amount.
// Picking it here directly would leave the submission claiming an offer was
// sent when nothing was ever communicated.
const STATUS_OPTIONS: BuyingLeadStatus[] = [
  "new",
  "reviewing",
  "needs_more_photos",
  "needs_in_person_review",
  "contacted",
  "accepted",
  "declined",
  "completed",
  "closed",
];

function dollarsFromCents(cents: number | null): string {
  return cents == null ? "" : (cents / 100).toFixed(2);
}
function centsFromDollars(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const n = Number.parseFloat(trimmed);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

export function BuyingLeadDetailDrawer({
  lead,
  open,
  onClose,
  onChanged,
  onDeleted,
}: {
  lead: BuyingLeadDetail | null;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  /** The lead was deleted: close the drawer and refresh the list. */
  onDeleted: () => void;
}) {
  const toast = useToast();
  const [savingField, setSavingField] = useState<string | null>(null);
  const [internalNotes, setInternalNotes] = useState(lead?.internalNotes ?? "");
  const [offerInput, setOfferInput] = useState(dollarsFromCents(lead?.offerValueCents ?? null));
  const [creditInput, setCreditInput] = useState(dollarsFromCents(lead?.creditOfferCents ?? null));
  const [purchaseInput, setPurchaseInput] = useState(dollarsFromCents(lead?.purchaseAmountCents ?? null));
  const [costInput, setCostInput] = useState(dollarsFromCents(lead?.acquisitionCostCents ?? null));
  const [resaleInput, setResaleInput] = useState(dollarsFromCents(lead?.expectedResaleCents ?? null));
  const [revenueInput, setRevenueInput] = useState(dollarsFromCents(lead?.realizedRevenueCents ?? null));

  // This drawer stays mounted across leads (no `key` in BuyingLeadsPage), so
  // without this the previous lead's unsaved text would still be sitting in
  // these fields when a different lead opens -- and clicking Save would
  // write it onto the wrong record. Resync only when the SELECTED LEAD
  // changes, not on every re-render of the same lead (e.g. after a
  // successful save re-fetches `lead`), so an in-progress edit to one field
  // isn't wiped out by saving a different field.
  useEffect(() => {
    setInternalNotes(lead?.internalNotes ?? "");
    setOfferInput(dollarsFromCents(lead?.offerValueCents ?? null));
    setCreditInput(dollarsFromCents(lead?.creditOfferCents ?? null));
    setPurchaseInput(dollarsFromCents(lead?.purchaseAmountCents ?? null));
    setCostInput(dollarsFromCents(lead?.acquisitionCostCents ?? null));
    setResaleInput(dollarsFromCents(lead?.expectedResaleCents ?? null));
    setRevenueInput(dollarsFromCents(lead?.realizedRevenueCents ?? null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead?.id]);

  if (!lead) return null;

  const location = [lead.city, lead.state, lead.zip].filter(Boolean).join(", ");
  const emailSubject = encodeURIComponent(`Your Geega Games submission ${lead.referenceNumber}`);

  async function run(field: string, fn: () => Promise<void>, successMessage: string) {
    setSavingField(field);
    try {
      await fn();
      toast.success(successMessage);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setSavingField(null);
    }
  }

  const handleSendOffer = () => {
    const cents = centsFromDollars(offerInput);
    if (cents == null || cents <= 0) {
      toast.error("Enter a valid PayPal offer amount first.");
      return;
    }
    const creditCents = centsFromDollars(creditInput);
    if (creditCents == null || creditCents <= 0) {
      toast.error("Enter the store-credit offer amount too.");
      return;
    }
    const sellerName = `${lead.firstName} ${lead.lastName}`.trim() || "the seller";
    if (
      !window.confirm(
        `Send ${sellerName} an offer of ${formatCents(cents)} by PayPal or ${formatCents(creditCents)} in store credit? This emails them immediately.`,
      )
    ) {
      return;
    }
    void run(
      "sendOffer",
      () => buyingLeadsRepository.sendOffer(lead.id, cents, creditCents),
      "Offer sent to the seller.",
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Lead ${lead.referenceNumber}`}
      variant="drawer"
      size="lg"
      headerExtra={
        <Button
          variant="ghost"
          size="sm"
          icon="sparkle"
          aria-pressed={lead.favorited}
          onClick={() =>
            run(
              "favorited",
              () => buyingLeadsRepository.setFavorited(lead.id, !lead.favorited),
              lead.favorited ? "Removed star." : "Starred.",
            )
          }
        >
          {lead.favorited ? "Starred" : "Star"}
        </Button>
      }
    >
      <div className="gg-leaddetail">
        <section className="gg-leaddetail__section">
          <h3>Seller</h3>
          <p>
            <strong>
              {lead.firstName} {lead.lastName}
            </strong>{" "}
            <Badge tone={BUYING_LEAD_STATUS_TONE[lead.status]}>{BUYING_LEAD_STATUS_LABELS[lead.status]}</Badge>
          </p>
          <p className="gg-card-meta">Submitted {formatDateTime(lead.createdAt)}</p>
          <div className="gg-leaddetail__contactlinks">
            <a className="gg-btn gg-btn-ghost gg-btn-sm" href={`mailto:${lead.email}?subject=${emailSubject}`}>
              <Icon name="mail" size={14} /> {lead.email}
            </a>
            {lead.phone && (
              <>
                <a className="gg-btn gg-btn-ghost gg-btn-sm" href={`tel:${lead.phone}`}>
                  Call {lead.phone}
                </a>
                <a className="gg-btn gg-btn-ghost gg-btn-sm" href={`sms:${lead.phone}`}>
                  Text {lead.phone}
                </a>
              </>
            )}
          </div>
          <p className="gg-card-meta">
            Prefers {PREFERRED_CONTACT_LABELS[lead.preferredContactMethod] ?? lead.preferredContactMethod}
            {location ? ` · ${location}` : ""}
          </p>
          <p className="gg-card-meta">
            Wants to {TRANSACTION_PREFERENCE_LABELS[lead.transactionPreference] ?? lead.transactionPreference}
          </p>
        </section>

        <section className="gg-leaddetail__section">
          <h3>Collection</h3>
          <p>
            {lead.collectionSize ? (COLLECTION_SIZE_LABELS[lead.collectionSize] ?? lead.collectionSize) : "Size not specified"}
            {lead.timeline ? ` · ${TIMELINE_LABELS[lead.timeline] ?? lead.timeline}` : ""}
          </p>
          {lead.collectionTypes.length > 0 && (
            <p className="gg-card-meta">
              {lead.collectionTypes.map((t) => COLLECTION_TYPE_LABELS[t] ?? t).join(", ")}
            </p>
          )}
          {lead.estimatedCardCount != null && (
            <p className="gg-card-meta">Says about {lead.estimatedCardCount.toLocaleString("en-US")} cards</p>
          )}
          {(lead.sortedState || lead.overallCondition) && (
            <p className="gg-card-meta">
              {[
                lead.sortedState && `Sorted: ${choiceLabel(SORTED_STATES, lead.sortedState) ?? lead.sortedState}`,
                lead.overallCondition &&
                  `Condition: ${choiceLabel(OVERALL_CONDITIONS, lead.overallCondition) ?? lead.overallCondition}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {lead.askingPriceCents != null && (
            <p>
              <strong>Asking price:</strong> {formatCents(lead.askingPriceCents)}
            </p>
          )}
          {lead.collectionEras.length > 0 && (
            <p className="gg-card-meta">Eras: {lead.collectionEras.join(", ")}</p>
          )}
          {lead.valuableCardsNotes && (
            <p>
              <strong>Notable cards:</strong> {lead.valuableCardsNotes}
            </p>
          )}
          {lead.notes && (
            <p>
              <strong>Seller notes:</strong> {lead.notes}
            </p>
          )}
          {lead.estimatedValueCents != null && (
            <div className="gg-inline-note gg-inline-note--info">
              <Icon name="dollar" size={16} />
              <div>
                Identified card market reference: <strong>{formatCents(lead.estimatedValueCents)}</strong>
                <br />
                <span className="gg-card-meta">
                  Internal Scryfall-based estimate only — not an offer. Condition, liquidity, and physical
                  inspection all matter.
                </span>
              </div>
            </div>
          )}
        </section>

        {lead.cards.length > 0 && (
          <section className="gg-leaddetail__section">
            <h3>Submitted cards ({lead.totalCards} total)</h3>
            <ul className="gg-leaddetail__cards">
              {lead.cards.map((c) => {
                const cardPhotos = c.clientCardId
                  ? lead.photos.filter((p) => p.clientCardId === c.clientCardId)
                  : [];
                return (
                  <li key={c.id} className={c.matchStatus !== "matched" ? "gg-leaddetail__card--review" : undefined}>
                    {c.imageUrl ? (
                      <a href={c.imageUrl} target="_blank" rel="noopener noreferrer">
                        <img src={c.imageUrl} alt="" loading="lazy" />
                      </a>
                    ) : (
                      <div className="gg-leaddetail__cardimg--none" aria-hidden="true" />
                    )}
                    <div>
                      <div className="gg-card-name">{c.cardName}</div>
                      <div className="gg-card-meta">
                        {c.setName}
                        {c.collectorNumber ? ` · #${c.collectorNumber}` : ""}
                        {" · "}
                        {c.condition ? CONDITION_LABELS[c.condition] : "Unsure"} · {FINISH_LABELS[c.finish]} × {c.quantity}
                        {c.scryfallPriceCents != null ? ` · ~${formatCents(c.scryfallPriceCents)} each` : ""}
                      </div>
                      {c.matchStatus !== "matched" && (
                        <Badge tone="warning">
                          {c.matchStatus === "ambiguous" ? "Needs printing confirmation" : "Unmatched — as typed"}
                        </Badge>
                      )}
                      {c.sellerNotes && <div className="gg-card-meta">&ldquo;{c.sellerNotes}&rdquo;</div>}
                      {cardPhotos.length > 0 && (
                        <ul className="gg-leaddetail__cardphotos">
                          {cardPhotos.map((p) => (
                            <li key={p.id}>
                              {p.signedUrl ? (
                                <a href={p.signedUrl} target="_blank" rel="noopener noreferrer">
                                  <img
                                    src={p.signedUrl}
                                    alt={p.side ? `${p.side} of card` : p.originalFilename}
                                    loading="lazy"
                                  />
                                </a>
                              ) : (
                                <div className="gg-leaddetail__cardimg--none" aria-hidden="true" />
                              )}
                              {p.side && (
                                <span className="gg-leaddetail__cardphoto-label">
                                  {p.side === "front" ? "Front" : "Back"}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {(() => {
          const generalPhotos = lead.photos.filter((p) => !p.clientCardId);
          return (
            generalPhotos.length > 0 && (
              <section className="gg-leaddetail__section">
                <h3>Photos ({generalPhotos.length})</h3>
                <ul className="gg-leaddetail__photos">
                  {generalPhotos.map((p) => (
                    <li key={p.id}>
                      {p.signedUrl ? (
                        <a href={p.signedUrl} target="_blank" rel="noopener noreferrer">
                          <img src={p.signedUrl} alt={p.originalFilename} loading="lazy" />
                        </a>
                      ) : (
                        <div className="gg-leaddetail__cardimg--none" aria-hidden="true" />
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )
          );
        })()}

        <LeadSourcePanel source={lead.source} />

        {lead.partnerConsentAt ? (
          <PartnerReferralPanel
            key={lead.id}
            kind="sell_submission"
            leadId={lead.id}
            leadReference={lead.referenceNumber}
            leadCategories={["magic"]}
            onChanged={onChanged}
          />
        ) : null}

        <ReferralRewardPanel
          key={`reward-${lead.id}-${lead.status}`}
          kind="sell_submission"
          leadId={lead.id}
          refCode={lead.source.refCode ?? null}
          soldToUs={lead.status === "completed"}
        />

        <section className="gg-leaddetail__section gg-leaddetail__internal">
          <h3>Internal tools</h3>
          <div className="gg-form-grid">
            <SelectField
              label="Status"
              value={lead.status}
              onChange={(e) =>
                run(
                  "status",
                  () => buyingLeadsRepository.setStatus(lead.id, e.target.value as BuyingLeadStatus),
                  "Status updated.",
                )
              }
              disabled={savingField === "status"}
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {BUYING_LEAD_STATUS_LABELS[s]}
                </option>
              ))}
              {lead.status === "offer_made" && (
                // Reachable only via Send Offer below, never by picking it
                // here — kept as a disabled option so a lead already in this
                // state still displays correctly instead of showing blank.
                <option value="offer_made" disabled>
                  {BUYING_LEAD_STATUS_LABELS.offer_made} (sent via Send Offer)
                </option>
              )}
            </SelectField>
            <SelectField
              label="Priority"
              value={lead.priority}
              onChange={(e) =>
                run(
                  "priority",
                  () => buyingLeadsRepository.setPriority(lead.id, e.target.value as BuyingLeadPriority),
                  "Priority updated.",
                )
              }
              disabled={savingField === "priority"}
            >
              <option value="normal">{BUYING_LEAD_PRIORITY_LABELS.normal}</option>
              <option value="high_interest">{BUYING_LEAD_PRIORITY_LABELS.high_interest}</option>
            </SelectField>
          </div>

          <div className="gg-form-grid">
            <TextField
              label="PayPal offer (USD)"
              type="number"
              min={0}
              step="0.01"
              value={offerInput}
              onChange={(e) => setOfferInput(e.target.value)}
            />
            <TextField
              label="Store credit offer (USD)"
              type="number"
              min={0}
              step="0.01"
              value={creditInput}
              onChange={(e) => setCreditInput(e.target.value)}
            />
            <TextField
              label="Final purchase amount (USD, internal)"
              type="number"
              min={0}
              step="0.01"
              value={purchaseInput}
              onChange={(e) => setPurchaseInput(e.target.value)}
            />
          </div>
          <div className="gg-drawer-actions__buttons">
            <Button
              variant="secondary"
              size="sm"
              loading={savingField === "offer"}
              onClick={() =>
                run(
                  "offer",
                  () => buyingLeadsRepository.setOfferValueCents(lead.id, centsFromDollars(offerInput)),
                  "Offer amount saved.",
                )
              }
            >
              Save offer
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={savingField === "sendOffer"}
              onClick={handleSendOffer}
            >
              Send offer to seller
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={savingField === "purchase"}
              onClick={() =>
                run(
                  "purchase",
                  () => buyingLeadsRepository.setPurchaseAmountCents(lead.id, centsFromDollars(purchaseInput)),
                  "Purchase amount saved.",
                )
              }
            >
              Save purchase amount
            </Button>
          </div>
          {lead.offerSentAt ? (
            <p className="gg-card-meta">
              Offer of {formatCents(lead.offerValueCents ?? 0)} by PayPal or{" "}
              {formatCents(
                offeredCreditCents(lead.offerValueCents ?? 0, lead.creditOfferCents, lead.storeCreditBonusPercent),
              )}{" "}
              in store credit emailed to the seller on {formatDateTime(lead.offerSentAt)}.
            </p>
          ) : (
            <p className="gg-card-meta">
              The site&rsquo;s published rates: up to {SINGLES_PAYPAL_MAX_PERCENT}% of TCG low by
              PayPal on shipped singles, and {SINGLES_CREDIT_PERCENT}% of TCG low in store credit on
              singles worth {CREDIT_MIN_LABEL}+. &ldquo;Save offer&rdquo; only jots down a private
              PayPal number — nothing reaches the seller until you click &ldquo;Send offer to
              seller,&rdquo; which needs both amounts.
            </p>
          )}
          {lead.offerResponse && (
            <div
              className={`gg-inline-note gg-inline-note--${
                lead.offerResponse === "declined" ? "warning" : "info"
              }`}
            >
              <Icon
                name={
                  lead.offerResponse === "accepted"
                    ? "checkCircle"
                    : lead.offerResponse === "declined"
                      ? "close"
                      : "dollar"
                }
                size={16}
              />
              <div>
                {lead.offerResponse === "accepted" &&
                  (lead.payoutMethod === "store_credit"
                    ? `Seller accepted — paid as store credit (${formatCents(
                        offeredCreditCents(lead.offerValueCents ?? 0, lead.creditOfferCents, lead.storeCreditBonusPercent),
                      )}).`
                    : "Seller accepted — paid via PayPal.")}
                {lead.offerResponse === "declined" && "Seller declined this offer."}
                {lead.offerResponse === "countered" &&
                  `Seller countered with ${formatCents(lead.counterOfferCents ?? 0)}.`}
                {lead.offerRespondedAt && (
                  <>
                    <br />
                    <span className="gg-card-meta">{formatDateTime(lead.offerRespondedAt)}</span>
                  </>
                )}
              </div>
            </div>
          )}
          {lead.payoutMethod === "store_credit" && (
            <div className="gg-inline-note gg-inline-note--info">
              <Icon name="dollar" size={16} />
              <div>
                {lead.storeCreditIssuedAt ? (
                  <>
                    {formatCents(lead.storeCreditCents ?? 0)} store credit issued to the seller&rsquo;s
                    account.
                    <br />
                    <span className="gg-card-meta">{formatDateTime(lead.storeCreditIssuedAt)}</span>
                  </>
                ) : (
                  <>
                    Marking this lead <strong>Completed</strong> adds{" "}
                    {formatCents(creditToIssueCents(lead))} store credit to the seller&rsquo;s account
                    automatically.{" "}
                    {lead.creditOfferCents != null
                      ? "That's the store credit offered, scaled to the final purchase amount if you set one that differs from the PayPal offer."
                      : `This offer was sent before credit amounts existed: the purchase amount (or the offer, if none is set) +${lead.storeCreditBonusPercent ?? 20}%.`}{" "}
                    No PayPal payment is needed.
                  </>
                )}
              </div>
            </div>
          )}
          <p className="gg-card-meta">The final purchase amount stays internal only.</p>

          <h4>Deal numbers</h4>
          <div className="gg-form-grid">
            <TextField
              label="Gas, postage and fees (USD)"
              type="number"
              min={0}
              step="0.01"
              value={costInput}
              onChange={(e) => setCostInput(e.target.value)}
            />
            <TextField
              label="Expected resale, after fees (USD)"
              type="number"
              min={0}
              step="0.01"
              value={resaleInput}
              onChange={(e) => setResaleInput(e.target.value)}
            />
            <TextField
              label="Brought in so far (USD)"
              type="number"
              min={0}
              step="0.01"
              value={revenueInput}
              onChange={(e) => setRevenueInput(e.target.value)}
            />
          </div>
          <p className="gg-card-meta">
            {(() => {
              // From what's typed, so the profit moves as staff try numbers out.
              const deal = {
                offerValueCents: centsFromDollars(offerInput),
                purchaseAmountCents: centsFromDollars(purchaseInput),
                acquisitionCostCents: centsFromDollars(costInput),
                expectedResaleCents: centsFromDollars(resaleInput),
                realizedRevenueCents: centsFromDollars(revenueInput),
              };
              const cost = dealCostCents(deal);
              const expected = expectedProfitCents(deal);
              const realized = realizedProfitCents(deal);
              return [
                cost == null ? "Add an offer or purchase amount to see the profit." : `Total cost ${formatCents(cost)}`,
                expected == null ? null : `Expected profit ${formatCents(expected)}`,
                realized == null ? null : `Profit so far ${formatCents(realized)}`,
              ]
                .filter(Boolean)
                .join(" · ");
            })()}
          </p>
          <Button
            variant="secondary"
            size="sm"
            loading={savingField === "deal"}
            onClick={() =>
              run(
                "deal",
                () =>
                  buyingLeadsRepository.setDealNumbers(lead.id, {
                    acquisitionCostCents: centsFromDollars(costInput),
                    expectedResaleCents: centsFromDollars(resaleInput),
                    realizedRevenueCents: centsFromDollars(revenueInput),
                  }),
                "Deal numbers saved.",
              )
            }
          >
            Save deal numbers
          </Button>

          <TextArea
            label="Internal notes (staff only)"
            rows={4}
            value={internalNotes}
            onChange={(e) => setInternalNotes(e.target.value)}
          />
          <Button
            variant="secondary"
            size="sm"
            loading={savingField === "notes"}
            onClick={() =>
              run("notes", () => buyingLeadsRepository.setInternalNotes(lead.id, internalNotes), "Notes saved.")
            }
          >
            Save internal notes
          </Button>
        </section>

        <DeleteLeadSection
          referenceNumber={lead.referenceNumber}
          blockedReason={
            lead.storeCreditIssuedAt
              ? "Store credit was issued for this lead, so it's kept as the record of that credit. Set it to Closed when you're done with it."
              : null
          }
          warning={
            lead.status === "completed"
              ? "It's marked Completed, so it's your record of buying these cards."
              : null
          }
          onDelete={async () => {
            try {
              await buyingLeadsRepository.remove(lead.id);
              toast.success(`Lead ${lead.referenceNumber} deleted.`);
              onDeleted();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Could not delete the lead.");
            }
          }}
        />
      </div>
    </Modal>
  );
}
