import { useEffect } from "react";
import { Link, useRouter } from "../lib/router";
import { useSEO } from "../lib/useSEO";
import { SUPPORT_EMAIL } from "../lib/supportEmail";
import { OFFER_REPLY_HOURS } from "../lib/buyTerms";
import { BULK_CALCULATOR_PATH, BULK_PATH, parseCardCount } from "../lib/bulkBuying";
import { useBulkRates } from "../lib/bulkRatesApi";
import BulkValueEstimate from "../components/bulk/BulkValueEstimate";
import QuickPhotoQuote from "../components/QuickPhotoQuote";
import {
  FaqSection,
  HeroPoints,
  SellCtaSection,
  SellerReviewsSection,
  ShopRatingLine,
  StickySellCta,
  TravelAreasSection,
  TrustSection,
} from "../components/SellLandingSections";
import { bulkGuides, guidePath } from "../../seo/guides";
import { ST_LOUIS_PATH } from "../../seo/sellAreas";
import { SELL_HUB_PATH } from "../lib/partnerTypes";
import {
  HUB_CITY,
  MAX_DRIVE_HOURS,
  ORGANIZATION_ID,
  breadcrumbJsonLd,
  faqJsonLd,
  serviceAreaServed,
} from "../../seo/site";

// /sell-bulk-mtg-cards — for people searching "sell bulk mtg cards", "mtg bulk
// buyers", "who buys bulk magic cards": they know what bulk is, have a lot of
// it, and want it gone without sorting it. /sell-my-collection stays the page
// for collections and singles, and /guides/how-to-sell-bulk-magic-cards for
// people still working out how; the three link to each other.
//
// The form comes straight after the headline. Form tracking (admin → Overview
// → Seller forms) showed this order getting more people through than the
// form further down (Dec 2026: every visitor here started it), so
// /sell-my-collection and the city pages now lead with it too.
//
// Owner's content rule: no bulk rate, minimum or who-pays-postage promise until
// the owner sets it. The singles rates in buyTerms.ts are NOT bulk rates: never
// quote them here. Rates the owner turns on appear through BulkValueEstimate.

const CTA_LABEL = "Get my free offer";

const HERO_POINTS = [
  "No sorting, counting or pricing",
  `Free offer within ${OFFER_REPLY_HOURS} hours, no obligation`,
  `Ship it, meet in ${HUB_CITY}, or we drive to you`,
];

const WHAT_WE_BUY: { title: string; text: string }[] = [
  {
    title: "Commons and uncommons",
    text: "Long boxes, shoeboxes and totes of ordinary cards, from draft leftovers to a decade of opened packs.",
  },
  {
    title: "Bulk rares and mythics",
    text: "The gold and orange-red symbols that never found a deck. Keep them in with the rest or set them aside.",
  },
  {
    title: "Bulk foils",
    text: "Stacks of shiny commons and uncommons, curled or flat.",
  },
  {
    title: "Whole unsorted collections",
    text: "Binders, decks, loose cards and sealed packs all mixed together, exactly as you found them.",
  },
  {
    title: "Older cards",
    text: "Anything from the 1990s and early 2000s. Please don't throw out or sort these first.",
  },
  {
    title: "Estate, storage unit and cleanout lots",
    text: "Tens of thousands of cards at once, whether or not you know the first thing about Magic.",
  },
];

const FAQ_ITEMS: { question: string; answer: string }[] = [
  {
    question: "Who buys bulk Magic cards?",
    answer: `We do. Geega Games is a Magic: The Gathering buyer based in ${HUB_CITY}, and we buy bulk by the box from sellers anywhere in the US. Other options are local game stores, mail-in bulk buyers (many want it sorted by rarity first), and selling lots yourself on eBay or Facebook.`,
  },
  {
    question: "How much do you pay for bulk?",
    answer: `It depends on what's in it, so we quote each lot instead of posting one flat price. Older cards, rares still mixed in, foils and cards nobody has picked through all raise an offer; basic lands, tokens and damage lower it. Send a few photos and you'll hear back within ${OFFER_REPLY_HOURS} hours.`,
  },
  {
    question: "Do I need to sort or count my bulk first?",
    answer:
      "No. Sorting commons by set or color takes hours and doesn't raise our offer. A rough idea of how much there is helps: 1,000 cards weigh about 4 pounds.",
  },
  {
    question: "What if there are valuable cards mixed in?",
    answer:
      "That's common, and it's why we look through the cards rather than buying by the pound. If you already know something is valuable, sleeve it and send a photo of it on its own.",
  },
  {
    question: "Should I ship my bulk to you?",
    answer:
      "Send photos first. Bulk is heavy, and on a small box the postage can cost more than the cards are worth. We'll tell you if that's the case, and we'll agree on how shipping works before you pack anything.",
  },
  {
    question: "Will you pick up a large collection?",
    answer: `Often, yes. We meet sellers around ${HUB_CITY} and drive up to about ${MAX_DRIVE_HOURS} hours for collections. For a longer trip we'll ask for photos and a rough count first, so the drive makes sense for both of us.`,
  },
  {
    question: "Do you take played or damaged cards?",
    answer:
      "Played cards are fine. If there's water damage, mold or a strong smoke smell, say so in the form. We may still want them, and you'll know before anything gets moved.",
  },
  {
    question: "How do I get paid?",
    answer:
      "Your choice when you accept the offer: PayPal Goods & Services, or Geega Games store credit. We never ask you to use Friends & Family.",
  },
];

