import type { ReactNode } from "react";
import { Link } from "../lib/router";
import { useSEO } from "../lib/useSEO";
import { NotFoundPage } from "./StaticPages";
import { BulkWorthGuide, ShipBulkGuide, SortFirstGuide, StorageUnitGuide } from "./BulkGuides";
import {
  CREDIT_MIN_LABEL,
  OFFER_REPLY_HOURS,
  PAYOUT_SUMMARY,
  SINGLES_CREDIT_PERCENT,
  SINGLES_PAYPAL_MAX_PERCENT,
} from "../lib/buyTerms";
import { ADVERTISED_TRADE_TERMS } from "../lib/tradeAdvertised";
import { TRADE_IN_PATH } from "../lib/tradeCenter";
import { moneyShort } from "../lib/tradeShipping";
import { GUIDES, findGuide, guidePath, type GuideMeta, type GuideTopic } from "../../seo/guides";
import { REFERRAL_PAGES } from "../../seo/referralPages";
import { BULK_CALCULATOR_PATH, BULK_PATH } from "../lib/bulkBuying";
import { SELL_HUB_PATH } from "../lib/partnerTypes";
import { ST_LOUIS_PATH, ST_LOUIS_SAFE_SPOTS, sellFormPath } from "../../seo/sellAreas";
import { MAX_DRIVE_HOURS, ORGANIZATION_ID, absoluteUrl, breadcrumbJsonLd } from "../../seo/site";

// Seller guides: /guides and /guides/:slug. These answer the questions people
// search BEFORE they're ready to sell ("how much is my mtg collection worth",
// "are my old pokemon cards worth anything", "where to sell magic cards"),
// which is where most sellers start. Metadata is in src/seo/guides.ts; each
// guide's `topic` decides which sell page its call-to-action points to.
//
// Keep every factual claim here verifiable: no card prices, and our own payout
// rates only from src/store/lib/buyTerms.ts (the owner's confirmed numbers).
// Anything that can change (marketplace fees, grading costs) is dated in the
// text — re-check it when you bump `updated`.

const TOPIC_HEADINGS: Record<GuideTopic, string> = {
  st_louis: "Selling in St. Louis",
  mtg: "Magic: The Gathering",
  pokemon: "Pokémon",
  one_piece: "One Piece",
  video_games: "Video games",
};

/** The end-of-article pitch, matched to who actually buys that category. */
function GuideCta({ guide }: { guide: GuideMeta }) {
  const { topic } = guide;
  if (guide.bulk) {
    return (
      <aside className="gg-collect-cta">
        <h2>Got boxes to clear out?</h2>
        <p>
          We buy bulk Magic cards, sorted or not. Send a rough count and a few photos, and get a free
          offer within {OFFER_REPLY_HOURS} hours.
        </p>
        <Link to={BULK_PATH} className="gg-btn">
          Sell bulk Magic cards
        </Link>
      </aside>
    );
  }
  if (topic === "st_louis") {
    return (
      <aside className="gg-collect-cta">
        <h2>Selling cards in St. Louis?</h2>
        <p>
          We buy Magic cards at meetups across the metro, Missouri or Illinois side. For Pokémon, One
          Piece and video games, we&rsquo;ll connect you with a vetted partner store that buys them.
        </p>
        <div className="gg-guide-cta-links">
          <Link to={ST_LOUIS_PATH} className="gg-btn">
            Sell Magic cards in St. Louis
          </Link>
          <Link to={SELL_HUB_PATH} className="gg-btn gg-btn-ghost">
            Sell other cards or games
          </Link>
        </div>
      </aside>
    );
  }
  const referralPage = REFERRAL_PAGES.find((p) => p.category === topic);
  if (referralPage) {
    return (
      <aside className="gg-collect-cta">
        <h2>Ready to sell your {referralPage.noun}?</h2>
        <p>
          We&rsquo;ll connect you with a vetted partner store that buys them, to meet up or ship.
          Free to ask, with no obligation to sell.
        </p>
        <Link to={referralPage.path} className="gg-btn">
          Sell your {referralPage.noun}
        </Link>
      </aside>
    );
  }
  return (
    <aside className="gg-collect-cta">
      <h2>Want a second pair of eyes?</h2>
      <p>
        We buy Magic collections of every size — ship from anywhere in the US, meet up in St.
        Louis, or we&rsquo;ll drive to you within about {MAX_DRIVE_HOURS} hours. Unsorted is fine.
      </p>
      <Link to="/sell-my-collection" className="gg-btn">
        Sell your collection
      </Link>
    </aside>
  );
}

function formatDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function GuidesIndexPage() {
  useSEO({
    title: "Seller Guides: Magic, Pokémon & Video Games | Geega Games",
    description:
      "Plain-English guides for selling Magic: The Gathering cards, Pokémon cards and video games: what your collection is worth, where to sell it, and what to do with an inherited collection.",
    path: "/guides",
    jsonLd: [
      breadcrumbJsonLd([{ name: "Guides", path: "/guides" }]),
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: "Seller guides",
        url: absoluteUrl("/guides"),
        publisher: { "@id": ORGANIZATION_ID },
        hasPart: GUIDES.map((g) => ({
          "@type": "Article",
          headline: g.heading,
          url: absoluteUrl(guidePath(g.slug)),
        })),
      },
    ],
  });

  return (
    <div className="gg-page">
      <section className="gg-collect-hero">
        <h1>Seller guides</h1>
        <p className="gg-collect-hero-sub">
          Straight answers for people who aren&rsquo;t sure what they have yet — whether it&rsquo;s
          your own old binder, a box of games, or a collection you inherited.
        </p>
      </section>
      {(Object.keys(TOPIC_HEADINGS) as GuideTopic[]).map((topic) => (
        <section className="gg-collect-section" key={topic}>
          <h2>{TOPIC_HEADINGS[topic]}</h2>
          <ul className="gg-guide-links">
            {GUIDES.filter((g) => g.topic === topic).map((guide) => (
              <li key={guide.slug}>
                <Link to={guidePath(guide.slug)}>{guide.heading}</Link>
                <span>{guide.summary}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function GuidePage({ slug }: { slug: string }) {
  const guide = findGuide(slug);
  const Body = GUIDE_BODIES[slug];
  if (!guide || !Body) return <NotFoundPage />;
  return (
    <GuideLayout guide={guide}>
      <Body />
    </GuideLayout>
  );
}

function GuideLayout({ guide, children }: { guide: GuideMeta; children: ReactNode }) {
  const path = guidePath(guide.slug);
  useSEO({
    title: guide.title,
    description: guide.description,
    path,
    jsonLd: [
      breadcrumbJsonLd([
        { name: "Guides", path: "/guides" },
        { name: guide.heading, path },
      ]),
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: guide.heading,
        description: guide.description,
        datePublished: guide.published,
        dateModified: guide.updated,
        mainEntityOfPage: absoluteUrl(path),
        image: absoluteUrl("/og-image.png"),
        author: { "@id": ORGANIZATION_ID },
        publisher: { "@id": ORGANIZATION_ID },
      },
    ],
  });

  return (
    <div className="gg-page">
      <article className="gg-prose gg-article">
        <nav className="gg-breadcrumbs" aria-label="Breadcrumb">
          <Link to="/guides">Guides</Link> <span aria-hidden="true">/</span>{" "}
          <span>{guide.heading}</span>
        </nav>
        <h1>{guide.heading}</h1>
        <p className="gg-article-meta">
          By Geega Games · Updated <time dateTime={guide.updated}>{formatDate(guide.updated)}</time>
        </p>
        {children}
        <GuideCta guide={guide} />
        <h2>More guides</h2>
        <ul>
          {/* Same-topic guides first — they're the likeliest next read. */}
          {[...GUIDES]
            .filter((g) => g.slug !== guide.slug)
            .sort((a, b) => Number(b.topic === guide.topic) - Number(a.topic === guide.topic))
            .map((g) => (
              <li key={g.slug}>
                <Link to={guidePath(g.slug)}>{g.heading}</Link>
              </li>
            ))}
        </ul>
      </article>
    </div>
  );
}

function CollectionWorthGuide() {
  return (
    <>
      <p>
        The honest answer for most collections: the value is concentrated in a small number of
        cards. Most commons and uncommons sell for a few cents each, while a handful of rares, older
        cards and in-demand staples usually make up most of what a collection is worth. Your first
        job isn&rsquo;t to price every card — it&rsquo;s to find the ones worth a closer look.
      </p>

      <h2>1. Check the rarity symbol</h2>
      <p>
        Every card printed since mid-1998 has a colored expansion symbol on the right side of the type
        line, just under the art:
      </p>
      <ul>
        <li><strong>Black</strong> — common</li>
        <li><strong>Silver</strong> — uncommon</li>
        <li><strong>Gold</strong> — rare</li>
        <li><strong>Orange-red</strong> — mythic rare (introduced in 2008)</li>
      </ul>
      <p>
        Pull out the gold and orange-red symbols first. Cards printed before then have all-black
        symbols regardless of rarity, and the earliest sets have no symbol at all — which brings us
        to the next check.
      </p>

      <h2>2. Look for old cards</h2>
      <p>
        The oldest cards are where the biggest values tend to live, especially the sets from 1993
        and 1994: Alpha, Beta, Unlimited, Arabian Nights, Antiquities, Legends and The Dark, plus
        the widely printed Revised Edition. A few ways to spot older cards:
      </p>
      <ul>
        <li>
          <strong>No expansion symbol.</strong> Alpha, Beta, Unlimited and Revised cards have no
          symbol at all next to the type line. Alpha and Beta have black borders; Unlimited and
          Revised have white borders.
        </li>
        <li>
          <strong>The old card frame.</strong> Cards printed before mid-2003 use the original
          frame: power and toughness sit on the frame itself rather than in a small box, and the
          text box has a textured, colored border.
        </li>
        <li>
          <strong>The copyright line.</strong> Most cards print a year at the very bottom — a quick
          way to date them. The earliest cards don&rsquo;t have one.
        </li>
        <li>
          <strong>Gold borders on the front</strong> mean a World Championship deck reprint, and
          square corners with a gold-bordered back mean Collectors&rsquo; Edition. Both are
          collectible, but they aren&rsquo;t tournament-legal and are worth far less than the
          originals.
        </li>
      </ul>

      <h2>3. Know about the Reserved List</h2>
      <p>
        In 1996, Wizards of the Coast created the Reserved List: a set of older cards it promised
        never to reprint. It includes the original dual lands (such as Underground Sea and Volcanic
        Island) and many rares from the early sets through the Urza&rsquo;s block of 1999. Because supply is
        fixed, Reserved List cards are often valuable even when they&rsquo;re heavily played.
      </p>

      <h2>4. Don&rsquo;t overlook newer staples</h2>
      <p>
        Age isn&rsquo;t everything. Many valuable cards are recent and in demand because people
        play them — especially in Commander, the most popular way to play. Tutors, fast mana,
        powerful lands and format staples can be worth real money even from sets released in the
        last few years, so check your rares from every era.
      </p>

      <h2>5. Condition matters — a lot</h2>
      <p>
        The same card can be worth dramatically less with whitening on the edges, creases, scratches
        or water damage. Cards are usually graded Near Mint, Lightly Played, Moderately Played,
        Heavily Played or Damaged; our <Link to="/condition-guide">card condition guide</Link> shows
        what each means. Don&rsquo;t try to clean cards, and get anything valuable into a sleeve.
      </p>

      <h2>6. Special printings</h2>
      <p>
        Foils, borderless and extended-art versions, showcase frames, serialized (individually
        numbered) cards and some Japanese alternate-art printings can sell for several times the
        regular version. When in doubt, set it aside.
      </p>

      <h2>How to look up prices</h2>
      <ul>
        <li>
          <strong>Scryfall</strong> is the easiest free card search: find the exact printing (the
          set symbol and collector number help) and it shows current market prices.
        </li>
        <li>
          <strong>Marketplace &ldquo;market price&rdquo;</strong> figures reflect what the card has
          recently sold for. That&rsquo;s the retail side.
        </li>
        <li>
          <strong>Buylist prices</strong> are what stores pay. Any buyer who resells cards pays less
          than retail — that&rsquo;s normal — so compare offers to buylist prices, not to the
          highest retail listing you can find.
        </li>
      </ul>

      <h2>What about the other 95%?</h2>
      <p>
        Most of a big collection is usually bulk — commons, uncommons and lower-value rares. It has
        value in quantity, but it isn&rsquo;t worth pricing card by card. Our{" "}
        <Link to={guidePath("how-to-sell-bulk-magic-cards")}>guide to selling bulk</Link> covers
        what to pull out first and what to do with the rest.
      </p>

      <h2>When it&rsquo;s worth getting an offer</h2>
      <p>
        If you have more than a few hundred cards, any old cards, or just don&rsquo;t want to spend
        your weekends on price lookups, it&rsquo;s usually faster to have someone go through it
        with you. We look at every card, not just the obvious ones, and make one offer on the whole
        collection.
      </p>
    </>
  );
}

function InheritedCollectionGuide() {
  return (
    <>
      <p>
        Finding boxes of Magic: The Gathering cards in an estate, an attic or a closet is more
        common than you&rsquo;d think — the game has been around since 1993. Some collections turn
        out to be worth very little, and some are worth a surprising amount. Either way, a few
        simple steps protect the value until you know which one you have.
      </p>

      <h2>1. Don&rsquo;t throw anything away yet</h2>
      <p>
        Keep all of it until someone who knows the game has looked: loose cards, binders, deck
        boxes, sealed packs and boxes, even cards that look like junk. Unopened product from the
        &rsquo;90s and early 2000s can be worth far more than the cards inside, so don&rsquo;t open
        anything that&rsquo;s still sealed.
      </p>

      <h2>2. Keep it the way you found it</h2>
      <ul>
        <li>Leave binders intact and cards in their sleeves or toploaders.</li>
        <li>Never use rubber bands — they bend and dent cards.</li>
        <li>Don&rsquo;t clean, flatten or write on cards.</li>
        <li>Store boxes somewhere dry, flat and out of direct sun — not a damp basement or a hot garage.</li>
      </ul>
      <p>
        How someone organized their collection also tells a buyer a lot, so resist the urge to
        re-sort everything.
      </p>

      <h2>3. Get a rough idea of the size</h2>
      <p>
        You don&rsquo;t need an exact count. Card storage boxes are sold by capacity
        (&ldquo;1,000-count&rdquo;, &ldquo;5,000-count&rdquo;), so a full box is a quick estimate,
        and each page of a standard binder holds 9 cards per side. Photos of a few binder pages and
        the tops of the boxes are the single most useful thing you can send a buyer.
      </p>

      <h2>4. Look for the obvious signs of value</h2>
      <p>
        You can do a quick first pass without learning the game: gold and orange-red rarity symbols,
        very old cards with no symbol at all, anything in a graded plastic case, and sealed product.
        Our guide to{" "}
        <Link to={guidePath("how-much-is-my-mtg-collection-worth")}>
          what a Magic collection is worth
        </Link>{" "}
        walks through each of these.
      </p>

      <h2>5. Understand your options</h2>
      <ul>
        <li>
          <strong>Sell card by card yourself.</strong> Usually the most money, and by far the most
          work: listing, photos, marketplace fees, shipping and customer questions, often for
          months.
        </li>
        <li>
          <strong>A local game store.</strong> Quick, but many stores only buy the specific cards
          they need, and some won&rsquo;t take large or unsorted collections.
        </li>
        <li>
          <strong>Online buylists.</strong> Good prices for specific cards, but you have to look up,
          list and ship each card yourself.
        </li>
        <li>
          <strong>A collection buyer.</strong> The least work: one offer for everything, bulk
          included, from someone who does the sorting.
        </li>
      </ul>

      <h2>6. Protect yourself</h2>
      <ul>
        <li>Get the offer in writing, and don&rsquo;t let anyone rush you into deciding on the spot.</li>
        <li>
          Be careful with buyers who want to cherry-pick a few cards and leave you with the rest —
          unless that&rsquo;s what you want.
        </li>
        <li>
          Use a payment method with protection. We pay by PayPal Goods &amp; Services (never Friends
          &amp; Family) or in store credit.
        </li>
        <li>For a collection with clearly high-value cards, a second opinion is always reasonable.</li>
      </ul>

      <h2>7. Keep what matters to you</h2>
      <p>
        Collections often carry memories. If there&rsquo;s a favorite deck or a few cards you want
        to keep, set them aside — any good buyer will make an offer on the rest.
      </p>

      <h2>How we handle inherited collections</h2>
      <p>
        We buy estate and inherited collections as they are — no sorting needed. We&rsquo;re based
        in St. Louis (<Link to={ST_LOUIS_PATH}>local meetups</Link>), we drive to sellers within
        about {MAX_DRIVE_HOURS} hours, and you can <Link to={sellFormPath("ship")}>ship to us</Link>{" "}
        from anywhere in the US.
      </p>
    </>
  );
}

function BulkGuide() {
  return (
    <>
      <p>
        &ldquo;Bulk&rdquo; is the Magic: The Gathering term for cards worth only a few cents each —
        mostly commons and uncommons, plus basic lands, tokens and &ldquo;bulk rares&rdquo; (rares
        and mythics that sell for well under a dollar). Bulk is bought and sold by the thousand
        rather than card by card. Before you sell any, make sure nothing valuable is hiding in it.
      </p>

      <h2>Pull these out before you sell bulk</h2>
      <ul>
        <li>
          <strong>Every rare and mythic</strong> (gold or orange-red set symbol). Most are bulk, but
          check each one — this is where most of the value in a box usually hides.
        </li>
        <li><strong>Foils</strong>, especially from older sets.</li>
        <li>
          <strong>Old cards</strong> — anything in the pre-2003 frame, and anything with no set
          symbol. Some old commons and uncommons are worth real money.
        </li>
        <li>
          <strong>Playable staples</strong> printed at common or uncommon, such as Sol Ring, Lightning
          Bolt, Counterspell, Dark Ritual and Swords to Plowshares. Older printings of cards like
          these can be worth a few dollars each.
        </li>
        <li><strong>Special versions</strong>: borderless, extended art, showcase and non-English printings.</li>
      </ul>

      <h2>How to count bulk</h2>
      <p>
        Nobody counts bulk card by card. A single card weighs roughly 1.8 grams, so 1,000 cards come
        to about 4 pounds (around 1.8 kg) — a kitchen or bathroom scale gets you close. Storage
        boxes are sold by capacity (&ldquo;1,000-count&rdquo;, &ldquo;5,000-count&rdquo;), which
        makes a full box an easy estimate.
      </p>

      <p>
        Our <Link to={BULK_CALCULATOR_PATH}>bulk calculator</Link> turns a weight into a card count.
      </p>

      <h2>Ways to sell bulk</h2>
      <p>
        Expect a few dollars per thousand for plain commons and uncommons:{" "}
        <Link to={guidePath("how-much-are-bulk-magic-cards-worth")}>what bulk is worth</Link> has the
        numbers.
      </p>
      <ul>
        <li>
          <strong>Local game stores</strong> often buy bulk by the thousand, though some only take
          certain colors, rarities or recent sets.
        </li>
        <li>
          <strong>Mail-in bulk buylists</strong> accept large quantities, but bulk is heavy, and
          shipping cost can eat into a small lot.
        </li>
        <li>
          <strong>Selling lots yourself</strong> on a marketplace can bring more per card, in
          exchange for photos, listings and packing.
        </li>
        <li>
          <strong>Sell it all to one buyer, unsorted.</strong> The least work: the bulk goes with
          everything else, and the buyer does the sorting. That&rsquo;s{" "}
          <Link to={BULK_PATH}>how we buy it</Link>.
        </li>
      </ul>

      <h2>Packing bulk to ship</h2>
      <ul>
        <li>Pack cards tightly in storage boxes so they can&rsquo;t slide around, then put those in a sturdy shipping box.</li>
        <li>Never use rubber bands. Fill empty space with paper so nothing shifts.</li>
        <li>Wrap boxes in a plastic bag to protect against moisture.</li>
        <li>Use a tracked service, and insurance if anything valuable is in with the bulk.</li>
      </ul>
      <p>
        Check the cost before you pack:{" "}
        <Link to={guidePath("how-to-ship-bulk-magic-cards")}>how to ship bulk without losing money on it</Link>.
      </p>

      <h2>What to do with bulk nobody will buy</h2>
      <p>A shoebox of picked-over commons may not be worth anyone&rsquo;s postage. It&rsquo;s still useful:</p>
      <ul>
        <li>
          <strong>Give it to a new player.</strong> A few hundred random cards is a whole first summer of
          Magic. Ask at a game store, a school game club or a library teen night.
        </li>
        <li>
          <strong>Build a box to draft from.</strong> Pick 360 commons and uncommons you like and play them
          with friends over and over. Players call it a pauper cube.
        </li>
        <li>
          <strong>Keep the lands.</strong> Stores and clubs that teach new players can always use basics.
        </li>
        <li><strong>Craft with it.</strong> Box liners, bookmarks, gift tags. Check it isn&rsquo;t valuable first.</li>
      </ul>

      <h2>Selling us your bulk</h2>
      <p>
        There&rsquo;s no need to separate or count it. <Link to={BULK_PATH}>Tell us roughly how much you
        have</Link> and add a photo or two. In the St. Louis area we can{" "}
        <Link to={ST_LOUIS_PATH}>meet up</Link>, and heavy boxes are one more reason an in-person meetup is
        often easier than shipping.
      </p>
    </>
  );
}

function WhereToSellMagicGuide() {
  return (
    <>
      <p>
        There&rsquo;s no single best place to sell Magic cards — it depends on what you have and how
        much of your own time you want to spend. Here&rsquo;s how the main options compare,
        including what each one actually costs you.
      </p>

      <h2>The short version</h2>
      <ul>
        <li>
          <strong>A few valuable singles, and you don&rsquo;t mind shipping:</strong> a marketplace
          (TCGplayer or eBay) usually gets you the most per card.
        </li>
        <li>
          <strong>A stack of playable cards you can look up yourself:</strong> an online buylist is
          quick and predictable.
        </li>
        <li>
          <strong>You want it done today, in person:</strong> a local game store — if they want what
          you have.
        </li>
        <li>
          <strong>A big, mixed or unsorted collection:</strong> a collection buyer, who makes one
          offer on everything.
        </li>
        <li>
          <strong>Staples you&rsquo;d swap for other cards anyway:</strong> a trade-in, where credit
          usually beats any cash offer.
        </li>
      </ul>

      <h2>1. Sell it yourself on TCGplayer</h2>
      <p>
        TCGplayer is the biggest marketplace for Magic singles in the US. As of February 2026,
        standard sellers pay a 10.75% commission plus a 2.5% + $0.30 payment fee on each order. On a
        $100 card that&rsquo;s about $13.55 in fees before shipping supplies, so you keep roughly $86.
      </p>
      <p>
        <strong>Good for:</strong> individual cards worth more than a few dollars.{" "}
        <strong>The catch:</strong> you list every card, pack and ship every order, and handle any
        questions or problems yourself.
      </p>

      <h2>2. Sell it on eBay</h2>
      <p>
        In 2026, eBay charges most sellers a 13.25% final value fee on trading cards — calculated on
        the total the buyer pays, including shipping — plus a small per-order fee. It&rsquo;s
        strongest for high-end or unusual cards, where an auction can beat a fixed price.
      </p>
      <p>
        <strong>The catch:</strong> the most work per sale — photos, descriptions, and the
        occasional buyer who wants to return something.
      </p>

      <h2>3. Sell to an online buylist</h2>
      <p>
        Big online stores publish buylists: the price they&rsquo;ll pay for each card. You look up
        every card, choose its condition, ship the order, and get paid once they&rsquo;ve checked it
        in. Most pay extra — often 25–30% more — if you take store credit instead of cash.
      </p>
      <p>
        <strong>The catch:</strong> buylist prices are well below retail, the lookup work is yours,
        and if the store grades a card lower than you did, the payout drops. That last one is the
        most common complaint from buylist sellers.
      </p>

      <h2>4. Sell to a local game store</h2>
      <p>
        Fast and in person — you can often leave with cash or store credit the same day. But many
        stores only buy the specific cards they need right now, and some won&rsquo;t take large or
        unsorted collections.
      </p>

      <h2>5. Sell to a collection buyer</h2>
      <p>
        A collection buyer looks at everything — rares, bulk, sealed product, old cards — and makes
        one offer on the whole lot. You get less per card than retail, but there are no fees, no
        listings and no individual orders to ship, and unsorted collections are welcome.
      </p>
      <p>
        That&rsquo;s what we do. Ship from anywhere in the US, meet up with us in{" "}
        <Link to={ST_LOUIS_PATH}>St. Louis</Link>, or — for a collection — we&rsquo;ll drive to you,
        up to about {MAX_DRIVE_HOURS} hours away. On singles you ship to us we pay {PAYOUT_SUMMARY} (PayPal
        Goods &amp; Services, never Friends &amp; Family), and you get an offer within{" "}
        {OFFER_REPLY_HOURS} hours.
      </p>

      <h2>6. Trade them in for store credit</h2>
      <p>
        If you&rsquo;d spend the money on other Magic cards anyway, a trade-in usually beats every
        option above. Buyers can pay more in credit than in cash because the credit comes back to
        them as a sale, so most buylists add a bonus for credit, commonly 25&ndash;30% on top of
        their cash price. A card they buy for $60 cash becomes about $75&ndash;$80 in credit.
      </p>
      <p>
        Our trade-in program credits <strong>{ADVERTISED_TRADE_TERMS.creditRatePercent}% of TCG low</strong>{" "}
        (TCGplayer&rsquo;s lowest listed price) for every staple we take, toward any single in our
        shop: that $100 card is worth ${ADVERTISED_TRADE_TERMS.creditRatePercent} of our cards. It&rsquo;s for
        cards worth {moneyShort(ADVERTISED_TRADE_TERMS.minCardValueCents)} or more each, by mail or at a
        meetup in St. Louis, and you pick the cards you want first. Bulk and whole collections are
        better sold, for PayPal or store credit.{" "}
        <Link to={TRADE_IN_PATH}>How trade-ins work</Link>.
      </p>

      <h2>Whichever you choose</h2>
      <ul>
        <li>
          Pull out the valuable cards first — our guide to{" "}
          <Link to={guidePath("how-much-is-my-mtg-collection-worth")}>
            what a Magic collection is worth
          </Link>{" "}
          shows what to look for.
        </li>
        <li>
          Grade condition honestly; our <Link to="/condition-guide">condition guide</Link> explains
          each grade.
        </li>
        <li>
          Compare offers to buylist prices, not to the highest retail listing — any buyer who resells
          pays less than retail.
        </li>
        <li>Get paid with protection: PayPal Goods &amp; Services, never Friends &amp; Family.</li>
        <li>
          Selling Commander staples? Reprints can knock a card&rsquo;s price down fast — often as
          soon as the reprint is announced — so don&rsquo;t sit on cards you&rsquo;ve already decided
          to sell.
        </li>
      </ul>
    </>
  );
}

function PokemonValueGuide() {
  return (
    <>
      <p>
        Most Pokémon cards from the &rsquo;90s and 2000s are worth a few cents to a few dollars —
        millions were printed. But a small share are worth real money, and they&rsquo;re easy to
        miss if you don&rsquo;t know what to check. Go through these before you sell (or throw out)
        anything.
      </p>

      <h2>1. Check the era</h2>
      <p>
        English Pokémon cards from 1999 to 2003 were printed by Wizards of the Coast — the copyright
        line at the very bottom of the card mentions Wizards. That era (Base Set, Jungle, Fossil,
        Team Rocket, Gym Heroes, Gym Challenge and the Neo sets) is where most vintage value lives.
      </p>

      <h2>2. Look for the 1st Edition stamp</h2>
      <p>
        A small black stamp reading &ldquo;Edition 1&rdquo; on the left side, just below the
        artwork, marks a card from the first print run. For the same card, 1st Edition copies usually
        sell for far more than later &ldquo;unlimited&rdquo; printings.
      </p>

      <h2>3. Base Set: shadowless or not?</h2>
      <p>
        Early Base Set printings have no drop shadow along the right edge of the artwork box. These
        &ldquo;shadowless&rdquo; cards are worth more than the later printings with the shadow.
      </p>

      <h2>4. Holos and rarity symbols</h2>
      <p>
        The rarity symbol is in the bottom corner: a circle is common, a diamond is uncommon and a
        star is rare. Rares with a shiny, holographic artwork box — like the original Base Set
        Charizard, Blastoise and Venusaur — are the classic valuable cards.
      </p>

      <h2>5. Newer cards can be valuable too</h2>
      <p>
        It isn&rsquo;t only vintage. In modern sets, look for cards numbered higher than the set size
        (like 201/165) — those are secret rares — plus full-art, alternate-art, special illustration
        rare and gold cards. The most sought-after of these are worth more than many vintage cards.
      </p>

      <h2>6. Japanese and other languages</h2>
      <p>
        Japanese cards have their own market and are priced separately from English ones. Some are
        very collectible, others aren&rsquo;t — the same checks for rarity and condition apply.
      </p>

      <h2>7. Condition makes a huge difference</h2>
      <p>
        Whitening on the edges, scratches on the holo, dents, creases and bends can cut a card&rsquo;s
        value sharply. Don&rsquo;t try to clean or flatten cards — just put anything that looks
        valuable into a sleeve.
      </p>

      <h2>8. Is it real?</h2>
      <p>Counterfeit Pokémon cards are common, especially of popular cards. Warning signs:</p>
      <ul>
        <li>fonts, energy symbols or colors that look slightly off next to a real card;</li>
        <li>spelling mistakes or odd attack text;</li>
        <li>a card that feels thinner, glossier or bendier than your others;</li>
        <li>a holo pattern that looks flat or printed on rather than shiny.</li>
      </ul>
      <p>
        If you&rsquo;re unsure, compare it side by side with a common card from the same era —
        fakes usually stand out once you know what to look for.
      </p>

      <h2>9. How to check real prices</h2>
      <p>
        Look up the exact card — set, number and version — and check what it has actually sold for,
        not what people are asking. TCGplayer&rsquo;s market price and eBay&rsquo;s sold listings both
        show recent sales. Price it for its real condition, not near-mint.
      </p>

      <h2>10. Should you get it graded first?</h2>
      <p>
        Grading (PSA, BGS or CGC) can raise the price of a high-value card in excellent condition, but
        it isn&rsquo;t cheap or fast: in 2026, PSA&rsquo;s cheapest tiers cost about $25–30 a card
        with waits of several months, and its Regular tier about $80. As a rule of thumb, grading
        only pays off for cards worth a few hundred dollars raw and in great shape. For most cards,
        selling raw is simpler and nets about the same.{" "}
        <Link to={guidePath("should-i-grade-pokemon-cards-before-selling")}>
          More on whether grading is worth it
        </Link>
        .
      </p>
    </>
  );
}

function VideoGameValueGuide() {
  return (
    <>
      <p>
        Most old games are worth a few dollars — the bestsellers sold millions of copies. But some are
        worth far more than people expect, and small details like the box and manual can multiply
        what a game sells for. Here&rsquo;s what to check before you sell.
      </p>

      <h2>1. Loose, complete in box, or sealed?</h2>
      <p>Collectors price games in three tiers:</p>
      <ul>
        <li>
          <strong>Loose</strong> — just the cartridge or disc.
        </li>
        <li>
          <strong>Complete in box (CIB)</strong> — the game with its original box and manual. For
          older cartridge games, CIB copies often sell for noticeably more than loose ones —
          sometimes several times as much.
        </li>
        <li>
          <strong>Sealed</strong> — still in the original factory seal. A separate market with its
          own prices, so don&rsquo;t open it.
        </li>
      </ul>
      <p>If boxes and manuals are stored separately, match them back up with their games.</p>

      <h2>2. What makes a game rare</h2>
      <ul>
        <li>
          <strong>Late releases:</strong> games that came out near the end of a console&rsquo;s life,
          after most players had moved on, often had small print runs.
        </li>
        <li>
          <strong>Niche genres and small publishers:</strong> many RPGs and limited releases were
          never printed in large numbers.
        </li>
        <li>
          <strong>Special and limited editions,</strong> plus store and contest exclusives.
        </li>
      </ul>
      <p>
        The flip side: the most popular games — sports titles and games bundled with consoles
        especially — are usually the least valuable, because so many copies exist.
      </p>

      <h2>3. Condition</h2>
      <p>
        For cartridges, the label matters most: tears, writing, fading and stickers all lower value.
        For boxed games, look for creases, crushed corners and sun fading; for discs, scratches and
        cracked cases. Don&rsquo;t peel stickers or labels yourself — a damaged label costs more than
        an old price tag.
      </p>

      <h2>4. Consoles and accessories</h2>
      <p>
        Consoles sell best complete, with their original controllers and cables — and better still in
        the box. A console that doesn&rsquo;t work still has value for parts or repair; just say so.
      </p>

      <h2>5. Watch out for reproductions</h2>
      <p>
        Popular, valuable cartridges — Game Boy and Game Boy Advance titles in particular — are
        frequently copied. Blurry or extra-glossy labels, the wrong cartridge color and missing
        details on the back are common giveaways. If a game seems surprisingly valuable, double-check
        it&rsquo;s the real thing.
      </p>

      <h2>6. How to check prices</h2>
      <p>
        PriceCharting lists recent sold prices for loose, complete and new copies of most games, and
        eBay&rsquo;s sold listings (not active ones) are a good second check. Make sure you&rsquo;re
        looking at the right version — region, platform and edition all matter.
      </p>

      <h2>7. Where to sell</h2>
      <ul>
        <li>
          <strong>Selling it yourself</strong> (eBay, Facebook Marketplace): the most money for your
          best games, and the most work.
        </li>
        <li>
          <strong>Chain-store trade-in:</strong> fast, but offers on older and collectible games are
          often well below what collectors pay, and some stores won&rsquo;t take them at all.
        </li>
        <li>
          <strong>A local game shop:</strong> in person and quick; prices vary a lot from shop to
          shop.
        </li>
        <li>
          <strong>A buyer who takes whole collections:</strong> one offer on everything at once,
          and no listing it all yourself.
        </li>
      </ul>
    </>
  );
}

function PokemonGradingGuide() {
  return (
    <>
      <p>
        A graded card comes back from a company like PSA, BGS or CGC sealed in a plastic slab with a
        condition grade from 1 to 10. A high grade on the right card can multiply its price — but
        grading costs money and time, and most cards don&rsquo;t come back worth more than they cost
        to grade. Here&rsquo;s how to decide.
      </p>

      <h2>What grading costs in 2026</h2>
      <p>
        PSA, the biggest grader, prices by the card&rsquo;s declared value and how fast you want it
        back. As of spring 2026, its cheapest tiers ran about $25–30 a card for cards valued under a
        few hundred dollars, with waits of several months. Its Regular tier was about $80 a card and
        faster tiers cost far more. Add shipping and insurance both ways. BGS and CGC price
        differently, so compare before you submit — and check the grader&rsquo;s own site, because
        prices change.
      </p>

      <h2>A simple test: is it worth grading?</h2>
      <ul>
        <li>
          <strong>Is it valuable raw?</strong> If the ungraded card sells for less than about $100,
          grading rarely pays for itself.
        </li>
        <li>
          <strong>Is it in excellent shape?</strong> Most of grading&rsquo;s value is in the top
          grades (9s and 10s). Look closely at the corners, the edges, the surface under a light and
          the centering of the border. Visible whitening or scratches usually mean a middling grade.
        </li>
        <li>
          <strong>Is there a real price gap?</strong> Compare the card&rsquo;s recent sold prices raw
          vs. in a PSA 9 or 10. If the gap is smaller than the grading cost plus shipping, sell it
          raw.
        </li>
        <li>
          <strong>Can you wait?</strong> The cheapest tiers take months. Prices can move in that
          time, in either direction.
        </li>
      </ul>

      <h2>Cards that most often benefit</h2>
      <ul>
        <li>Vintage holos in great condition, especially 1st Edition and shadowless Base Set.</li>
        <li>
          High-demand modern chase cards — special illustration rares and similar — that are
          perfectly centered and clean.
        </li>
        <li>Cards where buyers worry about fakes: a slab settles authenticity.</li>
      </ul>

      <h2>The risks</h2>
      <ul>
        <li>
          <strong>A disappointing grade.</strong> A card you thought was a 10 can come back an 8, and
          a low grade can sell for less than a raw copy would have.
        </li>
        <li>
          <strong>Your money is tied up.</strong> You pay up front and wait weeks or months to sell.
        </li>
        <li>
          <strong>Shipping.</strong> Valuable cards need careful packing and insured, tracked
          shipping both ways.
        </li>
      </ul>

      <h2>Selling raw is often the better call</h2>
      <p>
        For most collections — binders of mixed cards, a few nice holos, sealed product — selling raw
        is faster and nets about the same once grading costs are counted. A buyer who knows Pokémon
        will price clean cards for their condition.
      </p>

      <h2>Already graded?</h2>
      <p>
        When you ask for an offer, list the grading company, the grade and the certification number
        for each slab. A photo of the slab label helps.
      </p>
    </>
  );
}

function OnePieceValueGuide() {
  return (
    <>
      <p>
        The One Piece Card Game from Bandai launched in Japan in 2022 and in English later that year.
        Most cards are worth very little, but the chase cards from each set can be worth a lot — and
        prices move quickly. Here&rsquo;s how to find the cards worth a closer look.
      </p>

      <h2>1. Read the card number and rarity</h2>
      <p>
        At the bottom of each card is a code like <strong>OP04-014</strong>. The first part is the
        set: <strong>OP</strong> for main booster sets, <strong>ST</strong> for starter decks, and
        other letters for special sets and promos. Next to it is the rarity:
      </p>
      <ul>
        <li>
          <strong>C</strong> common, <strong>UC</strong> uncommon, <strong>R</strong> rare — mostly
          low value.
        </li>
        <li>
          <strong>L</strong> leader — the card each deck is built around. Popular leaders and their
          alternate arts can be valuable.
        </li>
        <li>
          <strong>SR</strong> super rare and <strong>SEC</strong> secret rare — the first cards to
          check in any pile.
        </li>
      </ul>

      <h2>2. Parallel (alternate-art) cards</h2>
      <p>
        Many cards also come in a parallel version with different, often full-bleed artwork. Parallels
        usually have a small star (★) near the rarity and are worth far more than the regular
        version of the same card. If you have two copies of a card that look different, check both.
      </p>

      <h2>3. Manga rares</h2>
      <p>
        Manga rares are secret rares drawn to look like panels from the original manga, often in black
        and white. They&rsquo;re among the rarest pulls in a set and usually its most valuable
        cards.
      </p>

      <h2>4. SP cards</h2>
      <p>
        SP (special) cards bring back popular cards from earlier sets with new artwork, marked
        &ldquo;SP&rdquo; next to the rarity. Many are valuable.
      </p>

      <h2>5. English vs. Japanese</h2>
      <p>
        Both are collected, but they&rsquo;re separate markets with different prices for the same
        card. When you look up a price or ask for an offer, say which language you have.
      </p>

      <h2>6. Condition</h2>
      <p>
        Edge wear, scratches on the surface and bends lower value quickly, especially on parallels
        and manga rares. Sleeve anything that looks valuable and don&rsquo;t try to clean cards.
      </p>

      <h2>7. Reprints move prices</h2>
      <p>
        Bandai reprints popular sets and cards, and a reprint can drop a card&rsquo;s price sharply —
        sometimes as soon as it&rsquo;s announced. If you&rsquo;ve decided to sell, a current offer
        beats waiting.
      </p>

      <h2>8. Is it real?</h2>
      <p>
        Fakes of valuable One Piece cards are common. Compare a suspicious card side by side with one
        you know is real: look at the print sharpness, the colors, the card&rsquo;s thickness and
        feel, and the texture on parallels. If a card seems too good to be true, get a second opinion.
      </p>

      <h2>9. How to check real prices</h2>
      <p>
        Look up the exact card — card number, language, and whether it&rsquo;s a parallel, manga rare
        or SP — and check what it has actually sold for, not what sellers are asking.
        TCGplayer&rsquo;s market price and eBay&rsquo;s sold listings both show recent sales.
      </p>

      <h2>10. Sealed product</h2>
      <p>
        Unopened booster boxes and packs are often worth more sealed than their contents — keep them
        sealed.
      </p>
    </>
  );
}

function StLouisWhereToSellGuide() {
  return (
    <>
      <p>
        St. Louis has more ways to sell trading cards than most people realize — and they trade off
        speed, price and effort in very different ways. Here&rsquo;s how each option works here, what
        it costs, and how to pick, whether you have a few valuable Magic cards, a binder of Pokémon
        or a box of One Piece.
      </p>

      <div className="gg-guide-summary">
        <p>
          <strong>Short answer:</strong> selling cards yourself online pays the most but takes the
          most work. A local game store is fastest but pays the least in cash. A collection buyer who
          meets you gives one offer for everything, with no sorting or shipping. For a few valuable
          cards, Facebook groups can work — meet at a police safe exchange spot.
        </p>
      </div>

      <h2>Your options at a glance</h2>
      <div className="gg-table-wrap">
        <table className="gg-guide-table">
          <thead>
            <tr>
              <th scope="col">Option</th>
              <th scope="col">Best for</th>
              <th scope="col">Speed</th>
              <th scope="col">Your effort</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Sell online yourself (TCGplayer, eBay)</th>
              <td>Valuable singles, if you have time</td>
              <td>Weeks, card by card</td>
              <td>High: list, pack, ship, handle buyers</td>
            </tr>
            <tr>
              <th scope="row">Local game store</th>
              <td>Cards the store needs right now</td>
              <td>Same day</td>
              <td>Low, but you drive to them</td>
            </tr>
            <tr>
              <th scope="row">Facebook Marketplace &amp; local groups</th>
              <td>A few popular cards</td>
              <td>Days</td>
              <td>Medium: messages, no-shows, meetups</td>
            </tr>
            <tr>
              <th scope="row">A buyer who meets you</th>
              <td>Collections, mixed or unsorted lots</td>
              <td>Days</td>
              <td>Low: one offer on everything</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>1. Sell online yourself</h2>
      <p>
        Listing cards on TCGplayer or eBay usually gets the highest price per card, because you sell
        straight to players. The catch is fees and time. As of 2026, TCGplayer&rsquo;s standard
        sellers pay a 10.75% commission plus a 2.5% + $0.30 payment fee per order, and eBay charges
        most trading card sellers a 13.25% final value fee — so plan on giving up roughly 13% or more,
        plus shipping supplies. It&rsquo;s worth it for valuable singles; for bulk and mixed binders,
        the listing work rarely pays off. Our{" "}
        <Link to={guidePath("where-to-sell-magic-cards")}>where to sell Magic cards</Link> guide
        breaks the fees down.
      </p>

      <h2>2. Local game stores</h2>
      <p>
        Many game stores around St. Louis buy singles and collections, for cash or store credit —
        and store credit is usually worth more. Stores buy what they can resell quickly, so offers
        vary a lot between stores and even week to week. Call ahead and ask whether they&rsquo;re
        buying the game you have (Magic, Pokémon or One Piece), when their buyer is in, and whether
        they take bulk. It&rsquo;s the fastest route when a store needs what you have.
      </p>

      <h2>3. Facebook Marketplace and local groups</h2>
      <p>
        St. Louis has active local buy, sell and trade groups for Magic and One Piece, and plenty of
        Pokémon on Marketplace. You can do well on a few popular cards, but expect lowball offers and
        no-shows, and be careful with payment and meetups:
      </p>
      <ul>
        <li>
          Meet in daylight somewhere busy. Police-designated safe exchange spots in the area include{" "}
          {ST_LOUIS_SAFE_SPOTS.map((spot, i) => (
            <span key={spot.sourceUrl}>
              {i > 0 ? (i === ST_LOUIS_SAFE_SPOTS.length - 1 ? " and " : ", ") : ""}
              <a href={spot.sourceUrl} target="_blank" rel="noopener noreferrer">
                {spot.town}
              </a>
            </span>
          ))}
          .
        </li>
        <li>
          Take cash or PayPal Goods &amp; Services. Never accept Friends &amp; Family from a
          stranger, a &ldquo;test&rdquo; payment, or an overpayment you&rsquo;re asked to refund.
        </li>
        <li>Bring someone along, and check any valuable card&rsquo;s price right before you meet.</li>
      </ul>

      <h2>4. A buyer who meets you</h2>
      <p>
        If you have a whole collection — or you just don&rsquo;t want to sort, price and list
        anything — a buyer who comes to you makes one offer on the lot. That&rsquo;s what we do for
        Magic: The Gathering: we meet anywhere in St. Louis City and County, St. Charles and
        Jefferson counties, Washington and Union, and the Metro East, even for a handful of good
        cards. <Link to={ST_LOUIS_PATH}>Sell Magic cards in St. Louis</Link>.
      </p>
      <p>
        For <Link to="/sell-pokemon-cards">Pokémon cards</Link>,{" "}
        <Link to="/sell-one-piece-cards">One Piece cards</Link> and{" "}
        <Link to="/sell-video-games">video games</Link>, we connect you with a vetted partner store
        that buys them and meets up or buys by mail.{" "}
        <Link to={SELL_HUB_PATH}>See everything we can help you sell</Link>.
      </p>

      <h2>By game</h2>
      <ul>
        <li>
          <strong>Magic: The Gathering</strong> — older cards and Reserved List cards are where most
          value hides; bulk commons sell by the thousand. See{" "}
          <Link to={guidePath("how-much-is-my-mtg-collection-worth")}>
            how much is my Magic collection worth
          </Link>{" "}
          and <Link to={guidePath("how-to-sell-bulk-magic-cards")}>how to sell bulk</Link>.
        </li>
        <li>
          <strong>Pokémon</strong> — check for 1st Edition, shadowless and secret rares, and
          don&rsquo;t pay to grade unless a card is clearly worth it. See{" "}
          <Link to={guidePath("are-my-old-pokemon-cards-worth-anything")}>
            are my old Pokémon cards worth anything
          </Link>{" "}
          and <Link to={guidePath("should-i-grade-pokemon-cards-before-selling")}>should I grade</Link>.
        </li>
        <li>
          <strong>One Piece</strong> — parallels, manga rares and SP cards carry most of the value,
          and reprints can drop prices fast, so a current offer matters. See{" "}
          <Link to={guidePath("what-are-my-one-piece-cards-worth")}>
            what are my One Piece cards worth
          </Link>
          .
        </li>
      </ul>

      <h2>Before you sell, anywhere</h2>
      <ol>
        <li>Pull out anything that looks valuable and put it in a sleeve.</li>
        <li>
          Check recent <em>sold</em> prices — TCGplayer&rsquo;s market price or eBay&rsquo;s sold
          listings — not asking prices.
        </li>
        <li>Price cards for their real condition, not Near Mint.</li>
        <li>Keep sealed product sealed.</li>
        <li>Take a few clear photos: they get you faster, firmer offers from any buyer.</li>
      </ol>
    </>
  );
}

function FairOfferGuide() {
  return (
    <>
      <p>
        A fair offer on Magic: The Gathering cards is measured against what those cards sell for
        right now, and it will always be less than that. A buyer has to resell every card, paying
        fees and shipping and waiting for each sale, so the question isn&rsquo;t whether an offer
        is under market. It&rsquo;s how far under, and whether the buyer can show you how they got
        there.
      </p>

      <h2>The prices everyone measures against</h2>
      <p>
        Most Magic buyers in the US price from TCGplayer, the biggest marketplace for singles. Two
        of its numbers matter:
      </p>
      <ul>
        <li>
          <strong>TCG low</strong>: the lowest price a seller is currently asking for that card in
          that condition. It moves whenever someone lists a cheaper copy.
        </li>
        <li>
          <strong>Market price</strong>: worked out from recent completed sales, so it reflects what
          buyers actually paid.
        </li>
      </ul>
      <p>
        Both depend on the exact printing and condition. The same card can be worth a few cents in
        one set and many dollars in another, and a heavily played copy sells for well under a
        near-mint one. Asking prices on eBay or Facebook aren&rsquo;t sales: look at sold listings,
        or you&rsquo;ll expect more than anyone pays.
      </p>

      <h2>Why no buyer pays full market</h2>
      <ul>
        <li>
          <strong>Selling fees.</strong> Marketplace and payment fees take roughly 13% or more of
          each sale (as of November 2026), before shipping supplies.
        </li>
        <li>
          <strong>Time.</strong> Some cards sell in a day; others sit for months. The buyer pays you
          today for money they&rsquo;ll see later.
        </li>
        <li>
          <strong>Condition risk.</strong> A card graded near-mint in a photo can turn out to be
          played, and the buyer carries that loss.
        </li>
        <li>
          <strong>Price swings.</strong> Reprints and bans can cut a card&rsquo;s price after
          it&rsquo;s been bought.
        </li>
      </ul>

      <h2>What sellers usually get</h2>
      <p>
        Cash offers from stores and buyers usually land somewhere around half to two-thirds of a
        card&rsquo;s price, with more on offer if you take store credit, because credit costs a
        store less than cash. That&rsquo;s the range sellers report most often in Magic forums and
        community guides; it varies by store, by card and by how fast the card sells.
        Whatever the number, a fair buyer can tell you how they reached it.
      </p>
      <p>
        Bulk is different. Commons and uncommons worth a few cents each are priced by the thousand,
        not by the card, so judge a bulk offer per thousand cards. Our{" "}
        <Link to={guidePath("how-to-sell-bulk-magic-cards")}>bulk guide</Link> covers what to pull
        out first.
      </p>

      <h2>Signs an offer is a lowball</h2>
      <ul>
        <li>The buyer won&rsquo;t say which prices they started from, or how they got from there to the offer.</li>
        <li>Pressure to decide on the spot, or a price that &ldquo;expires&rdquo; in minutes.</li>
        <li>A lower offer after the cards arrive, with no list of which cards changed and why.</li>
        <li>A request to be paid by PayPal Friends &amp; Family, which gives you no protection.</li>
      </ul>

      <h2>Check any offer in five minutes</h2>
      <ol>
        <li>
          Find your 10 or so most valuable cards. In many collections, a handful of cards carries
          much of the value. Our <Link to={guidePath("how-much-is-my-mtg-collection-worth")}>collection worth
          guide</Link> shows how to spot them.
        </li>
        <li>Look each one up on TCGplayer, in its real condition, and note TCG low and market price.</li>
        <li>Add them up, and compare the total with the offer for those cards.</li>
        <li>Ask the buyer how they priced them. A fair buyer can tell you card by card.</li>
      </ol>

      <h2>How we price</h2>
      <p>
        We start from TCG low too. On singles you ship to us we pay up to{" "}
        {SINGLES_PAYPAL_MAX_PERCENT}% of it by PayPal Goods &amp; Services, on a tier scale set by
        each card&rsquo;s price, or {SINGLES_CREDIT_PERCENT}% in store credit on singles worth{" "}
        {CREDIT_MIN_LABEL} or more. Send a few photos and you get an offer within{" "}
        {OFFER_REPLY_HOURS} hours. If anything changes when we see the cards, we show you which
        cards and why, and you can still say no. <Link to="/sell-my-collection">Get a free offer</Link>.
      </p>
    </>
  );
}

const GUIDE_BODIES: Record<string, () => ReactNode> = {
  "fair-offer-for-magic-cards": FairOfferGuide,
  "where-to-sell-cards-in-st-louis": StLouisWhereToSellGuide,
  "how-much-is-my-mtg-collection-worth": CollectionWorthGuide,
  "inherited-magic-card-collection": InheritedCollectionGuide,
  "how-to-sell-bulk-magic-cards": BulkGuide,
  "how-much-are-bulk-magic-cards-worth": BulkWorthGuide,
  "should-you-sort-magic-cards-before-selling": SortFirstGuide,
  "how-to-ship-bulk-magic-cards": ShipBulkGuide,
  "magic-cards-from-storage-units-and-estate-sales": StorageUnitGuide,
  "where-to-sell-magic-cards": WhereToSellMagicGuide,
  "are-my-old-pokemon-cards-worth-anything": PokemonValueGuide,
  "should-i-grade-pokemon-cards-before-selling": PokemonGradingGuide,
  "what-are-my-one-piece-cards-worth": OnePieceValueGuide,
  "are-my-old-video-games-worth-money": VideoGameValueGuide,
};
