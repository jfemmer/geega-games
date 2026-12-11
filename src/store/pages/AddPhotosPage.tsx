import { useEffect, useRef, useState } from "react";
import { Link, useRouter } from "../lib/router";
import { useSEO } from "../lib/useSEO";
import { CollectionPhotoUpload } from "../components/sell/CollectionPhotoUpload";
import { newLocalId } from "../lib/sellTypes";
import { useCollectionPhotos } from "../lib/useCollectionPhotos";
import {
  ADD_PHOTOS_PATH,
  isReferralCategory,
  referralCategoryLabel,
  referralPhotoTips,
  type ReferralCategory,
} from "../lib/referralTypes";
import { SUPPORT_EMAIL } from "../lib/supportEmail";

// /add-photos?r=<lead id>&t=<token> — a seller adds photos to the partner
// request they already sent (Pokémon, One Piece, video games). The link is
// in their thank-you message and confirmation email; the token is the key
// (api/referral-lead-photos.ts). Photos upload the same way as on the form,
// and go only to staff and the one partner store handling the request — the
// sharing the seller already agreed to when they sent it.

const API = "/api/referral-lead-photos";

type LeadView = {
  referenceNumber: string;
  firstName: string;
  categories: string[];
  photoCount: number;
  maxPhotos: number;
  closed: boolean;
  /** Staff marked the request "Needs more photos". */
  photosRequested?: boolean;
};

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; lead: LeadView }
  | { status: "done"; lead: LeadView; added: number; skipped: number };

function photosLabel(n: number): string {
  return `${n} photo${n === 1 ? "" : "s"}`;
}

/** "Pokémon cards and video games & consoles" */
function categoriesLabel(categories: string[]): string {
  const labels = categories.map(referralCategoryLabel);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  return (await res.json().catch(() => null)) as Record<string, unknown> | null;
}

function messageFrom(body: Record<string, unknown> | null, fallback: string): string {
  return body && typeof body.message === "string" && body.message ? body.message : fallback;
}

