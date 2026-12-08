import { Link } from "../lib/router";
import { OFFER_REPLY_HOURS } from "../lib/buyTerms";
import { BULK_CALCULATOR_PATH, BULK_PATH } from "../lib/bulkBuying";
import { REFERRAL_PARTNERS_PATH } from "../lib/partnerTypes";
import { guidePath } from "../../seo/guides";
import { ST_LOUIS_PATH } from "../../seo/sellAreas";
import { HUB_CITY, MAX_DRIVE_HOURS } from "../../seo/site";

// Guide bodies about selling bulk and big lots (registered in GuidePages.tsx,
// metadata in src/seo/guides.ts). Same rules as the other guides: every claim
// checkable, anything that can change is dated, and no bulk rate of our own
// until the owner publishes one. The price range in BulkWorthGuide is other
// buyers' posted rates, checked 2026-12-08: recheck it when `updated` is bumped.

export function BulkWorthGuide() {
  return (
    <>
      <p>
        <strong>The short answer:</strong> ordinary commons and uncommons sell to buyers for a few
        dollars per thousand. When we checked buyers&rsquo; posted prices in December 2026, they ran from
        about $1 to $10 per 1,000 cards, and most were between $2 and $8.
      </p>
      <p>
        That surprises people who remember what they paid for the packs. It also means the real question
        usually isn&rsquo;t &ldquo;what does bulk pay?&rdquo; It&rsquo;s &ldquo;is this actually all
        bulk?&rdquo;
      </p>

      <h2>What that comes to</h2>
      <div className="gg-bulk-tablewrap">
        <table className="gg-bulk-table">
          <caption>Plain commons and uncommons, before any postage.</caption>
          <thead>
            <tr>
              <th scope="col">Cards</th>
              <th scope="col">At $2 per 1,000</th>
              <th scope="col">At $5</th>
              <th scope="col">At $8</th>
            </tr>
          </thead>
          <tbody>
            <tr><th scope="row">1,000</th><td>$2</td><td>$5</td><td>$8</td></tr>
            <tr><th scope="row">5,000</th><td>$10</td><td>$25</td><td>$40</td></tr>
            <tr><th scope="row">20,000</th><td>$40</td><td>$100</td><td>$160</td></tr>
            <tr><th scope="row">50,000</th><td>$100</td><td>$250</td><td>$400</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        Not sure how many you have? The <Link to={BULK_CALCULATOR_PATH}>bulk calculator</Link> works it out
        from the weight of the box.
      </p>

      <h2>Read the small print on a posted rate</h2>
      <p>The highest number isn&rsquo;t always the best offer. Check four things:</p>
      <ul>
        <li>
          <strong>Who pays postage?</strong> Usually you. On 5,000 cards, which weigh over 20 pounds
          packed, postage can be more than the cards bring.
        </li>
        <li>
          <strong>Does it have to be sorted?</strong> Some buyers only take bulk separated by rarity, or
          pay their lowest rate for a mix.
        </li>
        <li>
          <strong>What condition?</strong> Many posted rates are for near-mint English cards only.
        </li>
        <li>
          <strong>What&rsquo;s left out?</strong> Basic lands, tokens, ad cards and some sets are often
          paid less or refused.
        </li>
      </ul>

      <h2>What lifts a box above bulk</h2>
      <p>
        Two boxes can weigh the same and be worth very different amounts. A buyer will pay more for a box
        with:
      </p>
      <ul>
        <li><strong>The rares still in it.</strong> Look for gold and orange-red set symbols.</li>
        <li>
          <strong>Nothing picked out.</strong> A collection straight from someone&rsquo;s closet is worth
          more than one a friend has already &ldquo;had a quick look through.&rdquo;
        </li>
        <li><strong>Age.</strong> Cards with the old frame, or with no set symbol, are always worth checking.</li>
        <li>
          <strong>Commander staples at low rarity.</strong> Some commons and uncommons sell for several
          dollars each because every deck wants one.
        </li>
        <li><strong>Variety.</strong> A mix of sets beats four hundred copies of the same ten cards.</li>
      </ul>
      <p>
        Our <Link to={guidePath("how-much-is-my-mtg-collection-worth")}>guide to valuing a collection</Link>{" "}
        shows how to spot these in a few minutes.
      </p>

      <h2>So is it worth selling?</h2>
      <p>
        If you&rsquo;ve got under a thousand plain commons, honestly, give them to a kid who&rsquo;s learning
        to play. The money won&rsquo;t cover your time. From several thousand up, or if the box hasn&rsquo;t
        been picked through, it&rsquo;s worth getting an offer, because the good cards you don&rsquo;t know
        about are where the value is.
      </p>
      <p>
        We don&rsquo;t post one flat bulk price, for exactly that reason.{" "}
        <Link to={BULK_PATH}>Send us a few photos</Link> and we&rsquo;ll make an offer on what you actually
        have, within {OFFER_REPLY_HOURS} hours.
      </p>
    </>
  );
}

