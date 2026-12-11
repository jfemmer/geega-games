import { useEffect, useRef, useState } from "react";
import { CollectionPhotoUpload } from "./sell/CollectionPhotoUpload";
import { newLocalId } from "../lib/sellTypes";
import { useCollectionPhotos } from "../lib/useCollectionPhotos";
import {
  REFERRAL_CATEGORIES,
  REFERRAL_CONTACT_METHODS,
  REFERRAL_HANDOFF_OPTIONS,
  REFERRAL_MAX_DESCRIPTION,
  REFERRAL_SIZE_OPTIONS,
  referralPhotoTips,
  type ReferralCategory,
  type ReferralContactMethod,
} from "../lib/referralTypes";
import { HEARD_ABOUT_OPTIONS } from "../lib/attribution";
import { getAttribution } from "../lib/attributionStore";
import { useFormTracking } from "../lib/formTracking";

// Lead form for the partner-store pages (POST /api/referral-leads). Geega
// Games doesn't buy these itself — the consent checkbox says plainly that the
// details go to one partner store, which may pay us a referral fee, and the
// API refuses a lead without it. Where the seller came from (a tagged link,
// a referral code) rides along from attributionStore.
//
// Photos reuse the sell flow's private-bucket upload (/api/sell/photo-uploads
// under a random draft id); the API only keeps paths Storage confirms exist.
//
// Photos stay optional, but the form asks for them (2026-12-11: two of the
// first three leads came in without any, and a store can't make an offer
// without seeing the items):
//   * the photo section sits right under "What do you have?", with what to
//     photograph for the categories ticked;
//   * sending with none shows a one-time nudge — "Add photos" opens the
//     picker, "Send without photos" sends as is;
//   * the thank-you message links to the request's add-photos page
//     (/add-photos), which the confirmation email links to as well.

/** "…contact you by text…" in the "What happens next" list. */
const CONTACT_PHRASE: Record<ReferralContactMethod, string> = {
  email: "by email",
  phone: "by phone",
  text: "by text",
};

const PHOTO_INPUT_ID = "rl-photo-input";

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function photosLabel(n: number): string {
  return `${n} photo${n === 1 ? "" : "s"}`;
}

