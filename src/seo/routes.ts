// Registry of the storefront's indexable, non-data-driven pages.
//
// Every route here is:
//   1. prerendered to static HTML at build time (scripts/prerender.ts), so
//      crawlers that don't run JavaScript still get the page's own title,
//      canonical URL, structured data and content;
//   2. listed in /sitemap.xml (api/sitemap.ts); and
//   3. rewritten to its prerendered file by vercel.json — the build
//      (scripts/vercelRoutes.ts) and tests/vercelRouting.test.ts fail if a
//      route here has no matching rewrite.
//
// Data-driven pages (/shop/card/:slug, /shop/set/:code) aren't here: their
// HTML is filled in per request by api/catalog-page.ts, and they're listed in
// the sitemap from the database. src/seo/appRoutes.ts covers them and the
// app-only pages (login, account, checkout…).

import { GUIDES, guidePath } from "./guides.js";
import { REFERRAL_PAGES } from "./referralPages.js";
import { FOR_STORES_PATH, REFERRAL_PARTNERS_PATH, SELL_HUB_PATH } from "../store/lib/partnerTypes.js";
import { SELL_AREAS, ST_LOUIS_PATH, sellAreaPath } from "./sellAreas.js";
import { TRADE_IN_PATH } from "../store/lib/tradeCenter.js";
import { BULK_CALCULATOR_PATH, BULK_PATH } from "../store/lib/bulkBuying.js";

export type ChangeFreq = "daily" | "weekly" | "monthly" | "yearly";

export interface SeoRoute {
  path: string;
  changefreq: ChangeFreq;
  priority: string;
  /** ISO date of the last meaningful content change, when known. */
  lastmod?: string;
}

// lastmod: only when the page's own content meaningfully changed (Google uses
// it once it's consistently accurate), and /api/indexnow pings Bing about
// pages whose lastmod is recent — so bump it when you change a page.
// 2026-09-26: the SEO refresh (area pages, guides index).
// 2026-10-11: the partner program — partner stores, three new categories,
// the referral fee said plainly on every partner-store page.
const PARTNER_PROGRAM = "2026-10-11";
// 2026-10-17: collection sorting — the service page and its shipping policy.
const COLLECTION_SORTING = "2026-10-17";
// 2026-10-27: the two-step "Get a free offer" form (sell pages), the visitor
// statistics paragraph (privacy), and who runs Geega Games and Marvel (about).
const OCT_27 = "2026-10-27";
// 2026-11-01: the trade-in landing page, the credit offer in the sell page's
// title and opening, and trade-in as an option in the where-to-sell guide.
// 2026-11-02: published payout rates and the 24-hour offer promise on the sell
// pages, the new sell page title, and the "fair offer" guide in /guides.
const PAYOUT_RATES = "2026-11-02";
// 2026-12-08: the bulk landing page, calculator and guides; the quick offer form
// on every area page.
const BULK_BUYING = "2026-12-08";

const STATIC_ROUTES: SeoRoute[] = [
  // 2026-10-05: the email-list signup replaced the launch notice.
  // 2026-11-01: the trade-in section. 2026-11-02: its store-credit line.
  { path: "/", changefreq: "daily", priority: "1.0", lastmod: PAYOUT_RATES },
  { path: "/shop", changefreq: "daily", priority: "0.9" },
  { path: "/shop/sets", changefreq: "weekly", priority: "0.7" },
  { path: "/sell-my-collection", changefreq: "weekly", priority: "0.9", lastmod: PAYOUT_RATES },
  { path: BULK_PATH, changefreq: "weekly", priority: "0.9", lastmod: BULK_BUYING },
  { path: BULK_CALCULATOR_PATH, changefreq: "monthly", priority: "0.7", lastmod: BULK_BUYING },
  { path: ST_LOUIS_PATH, changefreq: "monthly", priority: "0.9", lastmod: PAYOUT_RATES },
  { path: TRADE_IN_PATH, changefreq: "monthly", priority: "0.9", lastmod: PAYOUT_RATES },
  { path: SELL_HUB_PATH, changefreq: "monthly", priority: "0.8", lastmod: PARTNER_PROGRAM },
  { path: FOR_STORES_PATH, changefreq: "monthly", priority: "0.5", lastmod: PARTNER_PROGRAM },
  { path: REFERRAL_PARTNERS_PATH, changefreq: "monthly", priority: "0.5", lastmod: PARTNER_PROGRAM },
  { path: "/collection-sorting", changefreq: "monthly", priority: "0.7", lastmod: COLLECTION_SORTING },
  { path: "/guides", changefreq: "monthly", priority: "0.6", lastmod: BULK_BUYING },
  { path: "/about", changefreq: "monthly", priority: "0.5", lastmod: OCT_27 },
  { path: "/condition-guide", changefreq: "monthly", priority: "0.4", lastmod: "2026-09-26" },
  // 2026-10-17: shipping for collection sorting (shipping in, return shipping in the quote).
  { path: "/shipping", changefreq: "monthly", priority: "0.4", lastmod: COLLECTION_SORTING },
  { path: "/returns", changefreq: "monthly", priority: "0.3", lastmod: "2026-09-26" },
  { path: "/contact", changefreq: "monthly", priority: "0.3", lastmod: "2026-09-26" },
  { path: "/privacy", changefreq: "yearly", priority: "0.1", lastmod: OCT_27 },
  { path: "/terms", changefreq: "yearly", priority: "0.1", lastmod: PARTNER_PROGRAM },
];

export function seoRoutes(): SeoRoute[] {
  return [
    ...STATIC_ROUTES,
    ...SELL_AREAS.map((area) => ({
      path: sellAreaPath(area.slug),
      changefreq: "monthly" as const,
      priority: "0.7",
      // 2026-11-02: the payout-rate badge in each area page's opening.
      // 2026-12-08: the quick offer form on the page itself.
      lastmod: BULK_BUYING,
    })),
    ...REFERRAL_PAGES.map((page) => ({
      path: page.path,
      changefreq: "monthly" as const,
      priority: "0.8",
      lastmod: PARTNER_PROGRAM,
    })),
    ...GUIDES.map((guide) => ({
      path: guidePath(guide.slug),
      changefreq: "monthly" as const,
      priority: "0.6",
      lastmod: guide.updated,
    })),
  ];
}
