import * as React from "react";
import { Button, Heading, Section, Text } from "@react-email/components";
import { BaseLayout, brand } from "./BaseLayout.js";

// Consignment emails: the invitation to review and sign, the signed copy
// (with the PDF attached), the record of switching the shipping insurance
// election in the account, and the request (or reminder) to set minimum
// prices once cards are graded.

const h = (type: unknown, props?: Record<string, unknown> | null, ...children: React.ReactNode[]): React.ReactElement =>
  React.createElement(type as React.ElementType, props as Record<string, unknown>, ...children);

interface Common {
  siteUrl: string;
  logoUrl: string;
  supportEmail: string;
  consignorName: string;
  consignmentLabel: string;
}

export type ConsignmentInviteData = Common & {
  signUrl: string;
  expiresOn: string;
};

export type ConsignmentSignedData = Common & {
  signedAt: string;
  accountUrl: string;
  pdfSha256: string;
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] || "there";

export function ConsignmentInvite(d: ConsignmentInviteData) {
  return h(
    BaseLayout,
    { previewText: `Your consignment agreement ${d.consignmentLabel} is ready to review`, siteUrl: d.siteUrl, logoUrl: d.logoUrl, supportEmail: d.supportEmail },
    h(Heading, { key: "h1", style: h1 }, "Your consignment agreement is ready"),
    h(Text, { key: "g", style: p }, `Hi ${firstName(d.consignorName)},`),
    h(
      Text,
      { key: "b1", style: p },
      `Thanks for consigning your cards with Geega Games. Your agreement (${d.consignmentLabel}) is ready for you to review and sign online.`,
    ),
    h(
      Text,
      { key: "b2", style: p },
      "You'll choose where we may sell your cards (our website, TCGplayer, eBay), choose whether we insure packages with your cards (we strongly recommend it: shipping risk is yours), and see estimated payouts before you sign. Nothing is listed until you've signed and we've received and checked your cards.",
    ),
    h(Section, { key: "cta", style: { margin: "8px 0 16px" } }, h(Button, { href: d.signUrl, style: button }, "Review and sign")),
    h(
      Text,
      { key: "b3", style: small },
      `Sign in with this email address (or create an account with it) to open the agreement. The link works until ${d.expiresOn}. If you didn't expect this, you can ignore it.`,
    ),
  );
}

export function consignmentInviteText(d: ConsignmentInviteData): string {
  return [
    "Your consignment agreement is ready",
    "",
    `Hi ${firstName(d.consignorName)},`,
    `Thanks for consigning your cards with Geega Games. Your agreement (${d.consignmentLabel}) is ready for you to review and sign online.`,
    "",
    "You'll choose where we may sell your cards (our website, TCGplayer, eBay), choose whether we insure packages with your cards (we strongly recommend it: shipping risk is yours), and see estimated payouts before you sign. Nothing is listed until you've signed and we've received and checked your cards.",
    "",
    `Review and sign: ${d.signUrl}`,
    "",
    `Sign in with this email address (or create an account with it) to open the agreement. The link works until ${d.expiresOn}.`,
    "",
    `Questions? ${d.supportEmail}`,
  ].join("\n");
}

export function ConsignmentSigned(d: ConsignmentSignedData) {
  return h(
    BaseLayout,
    { previewText: `Your signed consignment agreement ${d.consignmentLabel}`, siteUrl: d.siteUrl, logoUrl: d.logoUrl, supportEmail: d.supportEmail },
    h(Heading, { key: "h1", style: h1 }, "Your signed consignment agreement"),
    h(Text, { key: "g", style: p }, `Hi ${firstName(d.consignorName)},`),
    h(
      Text,
      { key: "b1", style: p },
      `Thanks for signing. Your signed agreement ${d.consignmentLabel} (signed ${d.signedAt}) is attached as a PDF for your records. You can also download it any time from your account.`,
    ),
    h(
      Text,
      { key: "b2", style: p },
      "Next, send us your cards. Insure the package for the full value of the cards: until we receive it, they're at your risk (Section 2.4 of your agreement). We'll confirm when they arrive, inspect them, and post the cards we accept to your account before anything is listed.",
    ),
    h(Section, { key: "cta", style: { margin: "8px 0 16px" } }, h(Button, { href: d.accountUrl, style: button }, "View my consignment")),
    h(Text, { key: "fp", style: small }, `The PDF's SHA-256 fingerprint is ${d.pdfSha256}. It matches the copy kept in your account.`),
  );
}