export function ShipBulkGuide() {
  return (
    <>
      <p>
        Singles are easy to mail. Bulk isn&rsquo;t: it&rsquo;s some of the heaviest, cheapest stuff you can
        put in a box, so postage can quietly swallow the sale. Work out the shipping cost <em>before</em>{" "}
        you pack, and half the time you&rsquo;ll change your plan.
      </p>

      <h2>First, should you ship it at all?</h2>
      <p>Four steps, about five minutes:</p>
      <ol>
        <li>
          <strong>Weigh it.</strong> 1,000 cards is about 4 pounds. Add 10% for boxes and padding. (
          <Link to={BULK_CALCULATOR_PATH}>The calculator</Link> does this for you.)
        </li>
        <li>
          <strong>Get a postage quote.</strong> Put the weight, box size and both ZIP codes into the USPS and
          UPS sites. Online prices are usually lower than the counter.
        </li>
        <li>
          <strong>Get the offer in writing.</strong> Ask for the total, not just the rate per thousand.
        </li>
        <li><strong>Subtract.</strong> If postage is more than half the offer, don&rsquo;t mail it.</li>
      </ol>
      <p>
        An example: 5,000 commons at $5 per thousand is a $25 offer, for a box that weighs about 22 pounds.
        If the postage quote is $20, you&rsquo;d be packing and hauling 22 pounds of cards to make $5.
      </p>

      <h2>Don&rsquo;t use Media Mail</h2>
      <p>
        It&rsquo;s the cheapest rate, so people try it. Trading cards don&rsquo;t qualify: Media Mail is for
        books, recordings and similar media. USPS can open the box to check, and then charge you or the
        buyer the difference. A buyer who has to pay extra to collect your box won&rsquo;t be happy.
      </p>

      <h2>What to use instead</h2>
      <ul>
        <li>
          <strong>Ground Advantage or UPS Ground</strong> for most boxes. Compare both: past about ten pounds
          either one can be cheaper depending on distance.
        </li>
        <li>
          <strong>USPS Flat Rate</strong> is worth pricing for small, heavy lots. The price doesn&rsquo;t change
          with weight, up to 70 pounds, and cards are dense.
        </li>
      </ul>
      <p>
        USPS won&rsquo;t take a box over 70 pounds, and you won&rsquo;t want to lift one. Keep each box to
        about 40 pounds, or 9,000 cards.
      </p>

      <h2>Packing it so it arrives flat</h2>
      <ol>
        <li><strong>Pull out anything valuable</strong> and ship it separately, sleeved and insured.</li>
        <li>
          <strong>Fill card boxes right up.</strong> Cards that can slide get bent corners. Top up a
          half-empty row with paper.
        </li>
        <li><strong>No rubber bands.</strong> They dent the edges of every card they touch.</li>
        <li><strong>Bag each box</strong> in plastic in case the carton gets wet.</li>
        <li>
          <strong>Use a new, double-walled carton.</strong> An old one will split under this weight. Tape every
          seam twice.
        </li>
        <li><strong>Take photos</strong> of the contents and the sealed carton before it leaves.</li>
      </ol>

      <h2>Ask the buyer these before you seal it</h2>
      <ul>
        <li>Do you pay for, or reimburse, postage?</li>
        <li>If your offer changes when you see the cards, will you tell me which cards and why?</li>
        <li>If I say no, who pays to send them back?</li>
        <li>How and when will I be paid?</li>
      </ul>

      <h2>Or skip the box</h2>
      <p>
        If you&rsquo;re within about {MAX_DRIVE_HOURS} hours of {HUB_CITY}, a big lot may be worth us driving
        to you, and <Link to={ST_LOUIS_PATH}>around {HUB_CITY}</Link> we&rsquo;ll meet you for a small one.
        Anywhere else, <Link to={BULK_PATH}>send photos first</Link>. If mailing it doesn&rsquo;t make sense,
        we&rsquo;ll say so.
      </p>
    </>
  );
}

