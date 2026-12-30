import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ACKNOWLEDGMENTS,
  DECLINE_INSURANCE_ACK,
  DECLINE_RISK_PROBLEM,
  commissionTableMd,
  emptyAnswers,
  parseAgreement,
  plainText,
  publishProblems,
  renderAgreement,
  signingProblems,
  type AgreementTerms,
} from "../src/store/lib/consignmentAgreement";
import { buildSignedAgreementPdf, pdfSafe } from "../api/_lib/consignmentPdf";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { ChannelFeeSchedule } from "../src/store/lib/consignmentMath";

// The consignment agreement's text: version 1 fills in completely from a
// terms snapshot, the blanks left for the owner and attorney block
// publishing, the text reads into blocks, the signing form's checks, and the
// signed PDF builds from the same blocks.

const V1 = readFileSync(new URL("../docs/consignment-agreement-v1.md", import.meta.url), "utf8");

const base: ChannelFeeSchedule = {
  channel: "website",
  marketplaceBps: 0,
  marketplaceThresholdCents: null,
  marketplaceAboveThresholdBps: null,
  marketplaceBase: "item",
  perOrderCents: 0,
  perOrderSmallCents: null,
  perOrderSmallMaxCents: null,
  processingBps: 290,
  processingFixedCents: 30,
  processingBase: "item_shipping_tax",
};

const terms: AgreementTerms = {
  capturedAt: "2026-10-28T17:00:00Z",
  channels: {
    website: base,
    tcgplayer: { ...base, channel: "tcgplayer", marketplaceBps: 1075, marketplaceBase: "item_shipping", processingBps: 250 },
    ebay: {
      ...base,
      channel: "ebay",
      marketplaceBps: 1325,
      marketplaceThresholdCents: 750000,
      marketplaceAboveThresholdBps: 235,
      marketplaceBase: "item_shipping_tax",
      perOrderCents: 40,
      perOrderSmallCents: 30,
      perOrderSmallMaxCents: 1000,
      processingBps: 0,
      processingFixedCents: 0,
    },
  },
  commissionTiers: [
    { maxPriceCents: 15000, rateBps: 2000 },
    { maxPriceCents: null, rateBps: 1000 },
  ],
  insurance: { service: "USPS Ground Advantage", includedCoverageCents: 10000, effectiveFrom: null },
  minCardValueCents: 500,
  initialTermDays: 90,
  inspectionDays: 5,
  payoutMethods: ["paypal", "venmo", "zelle", "check"],
  supportEmail: "support@geega-games.com",
};

const ctx = { versionNumber: 1, consignmentNumber: 1001, consignorName: "Pat Consignor", terms };