export function consignmentSignedText(d: ConsignmentSignedData): string {
  return [
    "Your signed consignment agreement",
    "",
    `Hi ${firstName(d.consignorName)},`,
    `Thanks for signing. Your signed agreement ${d.consignmentLabel} (signed ${d.signedAt}) is attached as a PDF for your records. You can also download it any time from your account: ${d.accountUrl}`,
    "",
    "Next, send us your cards. Insure the package for the full value of the cards: until we receive it, they're at your risk (Section 2.4 of your agreement). We'll confirm when they arrive, inspect them, and post the cards we accept to your account before anything is listed.",
    "",
    `PDF SHA-256: ${d.pdfSha256}`,
    "",
    `Questions? ${d.supportEmail}`,
  ].join("\n");
}

export type ConsignmentInsuranceChangedData = Common & {
  additionalInsurance: boolean;
  /** "December 30, 2026 at 4:15 PM" (Central). */
  changedAt: string;
  service: string;
  /** "$100.00" */
  includedCoverage: string;
  /** The exact wording confirmed when declining. */
  riskAcknowledgment: string;
  accountUrl: string;
};

function insuranceChangedLines(d: ConsignmentInsuranceChangedData): { heading: string; body: string[] } {
  if (d.additionalInsurance) {
    return {
      heading: "Shipping insurance is on",
      body: [
        `Additional shipping insurance is now on for ${d.consignmentLabel}, as of ${d.changedAt} (Central).`,
        `From now on, when a package with your cards is worth more than the ${d.includedCoverage} of coverage included with ${d.service}, we'll insure it for its full value. The premium is a shipping expense taken from that sale, as described in Section 5.3 of your agreement.`,
      ],
    };
  }
  return {
    heading: "You declined shipping insurance",
    body: [
      `You declined additional shipping insurance for ${d.consignmentLabel}, as of ${d.changedAt} (Central).`,
      `From now on, packages with your cards carry only the ${d.includedCoverage} of coverage included with ${d.service}. If a package worth more is lost or damaged, you bear the entire loss above that, and you may receive nothing for that card (Section 5.3, Option B).`,
      `You confirmed: “${d.riskAcknowledgment}”`,
      "We strongly recommend insurance. You can turn it back on at any time in your account.",
    ],
  };
}

export function ConsignmentInsuranceChanged(d: ConsignmentInsuranceChangedData) {
  const { heading, body } = insuranceChangedLines(d);
  return h(
    BaseLayout,
    { previewText: `${heading} for ${d.consignmentLabel}`, siteUrl: d.siteUrl, logoUrl: d.logoUrl, supportEmail: d.supportEmail },
    h(Heading, { key: "h1", style: h1 }, heading),
    h(Text, { key: "g", style: p }, `Hi ${firstName(d.consignorName)},`),
    ...body.map((line, i) => h(Text, { key: `b${i}`, style: p }, line)),
    h(Section, { key: "cta", style: { margin: "8px 0 16px" } }, h(Button, { href: d.accountUrl, style: button }, "Review my consignment")),
    h(Text, { key: "fp", style: small }, "Didn't make this change? Reply to this email right away."),
  );
}

export function consignmentInsuranceChangedText(d: ConsignmentInsuranceChangedData): string {
  const { heading, body } = insuranceChangedLines(d);
  return [
    heading,
    "",
    `Hi ${firstName(d.consignorName)},`,
    ...body,
    "",
    `Review your consignment: ${d.accountUrl}`,
    "",
    "Didn't make this change? Reply to this email right away.",
    "",
    `Questions? ${d.supportEmail}`,
  ].join("\n");
}

export interface MinimumRequestCard {
  cardName: string;
  /** "Commander Legends #472 · Non-foil" */
  printing: string;
  quantity: number;
  /** "Near Mint" */
  condition: string;
  /** "$2.25", or null when there's no estimate. */
  estimatedValue: string | null;
}

export type ConsignmentMinimumsRequestData = Common & {
  cards: MinimumRequestCard[];
  accountUrl: string;
  reminder: boolean;
};

