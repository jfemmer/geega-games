import * as React from "react";
import { Button, Heading, Hr, Link, Section, Text } from "@react-email/components";
import { BaseLayout, brand } from "./BaseLayout.js";

// Seller-facing receipt for a partner lead. Says plainly that the offer comes
// from one of Geega Games' partner stores, not Geega Games, and that the store
// may pay us a referral fee — the same thing the page and the consent
// checkbox say. The seller gets a second email naming the store once it's sent.
//
// Photos: the partner store makes its offer from them, so the receipt asks
// for some — firmly when the seller sent none, as a one-liner when they did —
// with the lead's own add-photos link (api/referral-lead-photos.ts). The link
// is left out when guest tokens aren't configured.

// Loosely-typed createElement wrapper: React Email components type `children`
// as required, which the variadic createElement overload does not always satisfy.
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

export type ReferralLeadConfirmationData = {
  firstName: string;
  referenceNumber: string;
  categoriesLabel: string;
  preferredContact: string;
  /** Photos sent with the request. */
  photoCount: number;
  /** Absolute add-photos link for this request, or null when unavailable. */
  addPhotosUrl: string | null;
  siteUrl: string;
  logoUrl: string;
  supportEmail: string;
};

export function referralLeadConfirmationSubject(d: ReferralLeadConfirmationData): string {
  return `We got your request — ${d.referenceNumber}`;
}

const NO_PHOTOS_HEADING = "Add a few photos";
const NO_PHOTOS_TEXT =
  "Your request came in without photos. The partner store makes its offer from photos, so adding a few now saves a round of back-and-forth: one of everything together, plus close-ups of your best items.";
const SOME_PHOTOS_TEXT = (count: number) =>
  `Thanks for the ${count === 1 ? "photo" : `${count} photos`}. Forgot something? You can add more to this request.`;

function photoSection(data: ReferralLeadConfirmationData): React.ReactNode {
  if (!data.addPhotosUrl) return null;
  if (data.photoCount === 0) {
    return h(
      Section,
      { key: "photos", style: photoBox },
      h(Text, { key: "t", style: photoHeading }, NO_PHOTOS_HEADING),
      h(Text, { key: "b", style: photoText }, NO_PHOTOS_TEXT),
      h(Button, { key: "btn", href: data.addPhotosUrl, style: button }, "Add photos"),
    );
  }
  return h(
    Text,
    { key: "photos", style: p },
    `${SOME_PHOTOS_TEXT(data.photoCount)} `,
    h(Link, { href: data.addPhotosUrl, style: link }, "Add more photos"),
    ".",
  );
}

export function ReferralLeadConfirmation(data: ReferralLeadConfirmationData) {
  return h(
    BaseLayout,
    {
      previewText:
        data.photoCount === 0 && data.addPhotosUrl
          ? `We got your request — add a few photos to help the store make an offer`
          : `We got your request to sell ${data.categoriesLabel}`,
      siteUrl: data.siteUrl,
      logoUrl: data.logoUrl,
      supportEmail: data.supportEmail,
      reasonLine: "You received this because you asked Geega Games to help you sell items.",
    },
    h(Heading, { key: "h1", style: h1 }, "We got your request!"),
    h(
      Text,
      { key: "p1", style: p },
      `Thanks, ${data.firstName}! We'll pass the details you sent about your ${data.categoriesLabel} to one of our partner stores that buys them, and email you its name. The store will contact you directly (by ${data.preferredContact.toLowerCase()}, as you asked) to talk about an offer.`,
    ),
    h(
      Section,
      { key: "ref", style: refBox },
      h(Text, { key: "l", style: refLabel }, "Your reference number"),
      h(Text, { key: "v", style: refValue }, data.referenceNumber),
    ),
    photoSection(data),
    h(
      Text,
      { key: "p2", style: p },
      "Sending this request doesn't commit you to anything — you're free to say no to any offer. If you do sell to the store, it may pay Geega Games a referral fee; you're never charged anything.",
    ),
    h(Hr, { key: "hr", style: hr }),
    h(
      Text,
      { key: "p3", style: p },
      "Have Magic: The Gathering cards too? We buy those ourselves — ",
      h(Link, { href: `${data.siteUrl}/sell-my-collection`, style: link }, "sell your Magic cards"),
      ".",
    ),
  );
}

export function referralLeadConfirmationText(d: ReferralLeadConfirmationData): string {
  const photos = !d.addPhotosUrl
    ? []
    : d.photoCount === 0
      ? [`${NO_PHOTOS_HEADING}: ${NO_PHOTOS_TEXT}`, `Add photos: ${d.addPhotosUrl}`, ""]
      : [`${SOME_PHOTOS_TEXT(d.photoCount)} ${d.addPhotosUrl}`, ""];
  return [
    "We got your request! — Geega Games",
    "",
    `Thanks, ${d.firstName}! We'll pass the details you sent about your ${d.categoriesLabel} to one of our partner stores that buys them, and email you its name. The store will contact you directly (by ${d.preferredContact.toLowerCase()}, as you asked) to talk about an offer.`,
    "",
    `Reference number: ${d.referenceNumber}`,
    "",
    ...photos,
    "Sending this request doesn't commit you to anything — you're free to say no to any offer. If you do sell to the store, it may pay Geega Games a referral fee; you're never charged anything.",
    "",
    `Have Magic: The Gathering cards too? We buy those ourselves: ${d.siteUrl}/sell-my-collection`,
    "",
    `Questions? ${d.supportEmail}`,
  ].join("\n");
}

const h1: React.CSSProperties = {
  color: brand.purpleDeep,
  fontSize: "22px",
  fontWeight: 600,
  margin: "0 0 8px",
};
const p: React.CSSProperties = {
  color: brand.ink,
  fontSize: "15px",
  lineHeight: "24px",
  margin: "0 0 16px",
};
const refBox: React.CSSProperties = {
  backgroundColor: brand.parchment,
  borderRadius: "10px",
  padding: "16px 18px",
  margin: "8px 0 16px",
  textAlign: "center",
};
const refLabel: React.CSSProperties = {
  color: brand.muted,
  fontSize: "11px",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  margin: "0 0 4px",
};
const refValue: React.CSSProperties = {
  color: brand.purpleDeep,
  fontSize: "22px",
  fontWeight: 700,
  margin: 0,
  letterSpacing: "0.02em",
};
const photoBox: React.CSSProperties = {
  border: `2px solid ${brand.gold}`,
  borderRadius: "10px",
  padding: "16px 18px",
  margin: "0 0 16px",
};
const photoHeading: React.CSSProperties = {
  color: brand.purpleDeep,
  fontSize: "17px",
  fontWeight: 600,
  margin: "0 0 6px",
};
const photoText: React.CSSProperties = {
  color: brand.ink,
  fontSize: "15px",
  lineHeight: "24px",
  margin: "0 0 14px",
};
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
const link: React.CSSProperties = { color: brand.purple, textDecoration: "underline" };
const hr: React.CSSProperties = { borderColor: brand.line, margin: "16px 0" };
