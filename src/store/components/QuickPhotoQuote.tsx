import { useEffect, useRef, useState } from "react";
import { OFFER_REPLY_HOURS } from "../lib/buyTerms";
import { CollectionPhotoUpload, MAX_PHOTO_BYTES } from "./sell/CollectionPhotoUpload";
import { submitSellForm, uploadSellPhoto } from "../lib/sellApi";
import { rememberClaim } from "../lib/guestClaims";
import {
  BULK_COLLECTION_TYPES,
  OVERALL_CONDITIONS,
  SORTED_STATES,
  collectionSizeFor,
  parseCardCount,
} from "../lib/bulkBuying";
import { parseDollarsToCents } from "../lib/sortingService";
import {
  SELL_COLLECTION_SIZE_OPTIONS,
  SELL_ERA_OPTIONS,
  emptyCollection,
  newLocalId,
  type SellContactInfo,
  type SellPhoto,
} from "../lib/sellTypes";
import { MAGIC_PARTNER_CONSENT_LABEL } from "../lib/partnerTypes";
import { useFormTracking } from "../lib/formTracking";

// "Get a free offer" for Magic sellers, in two short steps — the way most
// collection buyers quote now (seller research, 2026-09-25):
//   1. What you have: two taps (what kind of cards, roughly how many), then
//      Next. No personal details yet. Everything else — meet up or ship, a
//      note, and what only helps us price a big lot (age, sorted or not,
//      condition, asking price) — is folded away under "Add a note or more
//      detail". Form tracking (Dec 2026) showed people stopping right after
//      "About how many cards?" with Next still a screen away, behind two more
//      questions; now Next follows straight on.
//   2. Where to send the offer: name and email first, then what's optional —
//      a phone (only then: how to reach you), a ZIP when a meetup is possible,
//      and photos, with "no photos handy? send it anyway". Leading with a big
//      photo box made photos look required.
// It creates a normal Sell Your Cards submission through /api/sell/submit
// (tagged source = "quick_quote", with the collection's types and size in
// their own fields), so it lands in the admin Buying Leads queue and uses
// the same offer flow as the full /sell form. Sellers who want to list cards
// one by one still use /sell.

/** "What do you have?": the Buying Leads collection types, in sellers' words. */
const QUICK_QUOTE_TYPES: { value: string; label: string }[] = [
  { value: "individual_singles", label: "A few valuable cards" },
  { value: "binder_collection", label: "Binders or a collection" },
  { value: "commander_decks", label: "Commander or other decks" },
  { value: "bulk_cards", label: "Bulk commons & uncommons" },
  { value: "bulk_rares", label: "Bulk rares" },
  { value: "sealed_product", label: "Sealed product" },
  { value: "mixed_collection", label: "A mix / not sure" },
];

const isBulk = (t: { value: string }) => (BULK_COLLECTION_TYPES as readonly string[]).includes(t.value);

/** The same choices with the bulk ones leading, for the bulk page. */
const BULK_FIRST_TYPES = [
  ...QUICK_QUOTE_TYPES.filter(isBulk),
  ...QUICK_QUOTE_TYPES.filter((t) => !isBulk(t)),
];

const HANDOFFS: { value: SellContactInfo["transactionPreference"]; label: string }[] = [
  { value: "local", label: "Meet up in person" },
  { value: "ship", label: "Ship my cards" },
  { value: "either", label: "Either works" },
  { value: "not_sure", label: "Not sure yet" },
];

const ACCEPTED_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

type Handoff = SellContactInfo["transactionPreference"];

/** "…reply by text…" in the "What happens next" list. */
const CONTACT_PHRASE: Record<SellContactInfo["preferredContactMethod"], string> = {
  email: "by email",
  phone: "by phone",
  text: "by text",
};

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/** The size choice that's worth a follow-up: 12,000 and 120,000 are very different trips. */
const BIGGEST_SIZE = "10000_plus";

