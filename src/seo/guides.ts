// Seller guides at /guides/:slug. Metadata lives here (pure data, shared
// with the sitemap and prerender); the article bodies are React components
// in src/store/pages/GuidePages.tsx, keyed by the same slug.
//
// Bump `updated` whenever a guide's content materially changes — it feeds
// the sitemap's <lastmod> and the Article structured data.

import type { ReferralCategory } from "../store/lib/referralTypes.js";

/**
 * Which sell page a guide leads to: Magic (we buy), a partner-referral
 * category, or "st_louis" for local guides that cover several games. A topic
 * with no guides yet just shows none.
 */
export type GuideTopic = "mtg" | ReferralCategory | "st_louis";

export interface GuideMeta {
  slug: string;
  topic: GuideTopic;
  /** On-page H1. */
  heading: string;
  /** <title>, kept under ~60 characters where possible. */
  title: string;
  description: string;
  /** One or two sentences for the /guides index. */
  summary: string;
  /** About selling bulk: listed on /sell-bulk-mtg-cards, and ends by pointing there. */
  bulk?: boolean;
  /** ISO dates (YYYY-MM-DD). */
  published: string;
  updated: string;
}

export const GUIDES: GuideMeta[] = [
  {
    slug: "where-to-sell-cards-in-st-louis",
    topic: "st_louis",
    heading: "Where to sell trading cards in St. Louis",
    title: "Where to Sell Cards in St. Louis: Magic, Pokémon & One Piece | Geega Games",
    description:
      "Every way to sell Magic, Pokémon and One Piece cards in St. Louis — local game stores, Facebook groups, selling online yourself, or a buyer who meets you — with 2026 fees, safe meetup spots and what each option pays.",
    summary:
      "Local stores, Facebook groups, selling online yourself, or a buyer who meets you: how each option works in St. Louis, what it costs, and how to meet safely.",
    published: "2026-09-26",
    updated: "2026-09-26",
  },
  {
    slug: "how-much-is-my-mtg-collection-worth",
    topic: "mtg",
    heading: "How much is my Magic: The Gathering collection worth?",
    title: "How Much Is My MTG Collection Worth? | Geega Games",
    description:
      "How to tell if your Magic: The Gathering cards are valuable: set symbols, rarity, old cards, the Reserved List, condition, and how to look up real prices before you sell.",
    summary:
      "A plain-English walkthrough for sizing up a collection: which cards are worth a closer look, how to spot old and valuable printings, and how to check prices.",
    published: "2026-09-25",
    updated: "2026-09-25",
  },
  {
    slug: "inherited-magic-card-collection",
    topic: "mtg",
    heading: "Inherited a Magic: The Gathering collection? Start here",
    title: "Inherited a Magic: The Gathering Collection? | Geega Games",
    description:
      "What to do with an inherited or estate Magic: The Gathering card collection: how to protect it, what not to throw away, how to get a fair offer, and how to avoid common mistakes.",
    summary:
      "Found boxes of Magic cards in an estate, attic or closet? What to do first, what never to throw away, and how to sell without getting taken advantage of.",
    published: "2026-09-25",
    updated: "2026-11-02",
  },
  {
    slug: "how-to-sell-bulk-magic-cards",
    topic: "mtg",
    heading: "How to sell bulk Magic: The Gathering cards",
    title: "How to Sell Bulk Magic Cards, and What to Do With the Rest | Geega Games",
    description:
      "What counts as bulk in Magic: The Gathering, which cards to pull out first, five ways to sell it compared, and what to do with thousands of cards nobody wants to buy.",
    summary:
      "What \"bulk\" means, the cards worth pulling out first, the ways to sell it, and what to do with the ones nobody will pay for.",
    published: "2026-09-25",
    updated: "2026-12-08",
    bulk: true,
  },
  {
    slug: "how-much-are-bulk-magic-cards-worth",
    topic: "mtg",
    heading: "How much are bulk Magic cards worth?",
    title: "How Much Are Bulk Magic Cards Worth? (2026 Prices) | Geega Games",
    description:
      "What buyers pay per 1,000 bulk Magic: The Gathering cards, checked December 2026, what 1,000 to 50,000 cards come to, and what makes one box worth far more than another.",
    summary:
      "What buyers really pay per thousand, what your boxes come to, the small print on posted rates, and what lifts a box above bulk.",
    published: "2026-12-08",
    updated: "2026-12-08",
    bulk: true,
  },
  {
    slug: "should-you-sort-magic-cards-before-selling",
    topic: "mtg",
    heading: "Should you sort your Magic cards before selling them?",
    title: "Should You Sort Magic Cards Before Selling? | Geega Games",
    description:
      "Sorting thousands of Magic cards usually pays a few dollars an hour. How to work out if it's worth it, the 20-minute sort that is, and when a buyer really needs it done.",
    summary:
      "Usually not. How to work out what sorting pays you per hour, the 20-minute version that's worth doing, and when it does matter.",
    published: "2026-12-08",
    updated: "2026-12-08",
    bulk: true,
  },
  {
    slug: "how-to-ship-bulk-magic-cards",
    topic: "mtg",
    heading: "How to ship bulk Magic cards without losing money on it",
    title: "How to Ship Bulk Magic Cards (Without Losing Money) | Geega Games",
    description:
      "Bulk Magic cards are heavy and cheap, so postage can eat the sale. How to check if it's worth mailing, why not to use Media Mail, and how to pack thousands of cards.",
    summary:
      "How to check whether it's worth mailing at all, why Media Mail is a mistake, and how to pack thousands of cards so they arrive flat.",
    published: "2026-12-08",
    updated: "2026-12-08",
    bulk: true,
  },
  {
    slug: "magic-cards-from-storage-units-and-estate-sales",
    topic: "mtg",
    heading: "Found Magic cards in a storage unit or estate sale?",
    title: "Magic Cards in a Storage Unit or Estate Sale: What to Do | Geega Games",
    description:
      "Found Magic: The Gathering cards in a storage unit, estate sale or cleanout? A ten-minute check for value, the mistake that costs the most, and how to sell the whole lot.",
    summary:
      "For storage unit buyers, estate sale companies and cleanout crews: a ten-minute check, the costliest mistake, and how to sell it all at once.",
    published: "2026-12-08",
    updated: "2026-12-08",
    bulk: true,
  },
  {
    slug: "fair-offer-for-magic-cards",
    topic: "mtg",
    heading: "What's a fair offer for my Magic cards?",
    title: "What's a Fair Offer for MTG Cards? How Buyers Price | Geega Games",
    description:
      "How Magic: The Gathering card buyers work out an offer, what TCG low and market price mean, why every buyer pays under market, the signs of a lowball offer, and how to check one yourself.",
    summary:
      "How buyers turn TCGplayer prices into an offer, why no one pays full market, what a lowball looks like, and a five-minute way to check any offer you get.",
    published: "2026-11-02",
    updated: "2026-11-02",
  },
  {
    slug: "where-to-sell-magic-cards",
    topic: "mtg",
    heading: "Where to sell Magic: The Gathering cards",
    title: "Where to Sell Magic Cards: Every Option Compared | Geega Games",
    description:
      "TCGplayer, eBay, buylists, local game stores, a collection buyer or a trade-in for store credit? The real 2026 fees, how much work each takes, and which fits what you're selling.",
    summary:
      "TCGplayer vs. eBay vs. buylists vs. a local store vs. a collection buyer vs. a trade-in — the actual fees, the work involved, and which option fits what you have.",
    published: "2026-09-25",
    updated: "2026-11-02",
  },
  {
    slug: "are-my-old-pokemon-cards-worth-anything",
    topic: "pokemon",
    heading: "Are my old Pokémon cards worth anything?",
    title: "Are My Old Pokémon Cards Worth Anything? | Geega Games",
    description:
      "How to tell if old Pokémon cards are valuable: 1st Edition stamps, shadowless Base Set, holos, secret rares, Japanese cards, condition, spotting fakes and checking prices.",
    summary:
      "Found a stack of Pokémon cards from years ago? What to look for — 1st Edition, shadowless, holos, secret rares — how to spot fakes, and how to check real prices.",
    published: "2026-09-25",
    updated: "2026-09-25",
  },
  {
    slug: "should-i-grade-pokemon-cards-before-selling",
    topic: "pokemon",
    heading: "Should you grade Pokémon cards before selling them?",
    title: "Should I Grade Pokémon Cards Before Selling? | Geega Games",
    description:
      "When PSA, BGS or CGC grading is worth it before you sell Pokémon cards: 2026 costs and wait times, which cards benefit, the risks, and when selling raw is the better call.",
    summary:
      "Grading can raise the price of a great card — or cost more than it adds. The 2026 costs, the wait, and a simple test for which cards are worth it.",
    published: "2026-09-26",
    updated: "2026-09-26",
  },
  {
    slug: "what-are-my-one-piece-cards-worth",
    topic: "one_piece",
    heading: "What are my One Piece cards worth?",
    title: "What Are My One Piece Cards Worth? | Geega Games",
    description:
      "How to tell which One Piece Card Game cards are valuable: rarity codes, parallel and manga rares, SP cards, English vs. Japanese, condition, reprints, fakes and checking real prices.",
    summary:
      "Rarity codes, parallel and manga rares, SP cards, English vs. Japanese — how to spot the One Piece cards worth a closer look, and how to check what they sell for.",
    published: "2026-09-26",
    updated: "2026-09-26",
  },
  {
    slug: "are-my-old-video-games-worth-money",
    topic: "video_games",
    heading: "Are my old video games worth money?",
    title: "Are My Old Video Games Worth Money? | Geega Games",
    description:
      "What makes old video games valuable: loose vs. complete-in-box vs. sealed, rare late releases, label and box condition, reproductions, and how to check real prices.",
    summary:
      "Boxes of old games and consoles? What actually makes them valuable — complete-in-box, sealed, rare late releases — and how to check what they're worth.",
    published: "2026-09-25",
    updated: "2026-09-27",
  },
];

export function guidesFor(topic: GuideTopic): GuideMeta[] {
  return GUIDES.filter((g) => g.topic === topic);
}

/** The guides about selling bulk, for the bulk landing page. */
export function bulkGuides(): GuideMeta[] {
  return GUIDES.filter((g) => g.bulk);
}

export function findGuide(slug: string): GuideMeta | undefined {
  return GUIDES.find((g) => g.slug === slug);
}

export function guidePath(slug: string): string {
  return `/guides/${slug}`;
}
