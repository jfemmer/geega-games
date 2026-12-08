import { supabase } from "../../supabase";
import { adminFetch } from "./apiClient";
import type {
  BuyingLeadCard,
  BuyingLeadDetail,
  BuyingLeadPhoto,
  BuyingLeadPriority,
  BuyingLeadStatus,
  BuyingLeadSummary,
  BuyingLeadsQuery,
} from "../types";
import type { Database } from "../../types/database";
import { BULK_COLLECTION_TYPES } from "../../store/lib/bulkBuying";
import { LARGE_SELL_COLLECTION_SIZES } from "../../store/lib/sellTypes";

// LIVE BuyingLeadsRepository — real Sell Your Cards / Sell Your Collection
// submissions. Reads use the browser client directly (staff-scoped RLS on
// sell_submissions / sell_submission_cards / sell_submission_photos — see
// the sell_submissions migration); there is no mock counterpart because this
// is a brand-new feature with nothing to fall back to. Writes go through
// /api/admin/sell-submissions/:id (service_role — there is no UPDATE grant
// to `authenticated` at all on these tables).
//
// Photos: the bucket is private with a staff-only storage.objects SELECT
// policy, so signed URLs can be minted directly from the admin's own
// authenticated browser session (same pattern as scan.supabase.ts's
// card-scans images) — no dedicated API endpoint needed just to view one.

const SELL_PHOTOS_BUCKET = "sell-photos";
const SIGNED_URL_TTL_SECONDS = 60 * 30;

type SubmissionRow = Database["public"]["Tables"]["sell_submissions"]["Row"];
type CardRow = Database["public"]["Tables"]["sell_submission_cards"]["Row"];
type PhotoRow = Database["public"]["Tables"]["sell_submission_photos"]["Row"];

function mapSummary(row: SubmissionRow): BuyingLeadSummary {
  return {
    id: row.id,
    referenceNumber: row.reference_number,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    city: row.city,
    state: row.state,
    zip: row.zip,
    createdAt: row.created_at,
    totalCards: row.total_cards,
    photoCount: row.photo_count,
    collectionSize: row.collection_size,
    preferredContactMethod: row.preferred_contact_method,
    transactionPreference: row.transaction_preference,
    status: row.status as BuyingLeadStatus,
    priority: row.priority as BuyingLeadPriority,
    favorited: row.favorited,
    estimatedValueCents: row.estimated_value_cents,
    collectionTypes: row.collection_types ?? [],
    offerValueCents: row.offer_value_cents,
    purchaseAmountCents: row.purchase_amount_cents,
    // Added by the 20261208220000 database update; absent until it runs.
    estimatedCardCount: row.estimated_card_count ?? null,
    acquisitionCostCents: row.acquisition_cost_cents ?? null,
    expectedResaleCents: row.expected_resale_cents ?? null,
    realizedRevenueCents: row.realized_revenue_cents ?? null,
    source: {
      utmSource: row.utm_source ?? null,
      utmMedium: row.utm_medium ?? null,
      utmCampaign: row.utm_campaign ?? null,
      refCode: row.ref_code ?? null,
      landingPath: row.landing_path ?? null,
      referrerHost: row.referrer_host ?? null,
      heardAbout: row.referral_source ?? null,
    },
  };
}

function mapCard(row: CardRow): BuyingLeadCard {
  return {
    id: row.id,
    scryfallId: row.scryfall_id,
    cardName: row.card_name,
    setName: row.set_name,
    setCode: row.set_code,
    collectorNumber: row.collector_number,
    imageUrl: row.image_url,
    condition: row.condition,
    finish: row.finish,
    quantity: row.quantity,
    scryfallPriceCents: row.scryfall_price_cents,
    sellerNotes: row.seller_notes,
    matchStatus: row.match_status,
    clientCardId: row.client_card_id,
  };
}

async function signPhotoUrls(rows: PhotoRow[]): Promise<Map<string, string>> {
  const paths = rows.map((r) => r.storage_path);
  const map = new Map<string, string>();
  if (paths.length === 0) return map;
  const { data, error } = await supabase.storage
    .from(SELL_PHOTOS_BUCKET)
    .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
  if (error || !data) return map;
  for (const entry of data) {
    if (entry.signedUrl && !entry.error) map.set(entry.path ?? "", entry.signedUrl);
  }
  return map;
}

