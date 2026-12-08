import { useEffect, useState } from "react";
import { Link } from "../lib/router";
import { ageConditionTiers, type SellDefaultCondition } from "../lib/sellTypes";
import {
  CREDIT_MIN_LABEL,
  CREDIT_SUMMARY,
  OFFER_REPLY_HOURS,
  SINGLES_CREDIT_PERCENT,
  SINGLES_PAYPAL_MAX_PERCENT,
} from "../lib/buyTerms";
import { GOOGLE_REVIEW_URL, HUB_CITY, MAX_DRIVE_HOURS } from "../../seo/site";
import { ADVERTISED_TRADE_TERMS } from "../lib/tradeAdvertised";
import { TRADE_IN_PATH } from "../lib/tradeCenter";
import { BULK_PATH } from "../lib/bulkBuying";
import { moneyShort } from "../lib/tradeShipping";
import {
  SELL_AREAS,
  ST_LOUIS_PATH,
  areaLabel,
  sellAreaPath,
  sellFormPath,
  type SafeExchangeSpot,
} from "../../seo/sellAreas";
import { guidePath, guidesFor, type GuideTopic } from "../../seo/guides";
import { REFERRAL_PAGES } from "../../seo/referralPages";
import {
  SELLER_REVIEWS,
  SELLER_REVIEW_SUMMARY,
  TCGPLAYER_SELLER_URL,
  sellerReviewStats,
} from "../../seo/sellerReviews";

// Sections shared by the sell landing pages (/sell-my-collection, the St.
// Louis page and each /sell-magic-cards/:area page). Place-specific content
// lives on the pages themselves; only genuinely identical facts (what we buy,
// how we pay, where we travel) are shared here.
//
// Owner's content rule: only numbers the owner has confirmed. Payout rates and
// the reply-time promise live in src/store/lib/buyTerms.ts (confirmed
// 2026-11-02); quote them from there, never type them into the copy.
//
// Several sections here came out of seller research (2026-09-25): what makes
// people pick a buyer is protected payment, no pressure, fair condition
// grading, safe meetups and a fast, simple way to ask for an offer. A second
// pass (2026-09-27) added the first-screen promises (HeroPoints), the real
// track record by the buttons (ShopRatingLine) and plainer, more specific
// wording throughout.

const WHAT_WE_BUY: { title: string; text: string; more?: { label: string; to: string } }[] = [
  {
    title: "Whole collections",
    text: "Binders, boxes and storage totes — sorted or completely unsorted, big or small.",
  },
  {
    title: "Singles & staples",
    text: "Commander staples, format playables and the chase rares from recent sets.",
  },
  {
    title: "Older & vintage cards",
    text: "Cards from the '90s and early 2000s, including Reserved List cards and old-frame printings.",
  },
  {
    title: "Decks",
    text: "Commander decks, precons and constructed decks, built or half-finished.",
  },
  {
    title: "Foils & special printings",
    text: "Foils, borderless, showcase, extended-art and other special versions.",
  },
  {
    title: "Bulk & sealed product",
    text: "Commons, uncommons and bulk rares by the box, plus sealed packs, boxes and precons.",
    more: { label: "Sell bulk cards", to: BULK_PATH },
  },
];