export default function AddPhotosPage() {
  useSEO({
    title: "Add photos to your request | Geega Games",
    description: "Add photos to the request you sent Geega Games, so the partner store can make an offer.",
    path: ADD_PHOTOS_PATH,
    noIndex: true,
  });
  const { query } = useRouter();
  const leadId = query.get("r") ?? "";
  const token = query.get("t") ?? "";
  const incomplete = !leadId || !token;
  const [state, setState] = useState<State>(() =>
    incomplete
      ? {
          status: "error",
          message: "This link is missing a piece. Please use the “Add photos” link in your confirmation email.",
        }
      : { status: "loading" },
  );

  useEffect(() => {
    if (incomplete) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API}?${new URLSearchParams({ r: leadId, t: token }).toString()}`, {
          headers: { Accept: "application/json" },
        });
        const body = await readJson(res);
        if (cancelled) return;
        if (!res.ok || !body?.ok || !body.lead) {
          setState({ status: "error", message: messageFrom(body, "We couldn't open your request. Please try again.") });
          return;
        }
        setState({ status: "ready", lead: body.lead as LeadView });
      } catch {
        if (!cancelled) setState({ status: "error", message: "We couldn't reach the server. Please check your connection and try again." });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [incomplete, leadId, token]);

  return (
    <div className="gg-page">
      <div className="gg-addphotos">
        {state.status === "loading" && <p role="status">Opening your request…</p>}
        {state.status === "error" && (
          <>
            <h1>Add photos to your request</h1>
            <p className="gg-alert gg-alert-error" role="alert">
              {state.message}
            </p>
            <p className="gg-addphotos-note">
              You can also email photos to <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with
              your reference number.
            </p>
          </>
        )}
        {state.status === "ready" && (
          <AddPhotosForm
            key={state.lead.photoCount}
            lead={state.lead}
            leadId={leadId}
            token={token}
            onDone={(lead, added, skipped) => setState({ status: "done", lead, added, skipped })}
          />
        )}
        {state.status === "done" && (
          <Done
            lead={state.lead}
            added={state.added}
            skipped={state.skipped}
            onAddMore={() => setState({ status: "ready", lead: state.lead })}
          />
        )}
      </div>
    </div>
  );
}

function AddPhotosForm({
  lead,
  leadId,
  token,
  onDone,
}: {
  lead: LeadView;
  leadId: string;
  token: string;
  onDone: (lead: LeadView, added: number, skipped: number) => void;
}) {
  const [draftId] = useState(newLocalId);
  const photoUploads = useCollectionPhotos(draftId);
  const { photos, uploadedPaths, uploading } = photoUploads;
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const remaining = Math.max(0, lead.maxPhotos - lead.photoCount);
  const categories = lead.categories.filter(isReferralCategory) as ReferralCategory[];
  const label = categoriesLabel(categories);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (uploading) return setError("Your photos are still uploading — give it a moment and try again.");
    if (uploadedPaths.length === 0) return setError("Please add at least one photo.");
    setSubmitting(true);
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ r: leadId, t: token, draftId, photos: uploadedPaths.map((path) => ({ path })) }),
      });
      const body = await readJson(res);
      if (!res.ok || !body?.ok) throw new Error(messageFrom(body, "We couldn't save your photos. Please try again."));
      const added = Number(body.added) || 0;
      const photoCount = Number(body.photoCount) || lead.photoCount + added;
      photoUploads.clearPhotos();
      onDone({ ...lead, photoCount, photosRequested: added > 0 ? false : lead.photosRequested }, added, Number(body.skipped) || 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't save your photos. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const intro = (
    <>
      <h1>Add photos to your request</h1>
      <p className="gg-addphotos-sub">
        Hi {lead.firstName} — these go with your request <strong>{lead.referenceNumber}</strong>
        {label ? ` to sell ${label}` : ""}.{" "}
        {lead.photosRequested
          ? "We need a few more photos so a partner store can make you an offer — clear, well-lit ones help most."
          : lead.photoCount > 0
            ? `It has ${photosLabel(lead.photoCount)} so far.`
            : "The partner store makes its offer from photos, so a few now saves a round of back-and-forth."}
      </p>
    </>
  );

  if (lead.closed) {
    return (
      <>
        {intro}
        <p className="gg-alert gg-alert-warn" role="status">
          This request is closed, so it can&rsquo;t take more photos. Questions? Email{" "}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
      </>
    );
  }

  if (remaining === 0) {
    return (
      <>
        {intro}
        <p className="gg-alert gg-alert-ok" role="status">
          Your request already has {photosLabel(lead.maxPhotos)}, the most it can hold — that&rsquo;s
          plenty for an offer.
        </p>
      </>
    );
  }

  return (
    <>
      {intro}
      <div className="gg-referral-card">
        <form className="gg-addphotos-form" onSubmit={submit} noValidate>
          <section className="gg-referral-photos" aria-labelledby="ap-photos-heading">
            <div className="gg-referral-photos__head">
              <h2 id="ap-photos-heading">Your photos</h2>
              {remaining < lead.maxPhotos && (
                <span className="gg-card-meta">Room for {photosLabel(remaining)} more</span>
              )}
            </div>
            <p className="gg-referral-photos__tipshead">Good photos to take:</p>
            <ul className="gg-referral-photos__tips">
              {referralPhotoTips(categories).map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ul>
            <CollectionPhotoUpload
              photos={photos}
              onFilesSelected={photoUploads.addPhotos}
              onRemove={photoUploads.removePhoto}
              onRetry={photoUploads.retryPhoto}
              maxPhotos={remaining}
            />
          </section>

          {error && (
            <p className="gg-alert gg-alert-error" role="alert">
              {error}
            </p>
          )}

          {photos.length > 0 && (
            <p className="gg-referral-photostatus" role="status">
              {uploading ? "Uploading your photos…" : `${photosLabel(uploadedPaths.length)} ready to send`}
              {photos.some((p) => p.status === "error") ? " · some didn’t upload — retry or remove them above" : ""}
            </p>
          )}

          <p className="gg-addphotos-note">
            As you agreed when you sent your request, we share these only with the one partner store
            handling it.
          </p>

          <button type="submit" className="gg-btn" disabled={submitting || uploading || uploadedPaths.length === 0}>
            {submitting
              ? "Sending…"
              : uploadedPaths.length > 0
                ? `Send ${photosLabel(uploadedPaths.length)}`
                : "Send photos"}
          </button>
        </form>
      </div>
    </>
  );
}

function Done({
  lead,
  added,
  skipped,
  onAddMore,
}: {
  lead: LeadView;
  added: number;
  skipped: number;
  onAddMore: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const roomLeft = lead.photoCount < lead.maxPhotos && !lead.closed;
  return (
    <div className="gg-referral-done" ref={ref} tabIndex={-1} role="status">
      <h1>Thanks, {lead.firstName} — we got your photos!</h1>
      <p>
        {added > 0
          ? `${photosLabel(added)} added to ${lead.referenceNumber}. It has ${photosLabel(lead.photoCount)} in all.`
          : `Those photos were already on ${lead.referenceNumber}.`}
        {skipped > 0 ? ` ${photosLabel(skipped)} didn't fit — a request holds up to ${lead.maxPhotos}.` : ""}
      </p>
      <p>They&rsquo;re now part of your request, and we&rsquo;ll share them with the partner store handling it.</p>
      <p>
        {roomLeft && (
          <button type="button" className="gg-btn gg-btn-ghost" onClick={onAddMore}>
            Add more photos
          </button>
        )}{" "}
        <Link to="/" className="gg-btn gg-btn-ghost">
          Back to Geega Games
        </Link>
      </p>
    </div>
  );
}
