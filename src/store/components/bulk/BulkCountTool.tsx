import { useState } from "react";
import { Link } from "../../lib/router";
import {
  bulkQuotePath,
  cardsFromBoxes,
  cardsFromInches,
  cardsFromPounds,
  packedPounds,
  parseCardCount,
  roundCount,
  shippingBoxes,
  type CountMethod,
} from "../../lib/bulkBuying";

// "About how many cards do I have?" without counting them: by weight, by
// length of the rows, by how many storage boxes, or a count already known.

const METHODS: { key: CountMethod; label: string }[] = [
  { key: "weight", label: "Weigh them" },
  { key: "length", label: "Measure the rows" },
  { key: "boxes", label: "Count the boxes" },
  { key: "count", label: "I know roughly" },
];

const BOX_SIZES = [400, 800, 1000, 3000, 5000];

/** "20.5" → 20.5; blank or nonsense → 0. */
function num(input: string): number {
  const n = Number.parseFloat(input.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export default function BulkCountTool({ onCount }: { onCount: (cards: number) => void }) {
  const [method, setMethod] = useState<CountMethod>("weight");
  const [pounds, setPounds] = useState("");
  const [inches, setInches] = useState("");
  const [boxes, setBoxes] = useState("");
  const [capacity, setCapacity] = useState("5000");
  const [full, setFull] = useState("100");
  const [typed, setTyped] = useState("");

  function countFor(m: CountMethod, v: { pounds: string; inches: string; boxes: string; capacity: string; full: string; typed: string }) {
    if (m === "weight") return cardsFromPounds(num(v.pounds));
    if (m === "length") return cardsFromInches(num(v.inches));
    if (m === "boxes") return cardsFromBoxes(num(v.boxes), num(v.capacity), num(v.full));
    return parseCardCount(v.typed) ?? 0;
  }

  const values = { pounds, inches, boxes, capacity, full, typed };
  const cards = roundCount(countFor(method, values));

  /** Sets one input and reports the new count. */
  function update(patch: Partial<typeof values>, m: CountMethod = method) {
    if (patch.pounds !== undefined) setPounds(patch.pounds);
    if (patch.inches !== undefined) setInches(patch.inches);
    if (patch.boxes !== undefined) setBoxes(patch.boxes);
    if (patch.capacity !== undefined) setCapacity(patch.capacity);
    if (patch.full !== undefined) setFull(patch.full);
    if (patch.typed !== undefined) setTyped(patch.typed);
    if (m !== method) setMethod(m);
    onCount(roundCount(countFor(m, { ...values, ...patch })));
  }

  const poundsToShip = packedPounds(cards);
  const boxCount = shippingBoxes(cards);

  return (
    <div className="gg-bulkcalc">
      <fieldset className="gg-qq__group">
        <legend>How do you want to estimate it?</legend>
        <div className="gg-qq__chips">
          {METHODS.map((m) => (
            <label key={m.key} className={method === m.key ? "gg-qq__chip gg-qq__chip--on" : "gg-qq__chip"}>
              <input type="radio" name="bulk-method" checked={method === m.key} onChange={() => update({}, m.key)} />
              {m.label}
            </label>
          ))}
        </div>
      </fieldset>

      {method === "weight" && (
        <div className="gg-field">
          <label htmlFor="bulk-pounds">Weight of the cards, in pounds</label>
          <input id="bulk-pounds" inputMode="decimal" autoComplete="off" placeholder="e.g. 40" value={pounds} onChange={(e) => update({ pounds: e.target.value })} />
          <p className="gg-card-meta">On a bathroom scale: weigh yourself holding the box, then without it, and subtract.</p>
        </div>
      )}
      {method === "length" && (
        <div className="gg-field">
          <label htmlFor="bulk-inches">Total length of all the rows, in inches</label>
          <input id="bulk-inches" inputMode="decimal" autoComplete="off" placeholder="e.g. 60" value={inches} onChange={(e) => update({ inches: e.target.value })} />
          <p className="gg-card-meta">Push each row together snugly, without sleeves, and add the lengths up.</p>
        </div>
      )}
      {method === "boxes" && (
        <div className="gg-form-grid">
          <div className="gg-field">
            <label htmlFor="bulk-boxes">How many boxes?</label>
            <input id="bulk-boxes" inputMode="numeric" autoComplete="off" placeholder="e.g. 4" value={boxes} onChange={(e) => update({ boxes: e.target.value })} />
          </div>
          <div className="gg-field">
            <label htmlFor="bulk-capacity">Box size</label>
            <select id="bulk-capacity" value={capacity} onChange={(e) => update({ capacity: e.target.value })}>
              {BOX_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString("en-US")}-count
                </option>
              ))}
            </select>
          </div>
          <div className="gg-field">
            <label htmlFor="bulk-full">How full?</label>
            <select id="bulk-full" value={full} onChange={(e) => update({ full: e.target.value })}>
              <option value="100">Full</option>
              <option value="75">About three quarters</option>
              <option value="50">About half</option>
              <option value="25">About a quarter</option>
            </select>
          </div>
        </div>
      )}
      {method === "count" && (
        <div className="gg-field">
          <label htmlFor="bulk-typed">Roughly how many cards?</label>
          <input id="bulk-typed" inputMode="numeric" autoComplete="off" placeholder="e.g. 12,000" value={typed} onChange={(e) => update({ typed: e.target.value })} />
        </div>
      )}

      <div className="gg-bulkcalc__result" aria-live="polite">
        {cards > 0 ? (
          <>
            <p className="gg-bulkcalc__count">
              About <strong>{cards.toLocaleString("en-US")}</strong> cards
            </p>
            <p className="gg-card-meta">
              Boxed up to ship, that&rsquo;s around {poundsToShip.toLocaleString("en-US")} lb
              {boxCount > 1 ? ` across ${boxCount.toLocaleString("en-US")} boxes you can lift` : ""}.
            </p>
            <Link to={bulkQuotePath(cards)} className="gg-btn">
              Get an offer on these cards
            </Link>
          </>
        ) : (
          <p className="gg-card-meta">Enter a number above and we&rsquo;ll work it out.</p>
        )}
      </div>
    </div>
  );
}
