import * as React from "react";
import { Button, Heading, Hr, Section, Text } from "@react-email/components";
import { BaseLayout, brand } from "./BaseLayout.js";

// Seller email for a partner lead marked "Needs more photos" on the admin
// Partner Leads page (api/admin/referral-leads/[id].ts): asks for a few more
// photos, says what helps, and links to the request's add-photos page. When
// guest tokens aren't configured there's no link, and it asks them to reply
// with photos instead. Like every seller email in the partner program, it
// says the store may pay Geega Games a referral fee.

const h = (
  type: unknown,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
): React.ReactElement =>
  React.createElement(
    type as React.ElementType,
    props as Record<string, unknown>,
    ...children,
  );

export type ReferralLeadPhotosRequestData = {
  firstName: string;
  referenceNumber: string;
  categoriesLabel: string;
  /** What to photograph, for what they're selling. */
  tips: string[];
  /** Absolute add-photos link, or null (then: reply with photos). */
  addPhotosUrl: string | null;
  siteUrl: string;
  logoUrl: string;
  supportEmail: string;
};

const HEADING = "Can you send a few more photos?";
const FEE_LINE =
  "There's still no cost to you and no obligation to sell. If you do sell to the partner store, it may pay Geega Games a referral fee.";

export function referralLeadPhotosRequestSubject(d: ReferralLeadPhotosRequestData): string {
  return `A few more photos, please — ${d.referenceNumber}`;
}

function intro(d: ReferralLeadPhotosRequestData): string {
  return `Hi ${d.firstName}, so a partner store can make you an offer on your ${d.categoriesLabel}, we need a few more photos. Clear, well-lit photos help most — no need for every item.`;
}

export function ReferralLeadPhotosRequest(data: ReferralLeadPhotosRequestData) {
  return h(
    BaseLayout,
    {
      previewText: `We need a few more photos so a partner store can make you an offer — ${data.referenceNumber}`,
      siteUrl: data.siteUrl,
      logoUrl: data.logoUrl,
      supportEmail: data.supportEmail,
      reasonLine: "You received this because you asked Geega Games to help you sell items.",
    },
    h(Heading, { key: "h1", style: h1 }, HEADING),
    h(Text, { key: "p1", style: p }, intro(data)),
    h(
      Section,
      { key: "tips", style: tipsBox },
      h(Text, { key: "t", style: tipsHeading }, "Good photos to take"),
      ...data.tips.map((tip, i) => h(Text, { key: `tip${i}`, style: tipLine }, `• ${tip}`)),
    ),
    data.addPhotosUrl
      ? h(
          Section,
          { key: "cta", style: { margin: "4px 0 20px" } },
          h(Button, { href: data.addPhotosUrl, style: button }, "Add photos"),
        )
      : h(Text, { key: "reply", style: p }, "Just reply to this email with your photos attached."),
    h(
      Section,
      { key: "ref", style: refBox },
      h(Text, { key: "l", style: refLabel }, "Your reference number"),
      h(Text, { key: "v", style: refValue }, data.referenceNumber),
    ),
    h(Hr, { key: "hr", style: hr }),
    h(Text, { key: "fee", style: muted }, FEE_LINE),
  );
}

export function referralLeadPhotosRequestText(d: ReferralLeadPhotosRequestData): string {
  return [
    `${HEADING} — Geega Games`,
    "",
    intro(d),
    "",
    "Good photos to take:",
    ...d.tips.map((tip) => `- ${tip}`),
    "",
    d.addPhotosUrl ? `Add photos: ${d.addPhotosUrl}` : "Just reply to this email with your photos attached.",
    "",
    `Reference number: ${d.referenceNumber}`,
    "",
    FEE_LINE,
    "",
    `Questions? ${d.supportEmail}`,
  ].join("\n");
}

const h1: React.CSSProperties = { color: brand.purpleDeep, fontSize: "22px", fontWeight: 600, margin: "0 0 8px" };
const p: React.CSSProperties = { color: brand.ink, fontSize: "15px", lineHeight: "24px", margin: "0 0 16px" };
const muted: React.CSSProperties = { color: brand.muted, fontSize: "13px", lineHeight: "20px", margin: "0 0 8px" };
const tipsBox: React.CSSProperties = {
  backgroundColor: brand.parchment,
  borderRadius: "10px",
  padding: "12px 16px",
  margin: "0 0 16px",
};
const tipsHeading: React.CSSProperties = { color: brand.purpleDeep, fontSize: "14px", fontWeight: 600, margin: "0 0 6px" };
const tipLine: React.CSSProperties = { color: brand.ink, fontSize: "14px", lineHeight: "22px", margin: "0 0 2px" };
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
const refBox: React.CSSProperties = {
  border: `1px solid ${brand.line}`,
  borderRadius: "10px",
  padding: "12px 16px",
  margin: "0 0 16px",
  textAlign: "center",
};
const refLabel: React.CSSProperties = {
  color: brand.muted,
  fontSize: "11px",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  margin: "0 0 4px",
};
const refValue: React.CSSProperties = { color: brand.purpleDeep, fontSize: "20px", fontWeight: 700, margin: 0 };
const hr: React.CSSProperties = { borderColor: brand.line, margin: "16px 0" };