export function SortFirstGuide() {
  return (
    <>
      <p>
        <strong>Usually, no.</strong> If you&rsquo;re selling everything to one buyer, sorting thousands of
        cards by set or color rarely earns back the time. What does pay is twenty minutes spent pulling out
        the cards that aren&rsquo;t bulk.
      </p>

      <h2>Work out what sorting pays you per hour</h2>
      <p>
        Take the extra a buyer would pay per thousand for sorted cards, and multiply by how many thousand
        you can sort in an hour. Say a buyer pays $3 more per thousand sorted by rarity, and you can get
        through a thousand an hour. You&rsquo;re working for <strong>$3 an hour</strong>. For 20,000 cards,
        that&rsquo;s twenty hours for $60.
      </p>
      <p>If a buyer doesn&rsquo;t pay extra for sorting, as we don&rsquo;t, the answer is zero.</p>

      <h2>The 20-minute sort that&rsquo;s worth doing</h2>
      <p>Flip through and make four piles. Don&rsquo;t look anything up yet.</p>
      <ol>
        <li>
          <strong>Old.</strong> Anything with the old-style frame, or with no symbol on the right under the
          picture.
        </li>
        <li><strong>Gold or orange-red.</strong> Any card whose set symbol is one of those colors.</li>
        <li><strong>Shiny or odd.</strong> Foils, unusual art or borders, other languages, signatures.</li>
        <li><strong>Already protected.</strong> If someone once put it in a sleeve or a hard case, there was a reason.</li>
      </ol>
      <p>
        Everything else is bulk. Put it back in the box. With a few hundred cards you&rsquo;ll see them all;
        with tens of thousands, do a few handfuls from each box so you know which ones deserve a longer look.
      </p>

      <h2>When sorting does make sense</h2>
      <ul>
        <li>
          <strong>You&rsquo;re mailing it to a bulk buyer with rules.</strong> Some only take cards separated by
          rarity, with lands and tokens removed. Read their page first.
        </li>
        <li>
          <strong>You&rsquo;re selling the good cards yourself.</strong> You&rsquo;ll need to find them anyway.
        </li>
        <li>
          <strong>You&rsquo;re keeping the collection.</strong> Then it&rsquo;s for you, not for a buyer. We also{" "}
          <Link to="/collection-sorting">sort collections as a service</Link>.
        </li>
      </ul>

      <h2>Things people do that don&rsquo;t help</h2>
      <ul>
        <li>
          <strong>Alphabetizing.</strong> It takes the longest and adds nothing. Some bulk buyers turn away
          alphabetized cards.
        </li>
        <li><strong>Sleeving commons.</strong> The sleeves cost more than the cards.</li>
        <li><strong>Scanning every card with an app.</strong> Fine for a binder, misery for a long box.</li>
        <li>
          <strong>Letting a friend take a few &ldquo;for helping.&rdquo;</strong> They&rsquo;ll take the few that
          mattered.
        </li>
      </ul>

      <p>
        However it&rsquo;s stored now is fine by us. <Link to={BULK_PATH}>Tell us roughly what you have</Link> and
        get an offer on all of it, sorted or not.
      </p>
    </>
  );
}

