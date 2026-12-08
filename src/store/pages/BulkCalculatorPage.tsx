import { useState } from "react";
import { Link } from "../lib/router";
import { useSEO } from "../lib/useSEO";
import { BULK_CALCULATOR_PATH, BULK_PATH } from "../lib/bulkBuying";
import { useBulkRates } from "../lib/bulkRatesApi";
import BulkCountTool from "../components/bulk/BulkCountTool";
import BulkValueEstimate from "../components/bulk/BulkValueEstimate";
import PostageCheck from "../components/bulk/PostageCheck";
import { FaqSection } from "../components/SellLandingSections";
import { guidePath } from "../../seo/guides";
import { ORGANIZATION_ID, absoluteUrl, breadcrumbJsonLd, faqJsonLd } from "../../seo/site";

// /mtg-bulk-calculator — a free tool worth linking to: how many cards are in
// the box, what they'd weigh to ship, and whether mailing them makes sense.
// People search "how many magic cards in a pound" and "how much do 1000 magic
// cards weigh"; the answers are in the page itself, so it works without
// JavaScript too.

const FAQ_ITEMS: { question: string; answer: string }[] = [
  {
    question: "How much do 1,000 Magic cards weigh?",
    answer:
      "About 4 pounds (1.8 kg) without sleeves. A single card weighs about 1.8 grams. Boxes and padding add roughly another 10% when you ship them.",
  },
  {
    question: "How many Magic cards are in a pound?",
    answer: "About 250 unsleeved cards. Sleeves add a lot of weight, so take cards out of them before weighing.",
  },
  {
    question: "How many Magic cards fit in an inch?",
    answer: "About 80 unsleeved cards, pushed together snugly. A foot-long row is close to 1,000 cards.",
  },
  {
    question: "Can I ship Magic cards by Media Mail?",
    answer:
      "No. Media Mail is for books, recordings and similar media, and trading cards don't qualify. USPS can open the box and charge the difference. Use Ground Advantage, Priority Mail or UPS Ground.",
  },
];

const JSON_LD = [
  breadcrumbJsonLd([
    { name: "Sell bulk MTG cards", path: BULK_PATH },
    { name: "Bulk calculator", path: BULK_CALCULATOR_PATH },
  ]),
  {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "MTG bulk calculator",
    url: absoluteUrl(BULK_CALCULATOR_PATH),
    applicationCategory: "UtilitiesApplication",
    operatingSystem: "Any",
    isAccessibleForFree: true,
    provider: { "@id": ORGANIZATION_ID },
    description:
      "Estimate how many Magic: The Gathering cards you have from their weight, length or storage boxes, and check whether they're worth shipping.",
  },
  faqJsonLd(FAQ_ITEMS),
];

export default function BulkCalculatorPage() {
  const [cards, setCards] = useState(0);
  const rates = useBulkRates();
  useSEO({
    title: "MTG Bulk Calculator: How Many Magic Cards Do I Have? | Geega Games",
    description:
      "Find out how many Magic cards you have without counting them: by weight, row length or box. Then see what they'd weigh to ship and whether it's worth mailing them.",
    path: BULK_CALCULATOR_PATH,
    jsonLd: JSON_LD,
  });

  return (
    <div className="gg-page">
      <nav className="gg-breadcrumbs" aria-label="Breadcrumb">
        <Link to={BULK_PATH}>Sell bulk cards</Link> <span aria-hidden="true">/</span> <span>Calculator</span>
      </nav>

      <section className="gg-collect-hero gg-bulk-hero">
        <h1>MTG bulk calculator</h1>
        <p className="gg-collect-hero-sub">
          How many Magic cards are in that box? Weigh it and find out, without counting a single one.
        </p>
      </section>

      <section className="gg-collect-section">
        <h2>How many cards do I have?</h2>
        <div className="gg-referral-card">
          <BulkCountTool onCount={setCards} />
        </div>
      </section>

      <BulkValueEstimate rates={rates} />

      <section className="gg-collect-section">
        <h2>Is it worth shipping them?</h2>
        <p className="gg-collect-lead">
          Got a per-thousand price from any buyer? Put it in with the postage you were quoted.
        </p>
        <div className="gg-referral-card">
          <PostageCheck cards={cards} />
        </div>
        <p className="gg-area-note">
          More on this: <Link to={guidePath("how-to-ship-bulk-magic-cards")}>how to ship bulk Magic cards</Link>.
        </p>
      </section>

      <section className="gg-collect-section">
        <h2>The numbers behind it</h2>
        <div className="gg-bulk-tablewrap">
          <table className="gg-bulk-table">
            <caption>Unsleeved cards. Everything here is approximate.</caption>
            <thead>
              <tr>
                <th scope="col">Cards</th>
                <th scope="col">Weight</th>
                <th scope="col">Packed to ship</th>
                <th scope="col">Row length</th>
              </tr>
            </thead>
            <tbody>
              {[
                ["500", "2 lb", "2 lb", "6 in"],
                ["1,000", "4 lb", "4 lb", "1 ft"],
                ["3,000", "12 lb", "13 lb", "3 ft"],
                ["5,000", "20 lb", "22 lb", "5 ft"],
                ["10,000", "40 lb", "44 lb", "10 ft"],
                ["50,000", "200 lb", "220 lb", "52 ft"],
              ].map(([count, ...rest]) => (
                <tr key={count}>
                  <th scope="row">{count}</th>
                  {rest.map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="gg-collect-lead">
          One card weighs about 1.8 grams and is about 0.3 mm thick, which works out to roughly 250 to
          the pound and 80 to the inch. Storage boxes are sold by how many cards they hold, so a full
          one is the easiest count of all.
        </p>
      </section>

      <FaqSection items={FAQ_ITEMS} />

      <section className="gg-collect-cta">
        <h2>Want them gone?</h2>
        <p>We buy bulk Magic cards, sorted or not. Send a rough count and a few photos for a free offer.</p>
        <Link to={BULK_PATH} className="gg-btn">
          Sell bulk Magic cards
        </Link>
      </section>
    </div>
  );
}