export const buyingLeadsRepository = {
  async list(query: BuyingLeadsQuery): Promise<BuyingLeadSummary[]> {
    let q = supabase
      .from("sell_submissions")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(500);

    if (query.status && query.status !== "all") {
      q = q.eq("status", query.status);
    }
    if (query.hasPhotos) {
      q = q.gt("photo_count", 0);
    }
    if (query.hasCardList) {
      q = q.gt("total_cards", 0);
    }
    if (query.bulk) {
      q = q.overlaps("collection_types", [...BULK_COLLECTION_TYPES]);
    }
    if (query.largeCollection) {
      q = q.in("collection_size", Array.from(LARGE_SELL_COLLECTION_SIZES));
    }
    const term = query.search?.trim();
    if (term) {
      const like = `%${term.replace(/[%_]/g, "")}%`;
      q = q.or(
        [
          `first_name.ilike.${like}`,
          `last_name.ilike.${like}`,
          `email.ilike.${like}`,
          `phone.ilike.${like}`,
          `reference_number.ilike.${like}`,
          `city.ilike.${like}`,
          `zip.ilike.${like}`,
        ].join(","),
      );
    }

    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return ((data ?? []) as SubmissionRow[]).map(mapSummary);
  },

  async get(id: string): Promise<BuyingLeadDetail | null> {
    const { data: row, error } = await supabase
      .from("sell_submissions")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return null;

    const [{ data: cardRows }, { data: photoRows }] = await Promise.all([
      supabase
        .from("sell_submission_cards")
        .select("*")
        .eq("submission_id", id)
        .order("created_at", { ascending: true }),
      supabase
        .from("sell_submission_photos")
        .select("*")
        .eq("submission_id", id)
        .order("created_at", { ascending: true }),
    ]);

    const photos = (photoRows ?? []) as PhotoRow[];
    const urlByPath = await signPhotoUrls(photos);

    return {
      ...mapSummary(row as SubmissionRow),
      userId: row.user_id,
      collectionEras: row.collection_eras ?? [],
      sortedState: row.sorted_state ?? null,
      overallCondition: row.overall_condition ?? null,
      askingPriceCents: row.asking_price_cents ?? null,
      timeline: row.timeline,
      valuableCardsNotes: row.valuable_cards_notes,
      notes: row.notes,
      internalNotes: row.internal_notes,
      referralSource: row.referral_source,
      creditOfferCents: row.credit_offer_cents,
      offerSentAt: row.offer_sent_at,
      offerResponse: row.offer_response,
      counterOfferCents: row.counter_offer_cents,
      offerRespondedAt: row.offer_responded_at,
      payoutMethod:
        row.payout_method === "paypal" || row.payout_method === "store_credit" ? row.payout_method : null,
      storeCreditBonusPercent: row.store_credit_bonus_percent,
      storeCreditCents: row.store_credit_cents,
      storeCreditIssuedAt: row.store_credit_issued_at,
      contactedAt: row.contacted_at,
      closedAt: row.closed_at,
      partnerConsentAt: row.partner_consent_at ?? null,
      cards: ((cardRows ?? []) as CardRow[]).map(mapCard),
      photos: photos.map((p) => ({
        id: p.id,
        originalFilename: p.original_filename,
        mimeType: p.mime_type,
        sizeBytes: p.size_bytes,
        signedUrl: urlByPath.get(p.storage_path) ?? null,
        clientCardId: p.client_card_id,
        side: p.side === "front" || p.side === "back" ? p.side : null,
      })) as BuyingLeadPhoto[],
    };
  },

  async setStatus(id: string, status: BuyingLeadStatus): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, { method: "PATCH", body: { status } });
  },
  async setInternalNotes(id: string, internalNotes: string): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, { method: "PATCH", body: { internalNotes } });
  },
  async setPriority(id: string, priority: BuyingLeadPriority): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, { method: "PATCH", body: { priority } });
  },
  async setFavorited(id: string, favorited: boolean): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, { method: "PATCH", body: { favorited } });
  },
  async setOfferValueCents(id: string, offerValueCents: number | null): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, { method: "PATCH", body: { offerValueCents } });
  },
  /** Actually sends the offer to the seller (see send-offer.ts) — distinct from setOfferValueCents, which only saves a private note. */
  async sendOffer(id: string, offerValueCents: number, creditOfferCents: number): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}/send-offer`, {
      method: "POST",
      body: { offerValueCents, creditOfferCents },
    });
  },
  async setPurchaseAmountCents(id: string, purchaseAmountCents: number | null): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, {
      method: "PATCH",
      body: { purchaseAmountCents },
    });
  },
  /** Staff's deal numbers: what it cost to get the cards, what they should bring in, what they have so far. */
  async setDealNumbers(
    id: string,
    deal: { acquisitionCostCents: number | null; expectedResaleCents: number | null; realizedRevenueCents: number | null },
  ): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, { method: "PATCH", body: deal });
  },
  /** Permanently deletes the lead and its photos. Owner-only; see the DELETE handler. */
  async remove(id: string): Promise<void> {
    await adminFetch(`/api/admin/sell-submissions/${id}`, { method: "DELETE" });
  },

  /** Counts per status, for the filter tab badges. */
  async counts(): Promise<Record<string, number>> {
    const { data, error } = await supabase.from("sell_submissions").select("status");
    if (error) throw new Error(error.message);
    const out: Record<string, number> = { all: 0 };
    for (const row of (data ?? []) as { status: string }[]) {
      out.all += 1;
      out[row.status] = (out[row.status] ?? 0) + 1;
    }
    return out;
  },
};
