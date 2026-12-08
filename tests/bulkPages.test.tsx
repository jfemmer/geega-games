import { beforeAll, describe, expect, it } from "vitest";
import { pagesReady, renderPage } from "../src/prerender";
import { GUIDES, bulkGuides, guidePath } from "../src/seo/guides";
import { SELL_AREAS, sellAreaPath } from "../src/seo/sellAreas";
import { SINGLES_CREDIT_PERCENT, SINGLES_PAYPAL_MAX_PERCENT } from "../src/store/lib/buyTerms";

// The bulk landing page, calculator and guides as search engines get them.

beforeAll(() => pagesReady, 60_000);

const BULK = "/sell-bulk-mtg-cards";
const CALC = "/mtg-bulk-calculator";

describe("the bulk landing page", () => {
  it("is about selling bulk, with its own address", () => {
    const { html, seo } = renderPage(BULK);
    expect(seo?.path).toBe(BULK);
    expect(seo?.title).toMatch(/Sell Bulk MTG Cards/);
    expect(seo!.description.length).toBeLessThanOrEqual(165);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain("Sell your bulk Magic: The Gathering cards");
  });

  it("starts the form before anything else", () => {
    const { html } = renderPage(BULK);
    const form = html.indexOf('id="quick-quote"');
    expect(form).toBeGreaterThan(html.indexOf("<h1"));
    expect(form).toBeLessThan(html.indexOf("How it works"));
    // Both kinds of bulk, ahead of everything else.
    const choices = html.slice(form);
    expect(choices.indexOf("Bulk commons &amp; uncommons")).toBeLessThan(choices.indexOf("Bulk rares"));
    expect(choices.indexOf("Bulk rares")).toBeLessThan(choices.indexOf("A few valuable cards"));
  });

  // Owner's rule: no bulk rate is published until the owner sets one, and the
  // singles rates must never read as bulk rates.
  it("publishes no price of ours", () => {
    for (const path of [BULK, CALC]) {
      const main = renderPage(path).html.split('<main id="main">')[1].split("</main>")[0];
      expect(main, path).not.toMatch(/per 1,000 cards we pay|we pay \$/i);
      expect(main, path).not.toContain(`${SINGLES_PAYPAL_MAX_PERCENT}% of TCG low`);
      expect(main, path).not.toContain(`${SINGLES_CREDIT_PERCENT}% of TCG low`);
      expect(main, path).not.toContain('id="bulk-estimate"');
    }
    expect(renderPage(BULK).html).not.toMatch(/\$\d/);
  });

  it("answers the same questions in the page and its markup", () => {
    const { html, seo } = renderPage(BULK);
    const json = JSON.stringify(seo?.jsonLd);
    for (const type of ["FAQPage", "Service", "BreadcrumbList"]) expect(json).toContain(`"@type":"${type}"`);
    expect(json).not.toContain("LocalBusiness"); // no walk-in address
    expect(html).toContain("Who buys bulk Magic cards?");
  });
});

describe("links between the pages", () => {
  it("every Magic sell page leads to the bulk page", () => {
    const pages = ["/", "/sell-my-collection", "/sell-magic-cards/st-louis", ...SELL_AREAS.map((a) => sellAreaPath(a.slug))];
    for (const path of pages) {
      const main = renderPage(path).html.split('<main id="main">')[1].split("</main>")[0];
      expect(main, path).toContain(`href="${BULK}"`);
    }
  });

  it("the bulk page lists its guides, and each ends by pointing back", () => {
    const { html } = renderPage(BULK);
    expect(bulkGuides().length).toBeGreaterThanOrEqual(5);
    for (const guide of bulkGuides()) {
      expect(html).toContain(`href="${guidePath(guide.slug)}"`);
      const body = renderPage(guidePath(guide.slug)).html;
      expect(body, guide.slug).toContain("Got boxes to clear out?");
      expect(body, guide.slug).toContain(`href="${BULK}"`);
    }
    // Other guides keep their own pitch.
    expect(renderPage(guidePath("fair-offer-for-magic-cards")).html).not.toContain("Got boxes to clear out?");
  });

  it("no two guides chase the same title or description", () => {
    expect(new Set(GUIDES.map((g) => g.title)).size).toBe(GUIDES.length);
    expect(new Set(GUIDES.map((g) => g.description)).size).toBe(GUIDES.length);
  });

  it("links only to guides that exist", () => {
    const known = new Set(GUIDES.map((g) => guidePath(g.slug)));
    for (const path of [BULK, CALC, ...GUIDES.map((g) => guidePath(g.slug))]) {
      for (const [, href] of renderPage(path).html.matchAll(/href="(\/guides\/[^"#?]+)"/g)) {
        expect(known.has(href), `${path} → ${href}`).toBe(true);
      }
    }
  });
});

describe("area pages", () => {
  it("each have the quick offer form on the page", () => {
    for (const area of SELL_AREAS) {
      const { html } = renderPage(sellAreaPath(area.slug));
      expect(html, area.slug).toContain('id="quick-quote"');
      expect(html.includes(`Get a free offer in ${area.city}`) || html.includes(`Get a free offer in the ${area.city}`), area.slug).toBe(true);
    }
  });
});

describe("the calculator", () => {
  it("gives the answers without JavaScript", () => {
    const { html, seo } = renderPage(CALC);
    expect(html).toContain("How much do 1,000 Magic cards weigh?");
    expect(html).toContain("About 250 unsleeved cards");
    expect(JSON.stringify(seo?.jsonLd)).toContain('"@type":"WebApplication"');
  });
});
