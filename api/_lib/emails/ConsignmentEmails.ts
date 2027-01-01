import * as React from "react";
import { Button, Heading, Section, Text } from "@react-email/components";
import { BaseLayout, brand } from "./BaseLayout.js";

// Consignment emails: the invitation to review and sign (or to sign an
// updated agreement), the signed copy (with the PDF attached), the record of
// switching the shipping insurance election or a sales channel in the
// account, and the request (or reminder) to set minimum prices once cards
// are graded.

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
  /** Set when the consignor already signed: this is an updated agreement (Section 8.5). */
  revision?: { changeSummary: string | null; signedVersion: number | null; newVersion: number | null };
};

export type ConsignmentSignedData = Common & {
  signedAt: string;
  accountUrl: string;
  pdfSha256: string;
  /** Set when this signature replaced an earlier agreement. */
  revision?: boolean;
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] || "there";

function revisionLines(r: NonNullable<ConsignmentInviteData["revision"]>, label: string): string[] {
  return [
    `We've updated the consignment agreement${r.newVersion ? ` (now version ${r.newVersion})` : ""}. Please review it and sign it for ${label}.`,
    ...(r.changeSummary ? [`What changed: ${r.changeSummary}`] : []),
    `Your current agreement${r.signedVersion ? ` (version ${r.signedVersion})` : ""} stays in effect until you sign the new one, and if you don't sign it, your current agreement continues. The new version applies only to sales made after you sign it (Section 8.5). When you sign, you'll answer each sales channel and choose on shipping insurance again.`,
  ];
}

export function ConsignmentInvite(d: ConsignmentInviteData) {
  if (d.revision) {
    const lines = revisionLines(d.revision, d.consignmentLabel);
    return h(
      BaseLayout,
      { previewText: `An updated consignment agreement for ${d.consignmentLabel} is ready to review`, siteUrl: d.siteUrl, logoUrl: d.logoUrl, supportEmail: d.supportEmail },
      h(Heading, { key: "h1", style: h1 }, "An updated agreement is ready to sign"),
      h(Text, { key: "g", style: p }, `Hi ${firstName(d.consignorName)},`),
      ...lines.map((line, i) => h(Text, { key: `b${i}`, style: p }, line)),
      h(Section, { key: "cta", style: { margin: "8px 0 16px" } }, h(Button, { href: d.signUrl, style: button }, "Review and sign")),
      h(
        Text,
        { key: "b3", style: small },
        `Sign in with this email address to open it. The link works until ${d.expiresOn}, and you can also open it from your account.`,
      ),
    );
  }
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
  if (d.revision) {
    return [
      "An updated agreement is ready to sign",
      "",
      `Hi ${firstName(d.consignorName)},`,
      ...revisionLines(d.revision, d.consignmentLabel).flatMap((line) => [line, ""]),
      `Review and sign: ${d.signUrl}`,
      "",
      `Sign in with this email address to open it. The link works until ${d.expiresOn}, and you can also open it from your account.`,
      "",
      `Questions? ${d.supportEmail}`,
    ].join("\n");
  }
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

const SIGNED_NEXT = "Next, send us your cards. Insure the package for the full value of the cards: until we receive it, they're at your risk (Section 2.4 of your agreement). We'll confirm when they arrive, inspect them, and post the cards we accept to your account before anything is listed.";
const SIGNED_REVISION = "This updated agreement replaces your earlier one. It applies to sales made from now on; sales made before you signed keep the terms they were made under (Section 8.5). Your channel answers and insurance choice are the ones you just made.";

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
    h(Text, { key: "b2", style: p }, d.revision ? SIGNED_REVISION : SIGNED_NEXT),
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
    d.revision ? SIGNED_REVISION : SIGNED_NEXT,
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

export type ConsignmentChannelChangedData = Common & {
  /** "TCGplayer" */
  channelLabel: string;
  on: boolean;
  /** "December 31, 2026 at 12:40 AM" (Central). */
  changedAt: string;
  /** Turning off TCGplayer or eBay: "Monday, January 4". */
  removeBy: string | null;
  /** Turning off the website: copies taken off the site. */
  websiteCopiesRemoved: number;
  /** Turning one on: the approval they gave. */
  approval: string | null;
  /** "Geega Games website and eBay" */
  channelsOn: string;
  accountUrl: string;
};

function channelChangedLines(d: ConsignmentChannelChangedData): { heading: string; body: string[] } {
  if (d.on) {
    return {
      heading: `${d.channelLabel} sales are on`,
      body: [
        `You turned on ${d.channelLabel} sales for ${d.consignmentLabel}, as of ${d.changedAt} (Central). We may now list your accepted cards there.`,
        ...(d.approval ? [`You confirmed: “${d.approval}”`] : []),
        `Your cards can now sell on: ${d.channelsOn}.`,
      ],
    };
  }
  return {
    heading: `${d.channelLabel} sales are off`,
    body: [
      `You turned off ${d.channelLabel} sales for ${d.consignmentLabel}, as of ${d.changedAt} (Central).`,
      d.removeBy
        ? `We'll take your cards off ${d.channelLabel} by ${d.removeBy} (within 2 Business Days, Section 3.3). A sale made before then still goes through.`
        : d.websiteCopiesRemoved > 0
          ? `We've taken ${d.websiteCopiesRemoved === 1 ? "1 copy" : `${d.websiteCopiesRemoved} copies`} of your cards off our website. Sales already made still go through.`
          : "None of your cards were listed on our website, so nothing had to come down.",
      `Your cards can still sell on: ${d.channelsOn}. You can turn ${d.channelLabel} back on from your account.`,
    ],
  };
}

export function ConsignmentChannelChanged(d: ConsignmentChannelChangedData) {
  const { heading, body } = channelChangedLines(d);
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

export function consignmentChannelChangedText(d: ConsignmentChannelChangedData): string {
  const { heading, body } = channelChangedLines(d);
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
    fees: "Fees aren't included in your minimum. Shipping comes out of the sale first, then selling fees, then our commission, so you'll receive less than your minimum. Your account shows about how much you'd receive at the price you enter.",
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
