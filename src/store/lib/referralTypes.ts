// Shared shapes for the partner-store referral form (ReferralLeadForm) and
// POST /api/referral-leads: people selling Pokémon or One Piece cards, or
// video games. Geega Games doesn't buy these itself: at the seller's request
// it passes their details to one vetted partner store, which may pay Geega
// Games a referral fee if they sell. Pure module — the API imports it too.

/** Mirrors the referral_leads.categories check constraint. */
export const REFERRAL_CATEGORIES = [
  { value: "pokemon", label: "Pokémon cards" },
  { value: "one_piece", label: "One Piece cards" },
  { value: "video_games", label: "Video games & consoles" },
] as const;

export type ReferralCategory = (typeof REFERRAL_CATEGORIES)[number]["value"];

export function isReferralCategory(value: unknown): value is ReferralCategory {
  return REFERRAL_CATEGORIES.some((c) => c.value === value);
}

export function referralCategoryLabel(value: string): string {
  return REFERRAL_CATEGORIES.find((c) => c.value === value)?.label ?? value;
}

export const REFERRAL_SIZE_OPTIONS = [
  { value: "few_items", label: "Just a few items" },
  { value: "small", label: "A small collection" },
  { value: "large", label: "A large collection" },
  { value: "not_sure", label: "Not sure" },
] as const;

export type ReferralSize = (typeof REFERRAL_SIZE_OPTIONS)[number]["value"];

export const REFERRAL_HANDOFF_OPTIONS = [
  { value: "local", label: "Meet up in person" },
  { value: "ship", label: "Ship it" },
  { value: "either", label: "Either works" },
] as const;

export type ReferralHandoff = (typeof REFERRAL_HANDOFF_OPTIONS)[number]["value"] | "not_sure";

export const REFERRAL_CONTACT_METHODS = [
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone call" },
  { value: "text", label: "Text" },
] as const;

export type ReferralContactMethod = (typeof REFERRAL_CONTACT_METHODS)[number]["value"];

export function optionLabel(
  options: readonly { value: string; label: string }[],
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  return options.find((o) => o.value === value)?.label ?? value;
}

/**
 * Staff workflow for a referral lead (admin Partner Leads page). Mirrors the
 * referral_leads.status check constraint. Sending a lead to a partner store
 * marks it "Sent to partner"; recording that it sold (or didn't) closes it,
 * and a store passing on it puts it back to "New" for another store.
 * "Needs more photos" emails the seller their add-photos link; photos coming
 * in from it put the lead back to "Sent to partner" (a store has it) or "New".
 */
export const REFERRAL_LEAD_STATUSES = [
  { value: "new", label: "New" },
  { value: "needs_more_photos", label: "Needs more photos" },
  { value: "sent_to_partner", label: "Sent to partner" },
  { value: "closed", label: "Closed" },
] as const;

export type ReferralLeadStatus = (typeof REFERRAL_LEAD_STATUSES)[number]["value"];

export function isReferralLeadStatus(value: unknown): value is ReferralLeadStatus {
  return REFERRAL_LEAD_STATUSES.some((s) => s.value === value);
}

/** Hard server limits, mirrored in the form so a seller never loses input silently. */
export const REFERRAL_MAX_DESCRIPTION = 4000;
/**
 * Most photos one lead keeps, counting any added later from the add-photos
 * link. Matches CollectionPhotoUpload's MAX_PHOTOS, which both forms reuse,
 * and stays under the referral_leads.photo_paths check (40).
 */
export const REFERRAL_MAX_PHOTOS = 30;

/**
 * The seller's own page for adding photos to a request they already sent:
 * /add-photos?r=<lead id>&t=<token>. The link is in the thank-you message
 * and the confirmation email (api/referral-lead-photos.ts checks the token).
 */
export const ADD_PHOTOS_PATH = "/add-photos";

/** First tip, whatever they're selling. */
const WIDE_SHOT_TIP = "One photo of everything together, then close-ups of the best items";

/**
 * What to photograph, per category — shown next to the photo upload on the
 * partner request form and the add-photos page. Factual and evergreen, like
 * the page tips (src/seo/referralPages.ts content rules).
 */
const PHOTO_TIPS: Record<ReferralCategory, readonly string[]> = {
  pokemon: [
    "Binder pages laid flat, in good light",
    "Graded slabs with the label showing",
    "Sealed boxes, packs and tins",
  ],
  one_piece: [
    "Binder pages or cards fanned out so each one shows",
    "Alt arts, manga rares and other standouts up close",
    "Sealed booster boxes and starter decks",
  ],
  video_games: [
    "Consoles and controllers — powered on, if you can",
    "Game cases with the spines showing (a shelf photo is fine)",
    "Anything boxed or sealed, with the box",
  ],
};

/** Photo tips for the categories a seller ticked, wide shot first. */
export function referralPhotoTips(categories: readonly ReferralCategory[]): string[] {
  const picked = categories.length > 0 ? categories : REFERRAL_CATEGORIES.map((c) => c.value);
  return [WIDE_SHOT_TIP, ...new Set(picked.flatMap((c) => PHOTO_TIPS[c] ?? []))];
}