export default function QuickPhotoQuote({
  defaultHandoff = "not_sure",
  bulkFirst = false,
  defaultCards = null,
}: {
  defaultHandoff?: Handoff;
  /** List the bulk choices first (the bulk page). Nothing is ticked: commons and rares are priced very differently. */
  bulkFirst?: boolean;
  /** A rough count the seller already worked out (the bulk calculator). */
  defaultCards?: number | null;
}) {
  const [draftId] = useState(newLocalId);
  const [step, setStep] = useState<1 | 2>(1);
  const [types, setTypes] = useState<string[]>([]);
  const [size, setSize] = useState(() => (defaultCards ? collectionSizeFor(defaultCards) : ""));
  const [cardCount, setCardCount] = useState(() => (defaultCards ? defaultCards.toLocaleString("en-US") : ""));
  const [eras, setEras] = useState<string[]>([]);
  const [sortedState, setSortedState] = useState("");
  const [condition, setCondition] = useState("");
  const [valuable, setValuable] = useState("");
  const [askingPrice, setAskingPrice] = useState("");
  const [photos, setPhotos] = useState<SellPhoto[]>([]);
  const [description, setDescription] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [contactMethod, setContactMethod] = useState<SellContactInfo["preferredContactMethod"]>("email");
  const [zip, setZip] = useState("");
  const [handoff, setHandoff] = useState<Handoff>(defaultHandoff);
  const [agreed, setAgreed] = useState(false);
  const [partnerConsent, setPartnerConsent] = useState(false);
  const [hpRef, setHpRef] = useState(""); // honeypot
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [referenceNumber, setReferenceNumber] = useState<string | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef<HTMLHeadingElement>(null);
  const movedStep = useRef(false);
  // Where people stop (admin Overview → Seller forms). Photos that failed
  // to upload don't count as added.
  const tracking = useFormTracking("quick_quote", {
    step,
    photos: photos.filter((p) => p.status !== "error").length,
  });

  // How to reach them: what they picked, but only once they've given a phone.
  const reachBy: SellContactInfo["preferredContactMethod"] = phone.trim() ? contactMethod : "email";
  // Something picked on step 1: the line under Next says what's left.
  const picked = types.length > 0 || size !== "" || description.trim() !== "";

  /** Shows an error message, and records that this form showed it. */
  function fail(message: string) {
    setError(message);
    tracking.error(message);
  }

  // Moving between the steps puts focus (and a screen reader) on the new step.
  useEffect(() => {
    if (!movedStep.current) return;
    stepRef.current?.focus();
  }, [step]);

  function goTo(next: 1 | 2) {
    movedStep.current = true;
    setError(null);
    setStep(next);
  }

  function toggleType(value: string) {
    setTypes((current) => (current.includes(value) ? current.filter((t) => t !== value) : [...current, value]));
  }

  function pickSize(value: string) {
    setSize(value);
    // A count from the calculator no longer fits a different size.
    const count = parseCardCount(cardCount);
    if (count !== null && collectionSizeFor(count) !== value) setCardCount("");
  }

  function next(e: React.FormEvent) {
    e.preventDefault();
    if (types.length === 0 && !description.trim()) {
      return fail("Pick what kind of cards you have — “A mix / not sure” is fine.");
    }
    goTo(2);
  }

  // Free the photo previews' object URLs when the form goes away.
  const photosRef = useRef<SellPhoto[]>([]);
  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.previewUrl)), []);

  useEffect(() => {
    if (referenceNumber) doneRef.current?.focus();
  }, [referenceNumber]);

  function startUpload(photo: SellPhoto) {
    setPhotos((prev) => prev.map((p) => (p.localId === photo.localId ? { ...p, status: "uploading" } : p)));
    uploadSellPhoto(draftId, photo)
      .then((path) =>
        setPhotos((prev) =>
          prev.map((p) => (p.localId === photo.localId ? { ...p, status: "uploaded", uploadedPath: path } : p)),
        ),
      )
      .catch((err: unknown) =>
        setPhotos((prev) =>
          prev.map((p) =>
            p.localId === photo.localId
              ? { ...p, status: "error", errorMessage: err instanceof Error ? err.message : "Upload failed" }
              : p,
          ),
        ),
      );
  }

  function addPhotos(files: File[]) {
    const additions: SellPhoto[] = files.map((file) => {
      const problem = !ACCEPTED_PHOTO_TYPES.has(file.type)
        ? "Unsupported file type"
        : file.size > MAX_PHOTO_BYTES
          ? "File is larger than 15 MB"
          : null;
      return {
        localId: newLocalId(),
        file,
        previewUrl: URL.createObjectURL(file),
        status: problem ? "error" : "pending",
        errorMessage: problem ?? undefined,
        originalFilename: file.name,
        cardLocalId: null,
        side: null,
      };
    });
    setPhotos((prev) => [...prev, ...additions]);
    additions.filter((p) => p.status === "pending").forEach(startUpload);
  }

  function removePhoto(localId: string) {
    setPhotos((prev) => {
      const found = prev.find((p) => p.localId === localId);
      if (found) URL.revokeObjectURL(found.previewUrl);
      return prev.filter((p) => p.localId !== localId);
    });
  }

  function retryPhoto(localId: string) {
    const photo = photos.find((p) => p.localId === localId);
    if (photo) startUpload(photo);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    tracking.attempt();
    const uploaded = photos.filter((p) => p.status === "uploaded" && p.uploadedPath);
    if (types.length === 0 && !description.trim() && uploaded.length === 0) {
      return fail("Tell us what kind of cards you have, add a short note, or add a few photos.");
    }
    if (photos.some((p) => p.status === "uploading" || p.status === "pending")) {
      return fail("Your photos are still uploading — give it a moment and try again.");
    }
    if (!firstName.trim() || !lastName.trim() || !isValidEmail(email)) {
      return fail("Please enter your first name, last name and a valid email address.");
    }
    if (!agreed) return fail("Please confirm you own or are authorized to sell these items.");

    setSubmitting(true);
    try {
      const res = await submitSellForm({
        draftId,
        hp_ref: hpRef,
        contact: {
          firstName,
          lastName,
          email,
          phone,
          preferredContactMethod: reachBy,
          city: "",
          state: "",
          zip,
          transactionPreference: handoff,
        },
        collection: {
          ...emptyCollection(),
          collectionTypes: types,
          collectionSize: size,
          collectionEras: eras,
          valuableCardsNotes: valuable,
          notes: description,
          estimatedCardCount: parseCardCount(cardCount),
          sortedState: sortedState || null,
          overallCondition: condition || null,
          askingPriceCents: parseDollarsToCents(askingPrice),
        },
        cards: [],
        photos: uploaded.map((p) => ({ path: p.uploadedPath!, originalFilename: p.originalFilename })),
        agreedToTerms: agreed,
        source: "quick_quote",
        partnerConsent,
      });
      if (!res.ok) throw new Error(res.message);
      tracking.sent();
      if (res.claim) rememberClaim({ kind: "sell", id: res.claim.id, token: res.claim.token });
      photos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setPhotos([]);
      setReferenceNumber(res.referenceNumber ?? "");
    } catch (err) {
      fail(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (referenceNumber !== null) {
    return (
      <div className="gg-referral-done" ref={doneRef} tabIndex={-1} role="status">
        <h3>Thanks{firstName ? `, ${firstName}` : ""} — we got it!</h3>
        <p>What happens next:</p>
        <ol className="gg-referral-next">
          <li>We look over your photos and notes.</li>
          <li>
            Within {OFFER_REPLY_HOURS} hours, we reply {CONTACT_PHRASE[reachBy]} with an offer, or
            with a few questions if we need a closer look.
          </li>
          <li>If you accept, we set up shipping or a meetup — whichever works for you.</li>
        </ol>
        <p>We also emailed you a copy.</p>
        {referenceNumber && (
          <p className="gg-card-meta">
            Your reference number: <strong>{referenceNumber}</strong>
          </p>
        )}
      </div>
    );
  }

  // Step 2 recaps step 1: "Binders or a collection, 1,000–5,000 cards, plus your note".
  const picks = [
    ...QUICK_QUOTE_TYPES.filter((t) => types.includes(t.value)).map((t) => t.label),
    SELL_COLLECTION_SIZE_OPTIONS.find((o) => o.value === size)?.label,
    HANDOFFS.find((h) => h.value === handoff && h.value !== "not_sure")?.label,
  ].filter(Boolean);
  const note = description.trim();
  const shortNote = note.length > 60 ? `${note.slice(0, 57).trimEnd()}…` : note;
  const summary = picks.length > 0 ? `${picks.join(", ")}${note ? ", plus your note" : ""}` : `“${shortNote}”`;

  if (step === 1) {
    return (
      <form
        className="gg-referral-form gg-qq"
        onSubmit={next}
        noValidate
        aria-labelledby="qq-step-title"
        {...tracking.fieldEvents}
      >
        <p className="gg-qq__step">Step 1 of 2</p>
        <h3 id="qq-step-title" className="gg-qq__title" ref={stepRef} tabIndex={-1}>
          What are you selling?
        </h3>

        <fieldset className="gg-qq__group">
          <legend>What do you have? Pick any that fit.</legend>
          <div className="gg-qq__chips">
            {(bulkFirst ? BULK_FIRST_TYPES : QUICK_QUOTE_TYPES).map((t) => (
              <label key={t.value} className={types.includes(t.value) ? "gg-qq__chip gg-qq__chip--on" : "gg-qq__chip"}>
                <input type="checkbox" checked={types.includes(t.value)} onChange={() => toggleType(t.value)} />
                {t.label}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="gg-qq__group">
          <legend>About how many cards?</legend>
          <div className="gg-qq__chips">
            {SELL_COLLECTION_SIZE_OPTIONS.map((o) => (
              <label key={o.value} className={size === o.value ? "gg-qq__chip gg-qq__chip--on" : "gg-qq__chip"}>
                <input type="radio" name="qq-size" checked={size === o.value} onChange={() => pickSize(o.value)} />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>

        {(size === BIGGEST_SIZE || cardCount !== "") && (
          <div className="gg-field">
            <label htmlFor="qq-count">Roughly how many? (optional)</label>
            <input
              id="qq-count"
              inputMode="numeric"
              autoComplete="off"
              placeholder="e.g. 40,000"
              value={cardCount}
              onChange={(e) => setCardCount(e.target.value)}
            />
          </div>
        )}

        <details className="gg-qq__more">
          <summary>Add a note or more detail (optional)</summary>
          <div className="gg-qq__more-body">
            <div className="gg-field">
              <label htmlFor="qq-description">Anything we should know? (optional)</label>
              <textarea
                id="qq-description"
                rows={3}
                maxLength={4000}
                placeholder="e.g. Two binders from the 2000s, a box of bulk and a few Commander decks."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <fieldset className="gg-qq__group">
              <legend>Meet up or ship?</legend>
              <div className="gg-qq__chips">
                {HANDOFFS.map((h) => (
                  <label key={h.value} className={handoff === h.value ? "gg-qq__chip gg-qq__chip--on" : "gg-qq__chip"}>
                    <input type="radio" name="qq-handoff" checked={handoff === h.value} onChange={() => setHandoff(h.value)} />
                    {h.label}
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="gg-qq__group">
              <legend>How old are they, roughly?</legend>
              <div className="gg-qq__chips">
                {SELL_ERA_OPTIONS.map((o) => (
                  <label key={o.value} className={eras.includes(o.value) ? "gg-qq__chip gg-qq__chip--on" : "gg-qq__chip"}>
                    <input
                      type="checkbox"
                      checked={eras.includes(o.value)}
                      onChange={() =>
                        setEras((cur) => (cur.includes(o.value) ? cur.filter((v) => v !== o.value) : [...cur, o.value]))
                      }
                    />
                    {o.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="gg-qq__group">
              <legend>Are they sorted?</legend>
              <div className="gg-qq__chips">
                {SORTED_STATES.map((o) => (
                  <label key={o.value} className={sortedState === o.value ? "gg-qq__chip gg-qq__chip--on" : "gg-qq__chip"}>
                    <input
                      type="radio"
                      name="qq-sorted"
                      checked={sortedState === o.value}
                      onChange={() => setSortedState(o.value)}
                    />
                    {o.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="gg-qq__group">
              <legend>What shape are they in?</legend>
              <div className="gg-qq__chips">
                {OVERALL_CONDITIONS.map((o) => (
                  <label key={o.value} className={condition === o.value ? "gg-qq__chip gg-qq__chip--on" : "gg-qq__chip"}>
                    <input
                      type="radio"
                      name="qq-condition"
                      checked={condition === o.value}
                      onChange={() => setCondition(o.value)}
                    />
                    {o.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="gg-field">
              <label htmlFor="qq-valuable">Any cards you think are valuable?</label>
              <input
                id="qq-valuable"
                maxLength={2000}
                placeholder="e.g. a Sol Ring, some old dual lands"
                value={valuable}
                onChange={(e) => setValuable(e.target.value)}
              />
            </div>
            <div className="gg-field">
              <label htmlFor="qq-asking">Have a price in mind? ($)</label>
              <input
                id="qq-asking"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Leave blank if you don't"
                value={askingPrice}
                onChange={(e) => setAskingPrice(e.target.value)}
              />
            </div>
          </div>
        </details>

        {error && (
          <p className="gg-alert gg-alert-error" role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="gg-btn">
          Next: where to send your offer
        </button>
        <p className="gg-referral-assure" aria-live="polite">
          {picked
            ? "That’s all we need to start. The last step takes about a minute — photos are optional."
            : "Free, with no obligation to sell. No account needed."}
        </p>
      </form>
    );
  }

  return (
    <form
      className="gg-referral-form gg-qq"
      onSubmit={submit}
      noValidate
      aria-labelledby="qq-step-title"
      {...tracking.fieldEvents}
    >
      <p className="gg-qq__step">Step 2 of 2</p>
      <h3 id="qq-step-title" className="gg-qq__title" ref={stepRef} tabIndex={-1}>
        Where should we send your offer?
      </h3>
      <p className="gg-qq__summary">
        <span className="gg-qq__summary-text">{summary}</span>{" "}
        <button type="button" className="gg-linklike gg-qq__edit" onClick={() => goTo(1)}>
          Change
        </button>
      </p>

      <div className="gg-form-grid">
        <div className="gg-field">
          <label htmlFor="qq-first">First name</label>
          <input id="qq-first" autoComplete="given-name" required value={firstName} onChange={(e) => setFirstName(e.target.value)} />
        </div>
        <div className="gg-field">
          <label htmlFor="qq-last">Last name</label>
          <input id="qq-last" autoComplete="family-name" required value={lastName} onChange={(e) => setLastName(e.target.value)} />
        </div>
      </div>
      <div className="gg-field">
        <label htmlFor="qq-email">Email</label>
        <input id="qq-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="gg-field">
        <label htmlFor="qq-phone">Phone (optional — if you&rsquo;d rather talk or text)</label>
        <input id="qq-phone" type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </div>

      {phone.trim() !== "" && (
        <fieldset className="gg-sellcheckgroup">
          <legend>Best way to reach you</legend>
          <div className="gg-sellcheckgroup__grid">
            {(
              [
                ["email", "Email"],
                ["phone", "Phone call"],
                ["text", "Text"],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="gg-check">
                <input
                  type="radio"
                  name="qq-contact-method"
                  checked={contactMethod === value}
                  onChange={() => setContactMethod(value)}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {handoff !== "ship" && (
        <div className="gg-field">
          <label htmlFor="qq-zip">ZIP code (optional — helps plan a meetup)</label>
          <input
            id="qq-zip"
            autoComplete="postal-code"
            inputMode="numeric"
            value={zip}
            onChange={(e) => setZip(e.target.value)}
          />
        </div>
      )}

      <div className="gg-field">
        <span className="gg-referral-label">Photos of your cards (optional, for a faster offer)</span>
        <CollectionPhotoUpload
          photos={photos}
          onFilesSelected={addPhotos}
          onRemove={removePhoto}
          onRetry={retryPhoto}
        />
        <p className="gg-card-meta">
          Binder pages, the tops of boxes, and close-ups of anything you think is valuable all help. No
          photos handy? Send it anyway — we&rsquo;ll ask if we need a closer look.
        </p>
      </div>

      {/* Honeypot — hidden from people and screen readers. */}
      <div className="gg-referral-hp" aria-hidden="true">
        <label htmlFor="qq-ref">Reference</label>
        <input id="qq-ref" tabIndex={-1} autoComplete="off" value={hpRef} onChange={(e) => setHpRef(e.target.value)} />
      </div>

      <label className="gg-check gg-referral-consent">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>
          I confirm that I own these items or am authorized to sell them, and I understand that
          submitting this form does not guarantee an offer or purchase.
        </span>
      </label>

      <label className="gg-check gg-referral-consent gg-referral-consent--optional">
        <input type="checkbox" checked={partnerConsent} onChange={(e) => setPartnerConsent(e.target.checked)} />
        <span>{MAGIC_PARTNER_CONSENT_LABEL}</span>
      </label>

      {error && (
        <p className="gg-alert gg-alert-error" role="alert">
          {error}
        </p>
      )}

      <p className="gg-referral-assure">
        Free, with no obligation to sell. Your details stay with us unless you tick the optional box
        above.
      </p>

      <div className="gg-qq__actions">
        <button type="submit" className="gg-btn" disabled={submitting}>
          {submitting ? "Sending…" : "Get my free offer"}
        </button>
        <button type="button" className="gg-linklike" onClick={() => goTo(1)} disabled={submitting}>
          Back
        </button>
      </div>
    </form>
  );
}