describe("rendering version 1", () => {
  it("fills every field", () => {
    const md = renderAgreement(V1, ctx);
    expect(md).not.toMatch(/\{\{/);
    expect(md).toContain("**Consignment ID:** GG-C-1001");
    expect(md).toContain("| Geega Games website | No marketplace commission; payment processing 2.9% + $0.30 per order.");
    expect(md).toContain("Marketplace fee 13.25% up to $7,500.00 per item and 2.35% above it; $0.40 per order ($0.30 for orders of $10.00 or less); payment processing included.");
    expect(md).toContain("| $150.00 or less | 20% of the Net Sale Amount |");
    expect(md).toContain("| $150.01 or more | 10% of the Net Sale Amount |");
    expect(md).toContain("minimum accepted value of $5.00 per card");
    expect(md).toContain("PayPal, Venmo, Zelle, or check");
    expect(md).toContain("buyer inspection period of 5 calendar days");
    // The worked example matches the 5-day period and the next-Business-Day payment.
    expect(md).toContain("with a five-day period, a card delivered on a Monday has an inspection period of Tuesday through Saturday");
    expect(md).toContain("payment would be initiated on the following Monday, the next Business Day.");
    expect(md).not.toMatch(/three-day|on Friday\./);
    expect(md).toContain("The initial consignment term is 90 calendar days");
  });

  it("keeps a consignor's name from changing the document's structure", () => {
    const md = renderAgreement(V1, { ...ctx, consignorName: "Pat\n## Section 99 | **evil**" });
    expect(md).toContain("**Consignor:** Pat ## Section 99  evil.");
    expect(parseAgreement(md).filter((b) => b.type === "heading").map((b) => plainText(b.text))).not.toContain("Section 99");
  });

  it("refuses an unknown field rather than leaving it blank", () => {
    expect(() => renderAgreement(V1 + "\n\n{{secret_field}}", ctx)).toThrow(/unknown field/);
  });

  it("puts every shipment's risk on the consignor and strongly recommends insurance", () => {
    const md = renderAgreement(V1, ctx);
    // Shipping to us: their choice, their risk, insurance recommended.
    expect(md).toContain("**2.4 Shipping cards to us: your choice, your risk.**");
    expect(md).toContain("Whether to insure that package is your decision.");
    expect(md).toContain("Geega Games owes you nothing for it, and those cards never become Consigned Cards.");
    expect(md).toContain("**We strongly recommend a tracked service insured for the full value of the cards");
    // Every leg, in one place.
    expect(md).toContain("**5.1 Shipping risk is yours.** Your cards travel at your risk every time they are shipped");
    expect(md).toContain("**For that reason, we strongly recommend insuring every shipment of your cards for their full value.**");
    // The election: Option A recommended, Option B spelled out, and switchable.
    expect(md).toContain("Neither is pre-selected, but we strongly recommend Option A.");
    expect(md).toContain("**Option A (recommended): Approve additional insurance.**");
    expect(md).toContain("**Option B: Decline additional insurance and accept the risk.**");
    expect(md).toContain("you alone bear the entire uncovered loss of your card");
    expect(md).toContain("Geega Games will not make up any part of the difference.");
    expect(md).toContain("You may switch between Option A and Option B at any time in your account.");
    expect(md).toContain("ordinarily includes insurance up to $100.00");
    // Returns, and the one narrow exception for our own mistakes.
    expect(md).toContain("Returned cards travel at your risk under Section 5.1");
    expect(md).toContain("This is the only exception to Section 5.1.");
  });

  it("has the consignor set each card's minimum after inspection, fees not included", () => {
    const md = renderAgreement(V1, ctx);
    expect(md).toContain("its condition as we graded it, its quantity, our estimated value, its listed price and the minimum price you set.");
    expect(md).toContain("We will post each accepted card to your Consignment Inventory Record with its condition and our estimated value");
    expect(md).toContain("**2.8 Your minimum price.** After we post a card's condition and our estimated value, you set its minimum price in your account");
    expect(md).toContain("**Your minimum doesn't include fees.**");
    expect(md).toContain("your Consignor Proceeds from a sale at your minimum will be less than the minimum");
    expect(md).toContain("We won't list or sell a card until you set its minimum");
    expect(md).toContain("if your new minimum is above the card's listed price, we raise the listing to match");
    expect(md).toContain("We will not sell a card below the minimum price you set under Section 2.8");
    expect(md).toContain("starting on the date we first list your accepted cards for sale");
  });

  it("keeps every cross-reference pointing at a clause that exists", () => {
    const md = renderAgreement(V1, ctx);
    const clauses = new Set([...md.matchAll(/^\*\*(\d+\.\d+) /gm)].map((m) => m[1]));
    const refs = [...md.matchAll(/Sections? (\d+\.\d+)(?: and (\d+\.\d+))?/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean);
    expect(refs.length).toBeGreaterThan(10);
    for (const r of refs) expect(clauses, `Section ${r}`).toContain(r);
    // The renumbered clauses are referenced where they now live.
    expect(md).toContain("only if you approved additional insurance under Section 5.3");
    expect(md).toContain("Except as stated in Sections 5.6 and 8.1");
  });

  it("shows a single open-ended tier as any price", () => {
    expect(commissionTableMd([{ maxPriceCents: null, rateBps: 1500 }])).toContain("| Any price | 15% of the Net Sale Amount |");
  });
});

describe("publishing", () => {
  it("blocks version 1 until the owner's blanks and the attorney notes are resolved", () => {
    const problems = publishProblems(V1).map((p) => p.text);
    expect(problems).toContain("[Geega Games legal entity name and form]");
    expect(problems).toContain("[business mailing address]");
    expect(problems.some((p) => p.startsWith("[Attorney:"))).toBe(true);
  });

  it("allows links and known fields, and flags unknown fields", () => {
    expect(publishProblems("See [our policy](https://geega-games.com/terms). {{fee_table}}")).toEqual([]);
    expect(publishProblems("{{nope}}")).toEqual([{ kind: "unknown_field", text: "{{nope}}" }]);
  });
});

describe("reading the text into blocks", () => {
  it("finds the sections, lists and tables", () => {
    const blocks = parseAgreement(renderAgreement(V1, ctx));
    const headings = blocks.filter((b) => b.type === "heading").map((b) => plainText(b.text));
    expect(headings).toHaveLength(9);
    expect(headings[0]).toBe("1. Parties and definitions");
    expect(blocks.filter((b) => b.type === "table")).toHaveLength(2);
    const fee = blocks.find((b) => b.type === "table");
    expect(fee?.type === "table" && fee.rows.length).toBe(3);
    const firstList = blocks.find((b) => b.type === "list");
    expect(firstList?.type === "list" && firstList.ordered && firstList.items.length).toBe(11);
  });

  it("keeps bold runs", () => {
    const p = parseAgreement("**2.1 Title.** Body text.")[0];
    expect(p.type === "paragraph" && p.text).toEqual([
      { text: "2.1 Title.", bold: true },
      { text: " Body text.", bold: false },
    ]);
  });
});

describe("the signing form's checks", () => {
  const allAcks = Object.fromEntries(ACKNOWLEDGMENTS.map((a) => [a.key, true]));
  const ready = { acknowledgments: allAcks, channels: { website: true, tcgplayer: false, ebay: false }, additionalInsurance: true, legalName: "Pat Consignor", typedSignature: "pat  consignor" };

  it("is ready when everything is answered", () => {
    expect(signingProblems(ready)).toEqual([]);
  });

  it("needs a separate risk confirmation to decline insurance", () => {
    expect(signingProblems({ ...ready, additionalInsurance: false })).toEqual([DECLINE_RISK_PROBLEM]);
    expect(signingProblems({ ...ready, additionalInsurance: false, acknowledgments: { ...allAcks, [DECLINE_INSURANCE_ACK.key]: true } })).toEqual([]);
    // It isn't one of the always-required acknowledgments.
    expect(ACKNOWLEDGMENTS.map((a) => a.key)).not.toContain(DECLINE_INSURANCE_ACK.key);
  });

  it("says plainly in the acknowledgments that shipping risk is the consignor's", () => {
    const label = ACKNOWLEDGMENTS.find((a) => a.key === "shipping_liability")!.label;
    expect(label).toMatch(/travel at my own risk every time they're shipped/);
    expect(label).toMatch(/strongly recommends insuring every shipment/);
    expect(DECLINE_INSURANCE_ACK.label).toMatch(/I alone bear any loss above the included coverage/);
  });

  it("starts with nothing pre-selected", () => {
    expect(emptyAnswers()).toEqual({ website: null, tcgplayer: null, ebay: null });
    expect(signingProblems({ ...ready, channels: emptyAnswers(), additionalInsurance: null, acknowledgments: {}, legalName: "", typedSignature: "" })).toEqual([
      "Answer Yes or No for each sales channel.",
      "Choose whether to approve additional shipping insurance.",
      "Tick every acknowledgment.",
      "Enter your full legal name.",
    ]);
  });

  it("needs at least one channel and a matching signature", () => {
    expect(signingProblems({ ...ready, channels: { website: false, tcgplayer: false, ebay: false } })).toEqual([
      "Approve at least one sales channel, or we can't sell your cards.",
    ]);
    expect(signingProblems({ ...ready, typedSignature: "P. Consignor" })).toEqual(["Type your full legal name again, exactly, as your signature."]);
  });
});

describe("the signed PDF", () => {
  it("replaces characters the PDF font can't draw", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    expect(pdfSafe("$200.00 − $15.50 → §4 ✓ 日本", font)).toBe("$200.00 - $15.50 -> §4 Yes ??");
  });

  it("builds a multi-page PDF with the signing record", async () => {
    const bytes = await buildSignedAgreementPdf({
      consignmentNumber: 1001,
      versionNumber: 1,
      title: "Geega Games Consignment Agreement",
      renderedMd: renderAgreement(V1, ctx),
      agreementSha256: "a".repeat(64),
      recordSha256: "b".repeat(64),
      legalName: "Pat Consignor",
      typedSignature: "Pat Consignor",
      email: "pat@example.com",
      userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      signedAt: "2026-10-28T17:04:27.000Z",
      ip: "203.0.113.9",
      userAgent: "Mozilla/5.0",
      channels: { website: true, tcgplayer: false, ebay: true },
      additionalInsurance: true,
    });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(5);
    expect(doc.getTitle()).toBe("Geega Games Consignment Agreement - GG-C-1001");
    expect(doc.getKeywords()).toContain(`agreement-sha256:${"a".repeat(64)}`);
  });
});