const JSON_LD = [
  breadcrumbJsonLd([
    { name: "Sell your collection", path: "/sell-my-collection" },
    { name: "Sell bulk MTG cards", path: BULK_PATH },
  ]),
  {
    "@context": "https://schema.org",
    "@type": "Service",
    serviceType: "Bulk Magic: The Gathering card buying",
    name: "Sell bulk Magic: The Gathering cards",
    provider: { "@id": ORGANIZATION_ID },
    areaServed: [...serviceAreaServed(), { "@type": "Country", name: "United States" }],
    description: `Geega Games buys bulk Magic: The Gathering cards, sorted or not: commons, uncommons, bulk rares, foils and whole collections. By mail from anywhere in the US, at meetups around ${HUB_CITY}, and in person within about a ${MAX_DRIVE_HOURS}-hour drive.`,
  },
  faqJsonLd(FAQ_ITEMS),
];

export default function SellBulkPage() {
  const { query } = useRouter();
  const rates = useBulkRates();
  useSEO({
    title: `Sell Bulk MTG Cards Unsorted: Offer in ${OFFER_REPLY_HOURS} Hours | Geega Games`,
    description: `Sell bulk Magic cards by the box, sorted or not: commons, rares, foils, whole collections. Free offer in ${OFFER_REPLY_HOURS} hours. Ship, meet in ${HUB_CITY}, or we come to you.`,
    path: BULK_PATH,
    jsonLd: JSON_LD,
  });

  // Coming from the calculator or a guide, this page's code may still have been
  // loading when the router looked for the form to scroll to.
  useEffect(() => {
    if (window.location.hash === "#quick-quote") {
      document.getElementById("quick-quote")?.scrollIntoView?.({ block: "start" });
    }
  }, []);

  return (
    <div className="gg-page gg-sell-landing">
      <nav className="gg-breadcrumbs" aria-label="Breadcrumb">
        <Link to="/sell-my-collection">Sell your collection</Link> <span aria-hidden="true">/</span>{" "}
        <span>Bulk cards</span>
      </nav>

      <section className="gg-collect-hero gg-bulk-hero">
        <h1>Sell your bulk Magic: The Gathering cards</h1>
        <p className="gg-collect-hero-sub">
          Long boxes, shoeboxes, totes in the basement. Tell us roughly what you have, add a few
          photos, and get one offer on all of it.
        </p>
        <HeroPoints points={HERO_POINTS} />
        <ShopRatingLine />
      </section>

      <section className="gg-collect-section gg-bulk-form" id="quick-quote">
        <h2>Get a free offer on your bulk</h2>
        <div className="gg-referral-card">
          {/* A count from the calculator starts the form over with it filled in. */}
          <QuickPhotoQuote
            key={query.get("cards") ?? ""}
            bulkFirst
            defaultCards={parseCardCount(query.get("cards") ?? "")}
          />
        </div>
      </section>

      <section className="gg-collect-section">
        <h2>How it works</h2>
        <ol className="gg-collect-steps">
          <li>
            <strong>Tell us what you have.</strong> Roughly how many cards, and a few photos: the tops
            of the boxes, a binder page, anything that looks old or shiny.
          </li>
          <li>
            <strong>Get an offer within {OFFER_REPLY_HOURS} hours.</strong> Or a couple of questions, if
            the photos don&rsquo;t show enough to go on.
          </li>
          <li>
            <strong>Hand it over.</strong> Meet us around {HUB_CITY}, ship it, or for a big lot
            we&rsquo;ll plan a trip to you.
          </li>
          <li>
            <strong>Get paid.</strong> PayPal Goods &amp; Services or store credit. If our offer changes
            once we&rsquo;ve seen the cards, we tell you why and you can still say no.
          </li>
        </ol>
      </section>

      <BulkValueEstimate rates={rates} />

      <section className="gg-collect-section">
        <h2>What we buy by the box</h2>
        <div className="gg-collect-grid">
          {WHAT_WE_BUY.map((item) => (
            <div className="gg-collect-card" key={item.title}>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </div>
          ))}
        </div>
        <p className="gg-area-note">
          Pokémon or other games in the boxes too?{" "}
          <Link to={SELL_HUB_PATH}>See who buys those</Link>.
        </p>
      </section>

      <section className="gg-collect-section">
        <h2>No idea how many cards that is?</h2>
        <div className="gg-bulk-tablewrap">
          <table className="gg-bulk-table">
            <caption>A quick guide, for cards without sleeves. All approximate.</caption>
            <thead>
              <tr>
                <th scope="col">Cards</th>
                <th scope="col">Weight</th>
                <th scope="col">Length of the rows</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">1,000</th>
                <td>4 lb</td>
                <td>About 1 foot</td>
              </tr>
              <tr>
                <th scope="row">5,000</th>
                <td>20 lb</td>
                <td>About 5 feet</td>
              </tr>
              <tr>
                <th scope="row">20,000</th>
                <td>80 lb</td>
                <td>About 20 feet</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="gg-area-note">
          Or use the <Link to={BULK_CALCULATOR_PATH}>bulk card calculator</Link>: put in a weight and it
          gives you a count.
        </p>
      </section>

      <section className="gg-collect-section">
        <h2>What changes the price of bulk</h2>
        <div className="gg-collect-grid gg-collect-grid--2">
          <div className="gg-collect-card">
            <h3>Worth more</h3>
            <p>
              Cards nobody has picked through. Rares and mythics still in with the commons. Older
              cards, foils, and a wide mix of sets instead of hundreds of the same few.
            </p>
          </div>
          <div className="gg-collect-card">
            <h3>Worth less</h3>
            <p>
              Boxes someone has already pulled the good cards from. Mostly basic lands, tokens and ad
              cards. Damp, mold or smoke. A long way to ship for a small number of cards.
            </p>
          </div>
        </div>
        <p className="gg-area-note">
          For real numbers, see{" "}
          <Link to={guidePath("how-much-are-bulk-magic-cards-worth")}>what bulk Magic cards are worth</Link>.
          Singles are priced separately: <Link to="/sell-my-collection#how-we-price">how we price singles</Link>.
        </p>
      </section>

      <section className="gg-collect-section">
        <h2>Ask us before you ship</h2>
        <p className="gg-collect-lead">
          Bulk is heavy and cheap, which makes it the one kind of card where postage can eat the whole
          sale. Two things save people the most money: checking the shipping cost before packing
          anything, and not using Media Mail, which doesn&rsquo;t allow trading cards.
        </p>
        <p className="gg-collect-lead">
          Near {HUB_CITY}? <Link to={ST_LOUIS_PATH}>Meet up with us</Link> and skip postage altogether.
          Further out, here&rsquo;s{" "}
          <Link to={guidePath("how-to-ship-bulk-magic-cards")}>how to ship bulk without losing money on it</Link>.
        </p>
      </section>

      <TrustSection showRates={false} />

      <SellerReviewsSection />

      <div id="areas">
        <TravelAreasSection />
      </div>

      <section className="gg-collect-section">
        <h2>Guides for selling bulk</h2>
        <ul className="gg-guide-links">
          {bulkGuides().map((guide) => (
            <li key={guide.slug}>
              <Link to={guidePath(guide.slug)}>{guide.heading}</Link>
              <span>{guide.summary}</span>
            </li>
          ))}
        </ul>
      </section>

      <FaqSection items={FAQ_ITEMS} />
      <p className="gg-collect-contact">
        Rather email? Write to <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> and attach your
        photos.
      </p>

      <SellCtaSection
        heading="Ready to clear out the boxes?"
        text="A rough count and a few photos is all we need to start."
        primary={{ label: CTA_LABEL, href: "#quick-quote" }}
        buttonLabel="List cards one by one"
      />

      <StickySellCta label={CTA_LABEL} to="#quick-quote" targetId="quick-quote" />
    </div>
  );
}
