import { supabase } from "../../supabase";
import { adminFetch } from "./apiClient";
import { NO_VISITS, type AcquisitionLead, type SellVisits } from "../utils/acquisitions";
import { BULK_CATEGORIES, isBulkCategory, type BulkCategory } from "../../store/lib/bulkBuying";

// Admin → Acquisitions. Reads are the staff member's own session (RLS and
// staff-only functions); the only write goes through /api/admin/bulk-rates.
//
// Until the 20261208220000 database update runs, the visit counts and bulk
// rates don't exist: those come back as null ("not set up yet") and the leads
// still show.

export interface AcquisitionData {
  leads: AcquisitionLead[];
  /** null: the database update hasn't run. */
  visits: SellVisits | null;
  /** People who started a seller form; null when it couldn't be read. */
  formStarts: number | null;
}

export interface BulkRateRow {
  category: BulkCategory;
  ratePerThousandCents: number | null;
  active: boolean;
}

export interface BulkRateSettings {
  rates: BulkRateRow[];
  estimatorEnabled: boolean;
  minimumCards: number | null;
  shippingNote: string | null;
}

/** The table or function isn't there yet. */
function isMissing(error: { code?: string; message?: string }): boolean {
  return (
    ["42P01", "42883", "PGRST202", "PGRST205"].includes(error.code ?? "") ||
    /could not find the (table|function)|does not exist/i.test(error.message ?? "")
  );
}

export type AcquisitionDays = 7 | 30 | 90;

export const acquisitionsRepository = {
  async load(days: AcquisitionDays): Promise<AcquisitionData> {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const [leads, visits, forms] = await Promise.all([
      supabase.from("sell_submissions").select("*").gte("created_at", since).limit(5000),
      supabase.rpc("admin_sell_visits", { p_days: days }),
      supabase.rpc("admin_form_funnel", { p_range: `${days}d` }),
    ]);
    if (leads.error) throw new Error(leads.error.message);
    if (visits.error && !isMissing(visits.error)) throw new Error(visits.error.message);

    const funnel = forms.error ? null : (forms.data as { forms?: { form?: string; started?: number }[] } | null);
    return {
      leads: (leads.data ?? []).map((r) => ({
        status: r.status,
        offerSentAt: r.offer_sent_at,
        offerValueCents: r.offer_value_cents,
        purchaseAmountCents: r.purchase_amount_cents,
        acquisitionCostCents: r.acquisition_cost_cents ?? null,
        expectedResaleCents: r.expected_resale_cents ?? null,
        realizedRevenueCents: r.realized_revenue_cents ?? null,
        source: {
          utmSource: r.utm_source,
          utmMedium: r.utm_medium,
          utmCampaign: r.utm_campaign,
          refCode: r.ref_code,
          landingPath: r.landing_path,
          referrerHost: r.referrer_host,
          heardAbout: r.referral_source,
        },
      })),
      visits: visits.error ? null : { ...NO_VISITS, ...(visits.data as unknown as Partial<SellVisits>) },
      formStarts: funnel
        ? (funnel.forms ?? []).filter((f) => f.form !== "referral").reduce((n, f) => n + (f.started ?? 0), 0)
        : null,
    };
  },

  /** null: the database update hasn't run. */
  async bulkRates(): Promise<BulkRateSettings | null> {
    const [rates, settings] = await Promise.all([
      supabase.from("bulk_buy_rates").select("category, rate_per_thousand_cents, active"),
      supabase.from("bulk_buy_settings").select("estimator_enabled, minimum_cards, shipping_note").maybeSingle(),
    ]);
    const error = rates.error ?? settings.error;
    if (error) {
      if (isMissing(error)) return null;
      throw new Error(error.message);
    }
    const saved = new Map((rates.data ?? []).filter((r) => isBulkCategory(r.category)).map((r) => [r.category, r]));
    return {
      rates: BULK_CATEGORIES.map((c) => ({
        category: c.key,
        ratePerThousandCents: saved.get(c.key)?.rate_per_thousand_cents ?? null,
        active: saved.get(c.key)?.active ?? false,
      })),
      estimatorEnabled: settings.data?.estimator_enabled ?? false,
      minimumCards: settings.data?.minimum_cards ?? null,
      shippingNote: settings.data?.shipping_note ?? null,
    };
  },

  async saveBulkRates(next: BulkRateSettings): Promise<void> {
    await adminFetch("/api/admin/bulk-rates", { method: "PUT", body: next });
  },
};