export function WhatWeBuySection({ heading = "What we buy" }: { heading?: string }) {
  return (
    <section className="gg-collect-section">
      <h2>{heading}</h2>
      <div className="gg-collect-grid">
        {WHAT_WE_BUY.map((item) => (
          <div className="gg-collect-card" key={item.title}>
            <h3>{item.title}</h3>
            <p>
              {item.text}
              {item.more && (
                <>
                  {" "}
                  <Link to={item.more.to}>{item.more.label}</Link>
                </>
              )}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * "What you can count on" — the promises sellers care most about (research,
 * 2026-09-25: payment protection, no pressure, fair condition grading). Only
 * things that are already true; nothing about payout amounts or timing.
 */
export function TrustSection({
  showRates = true,
}: {
  /** Quote the singles rates. Off where the page isn't about singles (bulk). */
  showRates?: boolean;
} = {}) {
  return (
    <section className="gg-collect-section gg-collect-trust">
      <h2>What you can count on</h2>
      <div className="gg-collect-grid gg-collect-grid--2">
        <div className="gg-collect-card">
          <h3>Protected payment</h3>
          <p>
            PayPal Goods &amp; Services, protected for both of us, or store credit on a free Geega
            Games account{showRates ? ` (${CREDIT_SUMMARY})` : ""}. We never ask you to use Friends &amp; Family.
          </p>
        </div>
        <div className="gg-collect-card">
          <h3>No obligation</h3>
          <p>You get one clear offer on the whole lot and decide from there. Saying no is fine.</p>
        </div>
        <div className="gg-collect-card">
          <h3>A real person, every card</h3>
          <p>
            Someone who knows Magic looks at every card — not an automated bulk calculator — and
            you can ask questions along the way.
          </p>
        </div>
        <div className="gg-collect-card">
          <h3>Clear condition standards</h3>
          <p>
            We grade by our published <Link to="/condition-guide">condition guide</Link>, and at
            meetups we go through the cards with you.
          </p>
        </div>
      </div>
    </section>
  );
}

/**
 * "What you can count on" for the partner-store pages. Only claims that hold
 * for every referral: a vetted store (not a stranger — sellers' main safety
 * worry about Marketplace) that has agreed to our partner standards, sharing
 * only at the seller's request, the referral fee said plainly, free and no
 * obligation. Nothing about how much a store pays or how fast — each store
 * makes its own offer.
 */
export function PartnerTrustSection() {
  return (
    <section className="gg-collect-section gg-collect-trust">
      <h2>What you can count on</h2>
      <div className="gg-collect-grid gg-collect-grid--2">
        <div className="gg-collect-card">
          <h3>A vetted store, not a stranger</h3>
          <p>
            We send your details to one partner store that buys what you&rsquo;re selling — not an
            anonymous Marketplace profile. Every partner store agrees to make fair, no-pressure offers.
          </p>
        </div>
        <div className="gg-collect-card">
          <h3>Free, with no obligation</h3>
          <p>
            Asking costs nothing. If you don&rsquo;t like the offer, just say no — no hard feelings.
          </p>
        </div>
        <div className="gg-collect-card">
          <h3>Your details, only with your OK</h3>
          <p>
            Nothing is passed along until you tick the consent box, and then only to that one store.
            If you sell to them, the store may pay us a referral fee — you&rsquo;re never charged.
          </p>
        </div>
        <div className="gg-collect-card">
          <h3>Meet up or ship</h3>
          <p>
            Meet up in person somewhere public — like a police safe-exchange spot — or ship it to a
            store that buys by mail.
          </p>
        </div>
      </div>
    </section>
  );
}

/**
 * The first-screen promises under a sell page's intro (research, 2026-09-27:
 * put the value where people look first, as a short scannable list).
 */
export function HeroPoints({ points }: { points: string[] }) {
  return (
    <ul className="gg-hero-points">
      {points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
  );
}

/** Reviews shown before "Show more" — enough to read at a glance on a phone. */
const REVIEWS_PREVIEW_COUNT = 6;

/** "13 reviews", "1 review" — or, with a kind, "1,687 five-star reviews". */
function reviewCountLabel(count: number, kind?: string): string {
  const noun = `${kind ? `${kind} ` : ""}review${count === 1 ? "" : "s"}`;
  return `${count.toLocaleString("en-US")} ${noun}`;
}

/**
 * One line of real track record under a sell page's buttons, linking to the
 * reviews section (#reviews). It gives our five-star count on TCGplayer
 * (sellerReviewStats); without one it describes the reviews quoted on the
 * site. Hidden when there is nothing to show.
 */
export function ShopRatingLine() {
  const { onFile, average, averageLabel, fiveStarTotal } = sellerReviewStats();
  if (fiveStarTotal === null && onFile === 0) return null;
  return (
    <p className="gg-rating-line">
      <Stars rating={fiveStarTotal === null ? Math.round(average) : 5} />{" "}
      <a href="#reviews">
        {fiveStarTotal === null
          ? `Rated ${averageLabel} out of 5 by our TCGplayer customers (${reviewCountLabel(onFile)})`
          : `${reviewCountLabel(fiveStarTotal, "five-star")} from our TCGplayer customers`}
      </a>
    </p>
  );
}

/**
 * Real buyer feedback from our TCGplayer seller page (src/seo/sellerReviews.ts).
 * With no reviews loaded it still links to the live page, so visitors can
 * check our record there — never placeholder or invented testimonials.
 */
export function SellerReviewsSection() {
  const [showAll, setShowAll] = useState(false);
  const { positivePercent, sales } = SELLER_REVIEW_SUMMARY;
  const withText = SELLER_REVIEWS.filter((r): r is typeof r & { text: string } => Boolean(r.text));
  const shown = showAll ? withText : withText.slice(0, REVIEWS_PREVIEW_COUNT);
  const hiddenCount = withText.length - REVIEWS_PREVIEW_COUNT;
  const { onFile, average, averageLabel, fiveStarTotal } = sellerReviewStats();
  const stats = [
    positivePercent ? `${positivePercent} positive feedback` : null,
    sales ? `${sales} sales` : null,
  ].filter(Boolean);
  // The headline counts every five-star review on TCGplayer; when that's more
  // than the reviews on file, say plainly that the quotes are only some of them.
  const whereToCheck =
    onFile === 0
      ? "You can check our full record there yourself."
      : fiveStarTotal !== null && fiveStarTotal > onFile
        ? "Some of those reviews are copied below, word for word, and you can check the full record yourself."
        : "These are copied word for word, and you can check the full record yourself.";

  return (
    <section className="gg-collect-section" id="reviews" aria-labelledby="gg-reviews-heading">
      <h2 id="gg-reviews-heading">{onFile > 0 ? "What our customers say" : "Check our track record"}</h2>
      {fiveStarTotal !== null ? (
        <p className="gg-reviews-summary">
          <Stars rating={5} />
          <span>
            <strong>{reviewCountLabel(fiveStarTotal, "five-star")}</strong> on TCGplayer
          </span>
        </p>
      ) : (
        onFile > 0 && (
          <p className="gg-reviews-summary">
            <Stars rating={Math.round(average)} />
            <span>
              <strong>{averageLabel} out of 5</strong> from {reviewCountLabel(onFile, "TCGplayer")}
            </span>
          </p>
        )
      )}
      <p className="gg-collect-lead">
        Geega Games also sells on TCGplayer
        {stats.length > 0 ? <> — {stats.join(" across ")}</> : null}, where buyers leave feedback on
        their orders. {whereToCheck}
      </p>
      {shown.length > 0 && (
        <ul className="gg-reviews">
          {shown.map((review) => (
            <li className="gg-review" key={`${review.buyer}-${review.date}`}>
              <Stars rating={review.rating} />
              <blockquote>
                <p>&ldquo;{review.text}&rdquo;</p>
              </blockquote>
              <p className="gg-review-meta">
                {review.buyer} · TCGplayer ·{" "}
                <time dateTime={review.date}>{formatReviewDate(review.date)}</time>
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="gg-area-note gg-reviews-actions">
        {hiddenCount > 0 && (
          <button type="button" className="gg-reviews-more" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show fewer reviews" : `Show ${hiddenCount} more review${hiddenCount === 1 ? "" : "s"}`}
          </button>
        )}
        <a href={TCGPLAYER_SELLER_URL} target="_blank" rel="noopener noreferrer">
          See all our buyer feedback on TCGplayer
        </a>
        <a href={GOOGLE_REVIEW_URL} target="_blank" rel="noopener noreferrer" className="gg-reviews-google">
          Bought or sold with us? Leave a Google review
        </a>
      </p>
    </section>
  );
}

function Stars({ rating }: { rating: number }) {
  const clamped = Math.max(0, Math.min(5, Math.round(rating)));
  return (
    <span className="gg-stars" role="img" aria-label={`${clamped} out of 5 stars`}>
      {"★★★★★".slice(0, clamped)}
      <span className="gg-stars__off">{"★★★★★".slice(clamped)}</span>
    </span>
  );
}

function formatReviewDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

const CONDITION_NAMES: Record<SellDefaultCondition, string> = {
  NM: "Near Mint",
  LP: "Lightly Played",
  MP: "Moderately Played",
  HP: "Heavily Played",
  DMG: "Damaged",
};

/**
 * "No surprises" — the offer rules sellers most often complain buyers hide
 * (research, 2026-09-26: offers cut after cards arrive, unclear returns).
 * Owner-approved: age-based starting conditions (the same tiers the sell
 * form uses, from ageConditionTiers), offers can go up or down after we
 * check the cards, and a seller who declines after shipping pays return
 * shipping.
 */
export function NoSurprisesSection() {
  const tiers = ageConditionTiers();
  return (
    <section className="gg-collect-section">
      <h2>No surprises: how we set your offer</h2>
      <p className="gg-collect-lead">
        Until we see your cards in person, each one starts at a condition based on its age, because
        older cards almost always show more wear — even ones that were well looked after:
      </p>
      <ul className="gg-age-tiers">
        {tiers
          .slice()
          .reverse()
          .map((tier) => (
            <li key={tier.condition}>
              <strong>{tier.years}</strong>
              <span>starts at {CONDITION_NAMES[tier.condition]}</span>
            </li>
          ))}
      </ul>
      <ul className="gg-collect-trustlist">
        <li>
          <strong>Your offer can go up or down.</strong> We check every card when it arrives. If a
          card is in better shape than its starting condition, your offer goes up; if it&rsquo;s in
          worse shape, it goes down.
        </li>
        <li>
          <strong>We tell you exactly what changed.</strong> If your offer moves, we&rsquo;ll tell you
          which cards and why — and you still decide whether to accept.
        </li>
        <li>
          <strong>Think a card is in better shape?</strong> Add a front and back photo when you list
          it, and we&rsquo;ll take that into account.
        </li>
        <li>
          <strong>You can still say no.</strong> If you decline after shipping your cards to us, we
          send them back — you just cover the return shipping.
        </li>
      </ul>
    </section>
  );
}

/** The payout rates in one line, near the top of the Magic sell pages. */
export function CreditBonusBadge() {
  return (
    <p className="gg-credit-badge">
      Singles shipped to us: up to <strong>{SINGLES_PAYPAL_MAX_PERCENT}% of TCG low</strong> by PayPal, or{" "}
      <strong>{SINGLES_CREDIT_PERCENT}% in store credit</strong> at {CREDIT_MIN_LABEL}+
    </p>
  );
}

/**
 * How offers are priced, stated plainly: the number sellers measure every
 * offer against (TCG low), what we pay, and when they'll hear back. No local
 * competitor publishes this, and "how did you get that number?" is sellers'
 * biggest worry. Rates come from buyTerms.ts; the tiers aren't published.
 */
export function HowWePriceSection() {
  return (
    <section className="gg-collect-section gg-collect-pricing" id="how-we-price">
      <h2>How we price your cards</h2>
      <p className="gg-collect-lead">
        Every single is priced from its <strong>TCG low</strong>: the lowest current price for that
        card and condition on TCGplayer, the number most sellers already check. Here&rsquo;s what
        we pay on singles you ship to us.
      </p>
      <div className="gg-collect-grid gg-collect-grid--2">
        <div className="gg-collect-card gg-pricing-rate">
          <p className="gg-pricing-figure">Up to {SINGLES_PAYPAL_MAX_PERCENT}%</p>
          <h3>of TCG low, by PayPal</h3>
          <p>
            Paid by PayPal Goods &amp; Services. The rate depends on each card&rsquo;s price, on a
            set tier scale.
          </p>
        </div>
        <div className="gg-collect-card gg-pricing-rate">
          <p className="gg-pricing-figure">{SINGLES_CREDIT_PERCENT}%</p>
          <h3>of TCG low, in store credit</h3>
          <p>
            On singles worth {CREDIT_MIN_LABEL} or more, if you&rsquo;d rather have credit to spend
            on any singles in our shop.
          </p>
        </div>
      </div>
      <ul className="gg-pricing-notes">
        <li>
          <strong>An offer within {OFFER_REPLY_HOURS} hours</strong> of sending your photos, or a
          few questions if we need a closer look.
        </li>
        <li>
          Condition counts: we price each card at the condition it&rsquo;s really in, and if that
          changes your offer when we see the cards, we show you which cards and why.
        </li>
        <li>One offer on the whole lot, and no obligation to take it.</li>
      </ul>
    </section>
  );
}

/**
 * Where we meet and how to stay safe. `spots` are official police/campus
 * safe-exchange locations (verified — see SafeExchangeSpot); `areas` names
 * the places we meet around a city.
 */
export function MeetupSafetySection({
  place,
  areas,
  spots = [],
}: {
  place: string;
  areas?: string[];
  spots?: SafeExchangeSpot[];
}) {
  return (
    <section className="gg-collect-section">
      <h2>Where we meet — and staying safe</h2>
      <p className="gg-collect-lead">
        We always meet somewhere public in or near {place} that you&rsquo;re comfortable with.
        {areas && areas.length > 0 ? ` We meet sellers across ${joinAnd(areas)}.` : ""}
      </p>
      {spots.length > 0 && (
        <>
          <p className="gg-collect-lead">
            <strong>Police-designated safe exchange spots nearby:</strong>
          </p>
          <ul className="gg-safe-spots">
            {spots.map((spot) => (
              <li key={spot.sourceUrl}>
                <strong>{spot.town}:</strong> {spot.name}{" "}
                <a href={spot.sourceUrl} target="_blank" rel="noopener noreferrer">
                  (details)
                </a>
              </li>
            ))}
          </ul>
          <p className="gg-area-note">Check the official page for hours and rules before you go.</p>
        </>
      )}
      <ul className="gg-collect-trustlist">
        <li>
          Meet in daylight somewhere busy — a police safe exchange spot, a coffee shop, a library
          or a bank lobby.
        </li>
        <li>Bring someone along if you like, or let a friend know where you&rsquo;ll be.</li>
        <li>
          You&rsquo;re paid by PayPal Goods &amp; Services or store credit. We&rsquo;ll never ask you
          to use Friends &amp; Family, send a &ldquo;test&rdquo; payment or refund an overpayment —
          anyone who does is running a scam.
        </li>
        <li>
          Large collection that&rsquo;s hard to move? Tell us in the form and we&rsquo;ll work out
          the easiest option together.
        </li>
      </ul>
    </section>
  );
}

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Why a current offer matters for Magic: reprints move prices (research, 2026-09-25). */
export function PricesMoveSection() {
  return (
    <section className="gg-collect-section">
      <h2>Why a current offer matters</h2>
      <p className="gg-collect-lead">
        Magic prices move. When a popular card is reprinted — in a Commander precon, a Secret Lair or
        a new set — its price can drop quickly, often as soon as the reprint is announced. If
        you&rsquo;ve decided to sell cards you don&rsquo;t play anymore, a current offer takes that
        risk off the table.
      </p>
    </section>
  );
}

/**
 * Phone-only call to action that stays at the bottom of the screen while the
 * page scrolls (position: sticky inside the page, so it never covers the
 * footer). When `targetId` is on screen — the form itself — it hides.
 */
export function StickySellCta({
  label,
  to,
  targetId,
}: {
  label: string;
  /** An in-page anchor ("#quick-quote") or a site path ("/sell?handoff=local"). */
  to: string;
  targetId?: string;
}) {
  const [targetVisible, setTargetVisible] = useState(false);

  useEffect(() => {
    if (!targetId || typeof IntersectionObserver === "undefined") return;
    const el = document.getElementById(targetId);
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setTargetVisible(entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, [targetId]);

  return (
    <div className={`gg-sticky-cta${targetVisible ? " gg-sticky-cta--hidden" : ""}`}>
      {to.startsWith("#") ? (
        <a href={to} className="gg-btn">
          {label}
        </a>
      ) : (
        <Link to={to} className="gg-btn">
          {label}
        </Link>
      )}
    </div>
  );
}

export function MeetupHowItWorks({ place }: { place: string }) {
  return (
    <ol className="gg-collect-steps">
      <li>
        <strong>Tell us about the collection.</strong> Roughly how much you have and what kind of
        cards it is. A few photos of binder pages or boxes help a lot, especially for a longer
        trip — &ldquo;not sure&rdquo; is a fine answer to anything.
      </li>
      <li>
        <strong>We plan the meetup together.</strong> We&rsquo;ll pick a day and a public spot in
        or near {place} that works for you.
      </li>
      <li>
        <strong>We go through the cards with you.</strong> Every card gets looked at, not just the
        ones that look valuable at a glance, and you can ask questions as we go.
      </li>
      <li>
        <strong>You get an offer — no obligation.</strong> One straightforward offer on the whole
        collection. If you say yes, you choose PayPal or store credit.
      </li>
    </ol>
  );
}

/** Links to every place we buy in person. `exclude` hides the current page's own area. */
export function AreaLinks({ exclude }: { exclude?: string }) {
  return (
    <ul className="gg-area-links">
      {exclude !== "st-louis" && (
        <li>
          <Link to={ST_LOUIS_PATH}>St. Louis, MO</Link>
        </li>
      )}
      {SELL_AREAS.filter((a) => a.slug !== exclude).map((area) => (
        <li key={area.slug}>
          <Link to={sellAreaPath(area.slug)}>{areaLabel(area)}</Link>
        </li>
      ))}
    </ul>
  );
}

export function TravelAreasSection({ heading, exclude }: { heading?: string; exclude?: string }) {
  return (
    <section className="gg-collect-section">
      <h2>{heading ?? `We drive up to about ${MAX_DRIVE_HOURS} hours from St. Louis`}</h2>
      <p className="gg-collect-lead">
        For collections, we&rsquo;ll come to you anywhere within about a {MAX_DRIVE_HOURS}-hour drive
        of St. Louis — across Missouri and Illinois and into Kansas, Iowa, Indiana, Kentucky,
        Tennessee, Arkansas and Oklahoma. Pick your area for details on the trip:
      </p>
      <AreaLinks exclude={exclude} />
      <p className="gg-collect-lead">
        Not on the list? If you&rsquo;re within that range, we&rsquo;ll still come — and from
        anywhere else in the US, you can <Link to={sellFormPath("ship")}>ship your cards to us</Link>.
      </p>
    </section>
  );
}

/**
 * Cross-links from the Magic sell pages to the partner-store pages (Pokémon,
 * One Piece, video games). Partner stores meet up or buy by mail from
 * anywhere in the US, so pages outside St. Louis say "ship" rather than
 * implying a store travels there.
 */
export function PartnerCategoriesSection({ local = true }: { local?: boolean }) {
  return (
    <section className="gg-collect-section gg-partner-callout">
      <h2>Selling Pokémon, One Piece or video games too?</h2>
      <p className="gg-collect-lead">
        Plenty of Magic collections come with other things. We buy the Magic cards ourselves, and
        for the rest we connect you with a <strong>vetted partner store</strong> that buys them.{" "}
        {local
          ? "Same easy process: tell us what you have, then meet up or ship."
          : "Same easy process: tell us what you have and ship it from anywhere in the US."}
      </p>
      <ul className="gg-area-links">
        {REFERRAL_PAGES.map((p) => (
          <li key={p.path}>
            <Link to={p.path}>Sell {p.noun}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SellerGuidesSection({
  topic = "mtg",
  alsoTopics = [],
}: {
  topic?: GuideTopic;
  /** Extra topics to list after the main one, e.g. ["st_louis"] on local pages. */
  alsoTopics?: GuideTopic[];
}) {
  const guides = [topic, ...alsoTopics].flatMap((t) => guidesFor(t));
  if (guides.length === 0) return null;
  return (
    <section className="gg-collect-section">
      <h2>Not sure what you have?</h2>
      <ul className="gg-guide-links">
        {guides.map((guide) => (
          <li key={guide.slug}>
            <Link to={guidePath(guide.slug)}>{guide.heading}</Link>
            <span>{guide.summary}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function FaqSection({ items }: { items: { question: string; answer: string }[] }) {
  return (
    <section className="gg-collect-section">
      <h2>Frequently asked questions</h2>
      <div className="gg-faq">
        {items.map((item) => (
          <details className="gg-faq-item" key={item.question}>
            <summary>{item.question}</summary>
            <p>{item.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function SellCtaSection({
  heading,
  text,
  handoff,
  buttonLabel = "Get an offer",
  primary,
}: {
  heading: string;
  text: string;
  handoff?: "local" | "ship";
  buttonLabel?: string;
  /**
   * An in-page main action (e.g. the quick photo quote). When set, it's the
   * main button and the link to the sell form becomes the second one.
   */
  primary?: { label: string; href: string };
}) {
  const formLink = (
    <Link to={sellFormPath(handoff)} className={primary ? "gg-btn gg-btn-ghost" : "gg-btn"}>
      {buttonLabel}
    </Link>
  );
  return (
    <section className="gg-collect-cta">
      <h2>{heading}</h2>
      <p>{text}</p>
      {primary ? (
        <div className="gg-collect-hero-actions">
          <a href={primary.href} className="gg-btn">
            {primary.label}
          </a>
          {formLink}
        </div>
      ) : (
        formLink
      )}
    </section>
  );
}

/**
 * How our one-offer approach relates to a buylist, for sellers who search
 * "mtg buylist": the word they use, and the honest difference.
 */
export function BuylistCompareSection() {
  return (
    <section className="gg-collect-section">
      <h2>How our offers compare to an MTG buylist</h2>
      <p className="gg-collect-lead">
        A buylist pays a posted price per card, for the cards on the list, and you look up, sort
        and ship each one yourself. We do the looking up: send the whole lot, sorted or not, and
        get one offer that covers everything in it, bulk included.
      </p>
      <div className="gg-collect-grid">
        <div className="gg-collect-card">
          <h3>Priced from what cards sell for now</h3>
          <p>
            Each card&rsquo;s offer comes from its current market price, how fast it sells and its
            condition, the same inputs a buylist price is built from.
          </p>
        </div>
        <div className="gg-collect-card">
          <h3>Nothing is &ldquo;not on the list&rdquo;</h3>
          <p>
            Buylists skip the cards they don&rsquo;t need. A collection offer takes the old rares,
            the bulk and the half-built decks along with the staples.
          </p>
        </div>
        <div className="gg-collect-card">
          <h3>Credit pays more, here and there</h3>
          <p>
            Most buylists pay more in store credit, and so do we: {CREDIT_SUMMARY}, against up
            to {SINGLES_PAYPAL_MAX_PERCENT}% by PayPal. Trading staples in for singles instead?{" "}
            <Link to={TRADE_IN_PATH}>Trade-ins pay {ADVERTISED_TRADE_TERMS.creditRatePercent}% of TCG low</Link> in credit.
          </p>
        </div>
      </div>
    </section>
  );
}

/**
 * One short block pointing sellers who'd rather swap cards than cash out to
 * the trade-in page, on every sell page.
 */
export function TradeInCallout() {
  const rate = ADVERTISED_TRADE_TERMS.creditRatePercent;
  return (
    <section className="gg-collect-section gg-tradein-callout">
      <h2>Rather trade than sell? Trade in staples for {rate}% store credit</h2>
      <p className="gg-collect-lead">
        Swap the staples you don&rsquo;t play for singles you want: we credit {rate}% of each
        card&rsquo;s TCG low toward any card in our shop, by mail or at a meetup in {HUB_CITY}.
        Cards worth {moneyShort(ADVERTISED_TRADE_TERMS.minCardValueCents)}+ each; whole collections and
        bulk are better sold, for PayPal or store credit.
      </p>
      <div className="gg-collect-hero-actions">
        <Link to={TRADE_IN_PATH} className="gg-btn gg-btn-ghost">
          How trade-ins work
        </Link>
      </div>
    </section>
  );
}
