import type { ReactNode } from "react";
import { formatCents } from "../../lib/money";
import { DECLINE_INSURANCE_ACK } from "../../lib/consignmentAgreement";
import type { InsuranceCostExample } from "../../lib/consignmentInsurance";

// Shipping risk and the Option A / Option B insurance choice, shared by the
// signing page and Account > Consignments.
//
// Every shipment of a consignor's cards travels at their risk (agreement
// Section 5.1), so the copy recommends insurance plainly: Option A comes
// first and is marked Recommended, with what insurance costs at today's USPS
// rates; choosing Option B opens a warning that needs its own "I accept this
// risk" confirmation (DECLINE_INSURANCE_ACK), which the database requires
// too. Nothing is pre-selected at signing: the choice must be the
// consignor's own.

/** The plain statement that every shipment is at the consignor's risk. */
export function ShippingRiskNotice({ children }: { children?: ReactNode }) {
  return (
    <div className="gg-consign__risk" role="note">
      <p>
        <strong>Shipping risk is yours.</strong> Your cards travel at your risk every time they're shipped: to us, to buyers, and back to
        you. If a package is lost or damaged, insurance is the only thing that pays for it. Anything insurance doesn't cover is your loss, not
        Geega Games'.
      </p>
      <p>
        <strong>We strongly recommend insuring every shipment.</strong>
      </p>
      {children}
    </div>
  );
}

export interface InsuranceOptionsProps {
  /** Radio group name (unique on the page). */
  name: string;
  value: boolean | null;
  onChange: (additionalInsurance: boolean) => void;
  /** The separate "I accept this risk" confirmation, shown once Option B is chosen. */
  declineAccepted: boolean;
  onDeclineAccepted: (accepted: boolean) => void;
  /** "USPS Ground Advantage" */
  service: string;
  includedCoverageCents: number;
  example: InsuranceCostExample | null;
  legend?: string;
  disabled?: boolean;
}

export function InsuranceOptions({
  name,
  value,
  onChange,
  declineAccepted,
  onDeclineAccepted,
  service,
  includedCoverageCents,
  example,
  legend = "Additional shipping insurance",
  disabled = false,
}: InsuranceOptionsProps) {
  const covered = formatCents(includedCoverageCents);
  return (
    <>
      <fieldset className="gg-consign__channel gg-consign__ins" disabled={disabled}>
        <legend className="gg-pe-sr">{legend}</legend>
        <label className={`gg-consign__option gg-consign__option--rec${value === true ? " is-on" : ""}`}>
          <input type="radio" name={name} checked={value === true} onChange={() => onChange(true)} />
          <span>
            <span className="gg-consign__rec">Recommended</span>
            <strong>Option A: Approve additional insurance.</strong> When a package with your cards is worth more than the {covered} that{" "}
            {service} includes, we insure it for its full value. Packages worth {covered} or less cost nothing extra.{" "}
            {example ? (
              <>
                Above that, the premium comes out of that sale: a package with one {formatCents(example.cardCents)} card costs about{" "}
                {formatCents(example.premiumCents)} to insure, lowering your payout by about {formatCents(example.payoutDropCents)}.
              </>
            ) : (
              <>Above that, the actual premium is a shipping expense that lowers your payout for that sale.</>
            )}
          </span>
        </label>
        <label className={`gg-consign__option gg-consign__option--risk${value === false ? " is-on" : ""}`}>
          <input type="radio" name={name} checked={value === false} onChange={() => onChange(false)} />
          <span>
            <strong>Option B: Decline additional insurance and accept the risk.</strong> Only the included {covered} applies. If a package worth
            more is lost or damaged, you lose everything above that, which can mean no payout at all for a card that sold. Geega Games won't make
            up the difference.
          </span>
        </label>
      </fieldset>
      {value === false && (
        <div className="gg-consign__decline" role="group" aria-label="Confirm declining insurance">
          <p>
            <strong>Are you sure?</strong> Insurance protects the full value of your cards for a small part of their price. Without it, one
            lost package can cost you everything above {covered}.
          </p>
          <label className="gg-tc-ack">
            <input type="checkbox" checked={declineAccepted} disabled={disabled} onChange={(e) => onDeclineAccepted(e.target.checked)} />
            <span>{DECLINE_INSURANCE_ACK.label}</span>
          </label>
          <button type="button" className="gg-btn gg-btn-sm" disabled={disabled} onClick={() => onChange(true)}>
            Approve insurance instead
          </button>
        </div>
      )}
    </>
  );
}