function minimumsLines(d: ConsignmentMinimumsRequestData) {
  const n = d.cards.length;
  return {
    heading: d.reminder ? "Reminder: set your minimum prices" : "Your cards are graded: set your minimum prices",
    intro: d.reminder
      ? `${n === 1 ? "One of your cards is" : `${n} of your cards are`} still waiting for a minimum price (${d.consignmentLabel}). We can't list ${n === 1 ? "it" : "them"} until you set ${n === 1 ? "it" : "them"}.`
      : `We've inspected the cards you sent for ${d.consignmentLabel}. Here's how we graded ${n === 1 ? "the card we accepted" : `the ${n} cards we accepted`} and what we estimate ${n === 1 ? "it's" : "each is"} worth.`,
    ask: "Next, set your minimum price for each card in your account: the lowest price you'll accept from a buyer, per card. We'll list each card once its minimum is set.",
    fees: "Fees aren't included in your minimum. Marketplace fees, payment processing, postage, any insurance and our commission come out of the sale, so you'll receive less than your minimum. Your account shows about how much you'd receive at the price you enter.",
    card: (c: MinimumRequestCard) =>
      `${c.cardName} (${c.printing}) · ${c.quantity} ${c.quantity === 1 ? "card" : "cards"} · ${c.condition} · estimated ${c.estimatedValue ?? "value not available"}${c.estimatedValue ? " each" : ""}`,
  };
}

export function ConsignmentMinimumsRequest(d: ConsignmentMinimumsRequestData) {
  const t = minimumsLines(d);
  return h(
    BaseLayout,
    { previewText: `${t.heading} (${d.consignmentLabel})`, siteUrl: d.siteUrl, logoUrl: d.logoUrl, supportEmail: d.supportEmail },
    h(Heading, { key: "h1", style: h1 }, t.heading),
    h(Text, { key: "g", style: p }, `Hi ${firstName(d.consignorName)},`),
    h(Text, { key: "i", style: p }, t.intro),
    h(
      Section,
      { key: "cards", style: { margin: "0 0 16px" } },
      ...d.cards.map((c, i) =>
        h(
          Text,
          { key: `c${i}`, style: cardLine },
          h("strong", { key: "n" }, c.cardName),
          ` · ${c.printing}`,
          h("br", { key: "b" }),
          `${c.quantity} ${c.quantity === 1 ? "card" : "cards"} · ${c.condition} · estimated ${c.estimatedValue ? `${c.estimatedValue} each` : "value not available"}`,
        ),
      ),
    ),
    h(Text, { key: "a", style: p }, t.ask),
    h(Text, { key: "f", style: p }, t.fees),
    h(Section, { key: "cta", style: { margin: "8px 0 16px" } }, h(Button, { href: d.accountUrl, style: button }, "Set my minimum prices")),
  );
}

export function consignmentMinimumsRequestText(d: ConsignmentMinimumsRequestData): string {
  const t = minimumsLines(d);
  return [
    t.heading,
    "",
    `Hi ${firstName(d.consignorName)},`,
    t.intro,
    "",
    ...d.cards.map((c) => `- ${t.card(c)}`),
    "",
    t.ask,
    t.fees,
    "",
    `Set your minimum prices: ${d.accountUrl}`,
    "",
    `Questions? ${d.supportEmail}`,
  ].join("\n");
}

const cardLine: React.CSSProperties = {
  color: brand.ink,
  fontSize: "14px",
  lineHeight: "21px",
  margin: "0 0 8px",
  padding: "8px 12px",
  borderLeft: `3px solid ${brand.purple}`,
  backgroundColor: "#faf7fd",
};

const h1: React.CSSProperties = { color: brand.purpleDeep, fontSize: "22px", fontWeight: 600, margin: "0 0 8px" };
const p: React.CSSProperties = { color: brand.ink, fontSize: "15px", lineHeight: "24px", margin: "0 0 16px" };
const small: React.CSSProperties = { color: brand.muted, fontSize: "13px", lineHeight: "20px", margin: "0 0 12px", wordBreak: "break-all" };
const button: React.CSSProperties = {
  backgroundColor: brand.purple,
  color: "#ffffff",
  borderRadius: "8px",
  padding: "12px 20px",
  fontSize: "15px",
  fontWeight: 600,
  textDecoration: "none",
  display: "inline-block",
};