export default function ReferralLeadForm({
  category,
  descriptionPlaceholder,
  sourcePath,
}: {
  category: ReferralCategory;
  descriptionPlaceholder: string;
  sourcePath: string;
}) {
  const [draftId] = useState(newLocalId);
  const [categories, setCategories] = useState<ReferralCategory[]>([category]);
  const [description, setDescription] = useState("");
  const [size, setSize] = useState("");
  const [handoff, setHandoff] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [contactMethod, setContactMethod] = useState<ReferralContactMethod>("email");
  const [location, setLocation] = useState("");
  const [consent, setConsent] = useState(false);
  const [heardAbout, setHeardAbout] = useState("");
  const [website, setWebsite] = useState(""); // honeypot
  const photoUploads = useCollectionPhotos(draftId);
  const { photos, uploadedPaths, uploading } = photoUploads;
  /** The "no photos yet?" nudge: shown at most once per form. */
  const [nudge, setNudge] = useState<"never" | "showing" | "done">("never");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{
    referenceNumber: string;
    addPhotosUrl: string | null;
    photoCount: number;
  } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const nudgeRef = useRef<HTMLDivElement>(null);
  // Where people stop (admin Overview → Seller forms). Photos that failed to
  // upload don't count as added.
  const tracking = useFormTracking("referral", {
    photos: photos.filter((p) => p.status !== "error").length,
  });

  /** Shows an error message, and records that this form showed it. */
  function fail(message: string) {
    setError(message);
    tracking.error(message);
  }

  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);

  useEffect(() => {
    if (nudge === "showing") nudgeRef.current?.focus();
  }, [nudge]);

  function toggleCategory(value: ReferralCategory) {
    setCategories((prev) => (prev.includes(value) ? prev.filter((c) => c !== value) : [...prev, value]));
  }

  /** The first problem that stops this form from being sent, or null. */
  function problem(): string | null {
    if (categories.length === 0) return "Please choose what you're selling.";
    if (!description.trim()) return "Please tell us a little about what you have.";
    if (!firstName.trim() || !isValidEmail(email)) {
      return "Please enter your first name and a valid email address.";
    }
    if (contactMethod !== "email" && !phone.trim()) {
      return "Please add a phone number, or choose email as your contact method.";
    }
    if (!consent) return "Please confirm we can share your details with a partner store.";
    if (uploading) return "Your photos are still uploading — give it a moment and try again.";
    return null;
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    void attempt(false);
  }

  async function attempt(withoutPhotos: boolean) {
    setError(null);
    tracking.attempt();
    const found = problem();
    if (found) return fail(found);
    if (!withoutPhotos && uploadedPaths.length === 0 && nudge === "never") {
      setNudge("showing");
      return;
    }
    setNudge("done");
    await send();
  }

  function openPhotoPicker() {
    document.getElementById(PHOTO_INPUT_ID)?.click();
  }

  async function send() {
    setSubmitting(true);
    try {
      const res = await fetch("/api/referral-leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categories,
          description,
          size: size || undefined,
          handoff: handoff || undefined,
          contact: {
            firstName,
            lastName,
            email,
            phone,
            preferredContactMethod: contactMethod,
            location,
          },
          draftId,
          photos: uploadedPaths.map((path) => ({ path })),
          consent,
          sourcePath,
          referralSource: heardAbout || undefined,
          attribution: getAttribution() ?? undefined,
          website,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        throw new Error((body && typeof body.message === "string" && body.message) || "Something went wrong. Please try again.");
      }
      tracking.sent();
      setResult({
        referenceNumber: String(body.referenceNumber),
        addPhotosUrl: typeof body.addPhotosUrl === "string" && body.addPhotosUrl.startsWith("/") ? body.addPhotosUrl : null,
        photoCount: uploadedPaths.length,
      });
      photoUploads.clearPhotos();
    } catch (err) {
      fail(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (result) {
    return (
      <div className="gg-referral-done" ref={resultRef} tabIndex={-1} role="status">
        <h3>Thanks{firstName ? `, ${firstName}` : ""} — we got it!</h3>
        {result.addPhotosUrl && result.photoCount === 0 && (
          <div className="gg-referral-photocta">
            <p>
              <strong>One more thing: add a few photos.</strong> The partner store makes its offer
              from photos, so sending some now saves a round of back-and-forth.
            </p>
            <a href={result.addPhotosUrl} className="gg-btn">
              Add photos
            </a>
          </div>
        )}
        <p>What happens next:</p>
        <ol className="gg-referral-next">
          <li>We pass your details to one partner store that buys what you have, and email you its name.</li>
          <li>
            They contact you {CONTACT_PHRASE[contactMethod]} to talk about an offer. They may ask a
            few questions or for more photos first.
          </li>
          <li>If you like the offer, you meet up or ship. If not, just say no.</li>
        </ol>
        <p>
          We also emailed you a copy
          {result.addPhotosUrl ? ", with a link to add photos any time" : ""}.
        </p>
        {result.addPhotosUrl && result.photoCount > 0 && (
          <p className="gg-card-meta">
            Forgot something? <a href={result.addPhotosUrl}>Add more photos</a>
          </p>
        )}
        <p className="gg-card-meta">
          Your reference number: <strong>{result.referenceNumber}</strong>
        </p>
      </div>
    );
  }

  const tips = referralPhotoTips(categories);

  return (
    <form className="gg-referral-form" onSubmit={submit} noValidate {...tracking.fieldEvents}>
      <fieldset className="gg-sellcheckgroup">
        <legend>What are you selling?</legend>
        <div className="gg-sellcheckgroup__grid">
          {REFERRAL_CATEGORIES.map((c) => (
            <label key={c.value} className="gg-check">
              <input
                type="checkbox"
                checked={categories.includes(c.value)}
                onChange={() => toggleCategory(c.value)}
              />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="gg-field">
        <label htmlFor="rl-description">What do you have?</label>
        <textarea
          id="rl-description"
          rows={5}
          maxLength={REFERRAL_MAX_DESCRIPTION}
          placeholder={descriptionPlaceholder}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          aria-describedby="rl-description-hint"
          required
        />
        <p className="gg-card-meta" id="rl-description-hint">
          A rough description is plenty — no need to know what anything is worth.
        </p>
      </div>

      <section className="gg-referral-photos" aria-labelledby="rl-photos-heading">
        <div className="gg-referral-photos__head">
          <h3 id="rl-photos-heading">Add photos</h3>
          <span className="gg-referral-photos__tag">Recommended</span>
        </div>
        <p className="gg-referral-photos__why">
          The partner store makes its offer from your photos. A few now saves a round of
          back-and-forth — no need for every item.
        </p>
        <p className="gg-referral-photos__tipshead">Good photos to take:</p>
        <ul className="gg-referral-photos__tips">
          {tips.map((tip) => (
            <li key={tip}>{tip}</li>
          ))}
        </ul>
        <CollectionPhotoUpload
          photos={photos}
          onFilesSelected={photoUploads.addPhotos}
          onRemove={photoUploads.removePhoto}
          onRetry={photoUploads.retryPhoto}
          inputId={PHOTO_INPUT_ID}
        />
      </section>

      <div className="gg-form-grid">
        <div className="gg-field">
          <label htmlFor="rl-size">Roughly how much? (optional)</label>
          <select id="rl-size" value={size} onChange={(e) => setSize(e.target.value)}>
            <option value="">Select one</option>
            {REFERRAL_SIZE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="gg-field">
          <label htmlFor="rl-handoff">Meet up or ship?</label>
          <select id="rl-handoff" value={handoff} onChange={(e) => setHandoff(e.target.value)}>
            <option value="">Not sure yet</option>
            {REFERRAL_HANDOFF_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="gg-form-grid">
        <div className="gg-field">
          <label htmlFor="rl-first">First name</label>
          <input
            id="rl-first"
            autoComplete="given-name"
            required
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </div>
        <div className="gg-field">
          <label htmlFor="rl-last">Last name (optional)</label>
          <input
            id="rl-last"
            autoComplete="family-name"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </div>
        <div className="gg-field">
          <label htmlFor="rl-email">Email</label>
          <input
            id="rl-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="gg-field">
          <label htmlFor="rl-phone">Phone (optional — if you&rsquo;d rather talk or text)</label>
          <input
            id="rl-phone"
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        <div className="gg-field gg-field-span2">
          <label htmlFor="rl-location">Where are you? (optional — helps plan a meetup)</label>
          <input
            id="rl-location"
            autoComplete="address-level2"
            placeholder="City and state, or ZIP"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </div>
      </div>

      <fieldset className="gg-sellcheckgroup">
        <legend>Best way to reach you</legend>
        <div className="gg-sellcheckgroup__grid">
          {REFERRAL_CONTACT_METHODS.map((m) => (
            <label key={m.value} className="gg-check">
              <input
                type="radio"
                name="rl-contact-method"
                checked={contactMethod === m.value}
                onChange={() => setContactMethod(m.value)}
              />
              {m.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="gg-field">
        <label htmlFor="rl-heard">How did you hear about us? (optional)</label>
        <select id="rl-heard" value={heardAbout} onChange={(e) => setHeardAbout(e.target.value)}>
          <option value="">Select one</option>
          {HEARD_ABOUT_OPTIONS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </div>

      {/* Honeypot — hidden from people and screen readers. */}
      <div className="gg-referral-hp" aria-hidden="true">
        <label htmlFor="rl-website">Website</label>
        <input
          id="rl-website"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <label className="gg-check gg-referral-consent">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>
          I own these items (or am allowed to sell them), and I ask Geega Games to share what
          I&rsquo;ve entered here — including my contact details and photos — with one partner store
          that buys them, so they can contact me about an offer. If I sell to that store, it may pay
          Geega Games a referral fee; I&rsquo;m never charged anything.
        </span>
      </label>

      {error && (
        <p className="gg-alert gg-alert-error" role="alert">
          {error}
        </p>
      )}

      {/* Adding a photo answers it. */}
      {nudge === "showing" && photos.length === 0 && (
        <div className="gg-referral-nudge" ref={nudgeRef} tabIndex={-1} role="alert">
          <p>
            <strong>No photos yet?</strong> The partner store makes its offer from photos — without
            them, they&rsquo;ll have to ask for some first. Even one photo of everything together
            helps.
          </p>
          <div className="gg-referral-nudge__actions">
            <button type="button" className="gg-btn" onClick={openPhotoPicker}>
              Add photos
            </button>
            <button
              type="button"
              className="gg-btn gg-btn-ghost"
              disabled={submitting}
              onClick={() => void attempt(true)}
            >
              Send without photos
            </button>
          </div>
        </div>
      )}

      {photos.length > 0 && (
        <p className="gg-referral-photostatus" role="status">
          {uploading ? "Uploading your photos…" : `${photosLabel(uploadedPaths.length)} ready to send`}
          {photos.some((p) => p.status === "error") ? " · some didn’t upload — retry or remove them above" : ""}
        </p>
      )}

      <p className="gg-referral-assure">
        Free, with no obligation to sell. We share what you send only with the one partner store we
        match you with — never with anyone else.
      </p>

      <button type="submit" className="gg-btn" disabled={submitting}>
        {submitting ? "Sending…" : "Request my free offer"}
      </button>
    </form>
  );
}
