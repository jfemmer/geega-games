import * as React from "react";
import { Heading, Hr, Link, Text } from "@react-email/components";
import { BaseLayout, brand } from "./BaseLayout.js";

// Staff notice: a seller added photos to a partner lead after sending it,
// from the add-photos link (api/referral-lead-photos.ts). Lists the new
// photos only. If the lead is already with a partner store, that store
// doesn't have them yet — staff stay in charge of what goes to stores, so
// this says so instead of emailing the store itself. replyTo is the seller.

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

export type ReferralLeadPhotosAddedData = {
  referenceNumber: string;
  categoriesLabel: string;
  sellerName: string;
  addedCount: number;
  totalCount: number;
  /** The partner store the lead is with right now, if any. */
  storeName: string | null;
  /** The status label the lead went back to, if it was "Needs more photos". */
  returnedTo: string | null;
  /** Signed links to the photos just added. */
  photoUrls: string[];
  photoLinkDays: number;
  leadUrl: string;
  siteUrl: string;
  logoUrl: string;
  supportEmail: string;
};

function photosLabel(n: number): string {
  return `${n} photo${n === 1 ? "" : "s"}`;
}

export function referralLeadPhotosAddedSubject(d: ReferralLeadPhotosAddedData): string {
  return `${d.addedCount === 1 ? "New photo" : `${d.addedCount} new photos`} for ${d.referenceNumber}`;
}

function summary(d: ReferralLeadPhotosAddedData): string {
  const back = d.returnedTo ? ` It was marked Needs more photos and is back in ${d.returnedTo}.` : "";
  return `${d.sellerName} added ${photosLabel(d.addedCount)} to their ${d.categoriesLabel} request (${photosLabel(d.totalCount)} in all).${back}`;
}

function nextStep(d: ReferralLeadPhotosAddedData): string {
  return d.storeName
    ? `This lead is already with ${d.storeName}, so they don't have these yet. Forward this email to them, or use "Copy details" on the lead in Partner Leads.`
    : "They'll go along with the lead when you send it to a partner store.";
}

export function ReferralLeadPhotosAdded(data: ReferralLeadPhotosAddedData) {
  return h(
    BaseLayout,
    {
      previewText: summary(data),
      siteUrl: data.siteUrl,
      logoUrl: data.logoUrl,
      supportEmail: data.supportEmail,
    },
    h(Heading, { key: "h1", style: h1 }, `New photos for ${data.referenceNumber}`),
    h(Text, { key: "p1", style: p }, summary(data)),
    h(Text, { key: "p2", style: data.storeName ? callout : p }, nextStep(data)),
    h(
      Text,
      { key: "pl", style: sectionLabel },
      `New photos — links work for ${data.photoLinkDays} days`,
    ),
    ...data.photoUrls.map((url, i) =>
      h(Text, { key: `ph${i}`, style: photoLine }, h(Link, { href: url, style: link }, `Photo ${i + 1}`)),
    ),
    h(Hr, { key: "hr", style: hr }),
    h(
      Text,
      { key: "p3", style: muted },
      h(Link, { href: data.leadUrl, style: link }, "Open the lead in Partner Leads"),
    ),
  );
}

export function referralLeadPhotosAddedText(d: ReferralLeadPhotosAddedData): string {
  return [
    `New photos for ${d.referenceNumber}`,
    "",
    summary(d),
    "",
    nextStep(d),
    "",
    `New photos (links work for ${d.photoLinkDays} days):`,
    ...d.photoUrls,
    "",
    `Open the lead: ${d.leadUrl}`,
  ].join("\n");
}

const h1: React.CSSProperties = { color: brand.purpleDeep, fontSize: "20px", fontWeight: 600, margin: "0 0 8px" };
const p: React.CSSProperties = { color: brand.ink, fontSize: "15px", lineHeight: "24px", margin: "0 0 16px" };
const callout: React.CSSProperties = {
  ...p,
  backgroundColor: brand.parchment,
  borderLeft: `4px solid ${brand.gold}`,
  borderRadius: "6px",
  padding: "10px 14px",
};
const muted: React.CSSProperties = { color: brand.muted, fontSize: "13px", lineHeight: "20px", margin: "0 0 8px" };
const sectionLabel: React.CSSProperties = {
  color: brand.muted,
  fontSize: "11px",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  margin: "0 0 6px",
};
const photoLine: React.CSSProperties = { margin: "0 0 4px", fontSize: "14px" };
const link: React.CSSProperties = { color: brand.purple, textDecoration: "underline" };
const hr: React.CSSProperties = { borderColor: brand.line, margin: "16px 0" };