export function StorageUnitGuide() {
  return (
    <>
      <p>
        You bought a storage unit, or you&rsquo;re running an estate sale or a house cleanout, and there are
        boxes of Magic: The Gathering cards. It might be $20 of common cards. It might be the best thing in the
        building. Here&rsquo;s how to tell, and how not to lose the value by accident.
      </p>

      <h2>The rule that matters most: keep it together</h2>
      <p>
        In almost every collection, a small number of cards hold most of the money. If one helpful collector
        picks out twenty cards for $50, what&rsquo;s left can be worth a few dollars per thousand. So:
      </p>
      <ul>
        <li>Don&rsquo;t sell any of it until someone has looked at all of it.</li>
        <li>Don&rsquo;t put a box on a table at a sale for people to dig through.</li>
        <li>Don&rsquo;t throw out loose cards, empty-looking tins or old sealed packs.</li>
        <li>Be wary of anyone who wants to buy &ldquo;just the binder.&rdquo;</li>
      </ul>

      <h2>A ten-minute check</h2>
      <p><strong>Good signs:</strong></p>
      <ul>
        <li>Binders with cards in pockets, or cards in sleeves and hard plastic cases</li>
        <li>Copyright years from 1993 to 2003 along the bottom edge, or no year at all</li>
        <li>Cards with no symbol on the right, just below the picture</li>
        <li>Sealed packs, boxes or decks, of any age</li>
        <li>Boxes of 100-card decks (that&rsquo;s Commander, the most popular way to play)</li>
      </ul>
      <p><strong>Probably bulk:</strong></p>
      <ul>
        <li>Store-bought &ldquo;1,000 cards&rdquo; lots, especially with a barcode on the box</li>
        <li>Hundreds of basic lands: Plains, Island, Swamp, Mountain, Forest</li>
        <li>Neat rows of cards with black or silver symbols only: someone has already taken the rest</li>
      </ul>
      <p>
        Then smell it. Damp, mold and smoke lower the value a lot, and one wet box can ruin the dry ones beside
        it. Move it somewhere dry today.
      </p>

      <h2>Five photos that get you a real offer</h2>
      <ol>
        <li>Everything together, so the size is clear</li>
        <li>Each box open, from above</li>
        <li>Three or four binder pages</li>
        <li>Anything old, shiny, sealed or in a hard case, up close</li>
        <li>Any damage</li>
      </ol>
      <p>You don&rsquo;t need to know a single card name. That&rsquo;s the buyer&rsquo;s job.</p>

      <h2>Make sure it&rsquo;s yours to sell</h2>
      <p>
        For a unit, keep your auction receipt, and follow the facility&rsquo;s rules on returning personal papers
        and photos. For an estate, the executor or whoever has authority should agree to the sale. If cards
        turn up with someone&rsquo;s name or a deck registration sheet, set that aside too. We ask every seller
        to confirm they own the cards or are allowed to sell them.
      </p>

      <h2>If you run the sale</h2>
      <p>
        Get an outside offer <em>before</em> sale day. It gives you a floor: if nobody at the sale beats it,
        you still have a buyer, and your client can see it was handled properly. Estate sale companies,
        cleanout crews, attorneys and realtors who send us collections can join our{" "}
        <Link to={REFERRAL_PARTNERS_PATH}>referral partner program</Link>, which pays a referral fee when we buy.
      </p>

      <h2>Selling it</h2>
      <p>
        A big mixed lot is the hardest kind to sell piece by piece and the easiest to sell whole. We buy them
        whole, unsorted, and for large collections we&rsquo;ll drive up to about {MAX_DRIVE_HOURS} hours from{" "}
        {HUB_CITY}. <Link to={BULK_PATH}>Send us the photos</Link> and you&rsquo;ll hear back within{" "}
        {OFFER_REPLY_HOURS} hours. If it was a relative&rsquo;s collection, start with our{" "}
        <Link to={guidePath("inherited-magic-card-collection")}>guide to inherited collections</Link> instead.
      </p>
    </>
  );
}
