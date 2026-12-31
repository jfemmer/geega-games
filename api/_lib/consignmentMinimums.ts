import * as React from "react";
import type { getSupabaseAdmin } from "./supabaseAdmin.js";
import { ServerEnv } from "./env.js";
import { logoUrl, siteUrl } from "./assets.js";
import { sendTrackedEmail } from "./emailService.js";
import { notifyStaff } from "./staffPush.js";
import {
  ConsignmentMinimumsRequest,
  consignmentMinimumsRequestText,
  type ConsignmentMinimumsRequestData,
} from "./emails/ConsignmentEmails.js";
import { consignmentLabel } from "../../src/store/lib/consignmentAgreement.js";
import { CONDITION_LABELS } from "../../src/store/lib/conditionLabels.js";
import { formatCents } from "../../src/store/lib/money.js";

// Consignor minimum prices, server side: asking the consignor for them once
// their cards are graded (automatically when inspection of everything
// received is finished, or as staff's reminder), and telling staff when a
// consignor sets or changes them, so the cards can be listed.

type Admin = ReturnType<typeof getSupabaseAdmin>;

interface RequestCard {
  lotId: string;
  cardName: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  finish: string;
  condition: string | null;
  quantity: number;
  estimatedValueCents: number | null;
}

interface RequestResult {
  ready: boolean;
  consignmentId?: string;
  consignmentNumber?: number;
  consignorName?: string;
  email?: string;
  requestedAt?: string;
  cards?: RequestCard[];
}

const finishName = (f: string) => (f === "nonfoil" ? "Non-foil" : f[0].toUpperCase() + f.slice(1));

export interface AskResult {
  /** Cards the email asked about (0 when there was nothing to ask yet). */
  asked: number;
  emailed: boolean;
}

/**
 * Ask the consignor to set minimum prices for their graded cards. Without
 * `remind`, only once every received card has been decided and only for
 * cards not asked about before; with it, every card still waiting.
 */
export async function askForMinimums(admin: Admin, consignmentId: string, actor: string, remind: boolean): Promise<AskResult> {
  const { data, error } = await admin.rpc("consignment_request_minimums", {
    p_consignment_id: consignmentId,
    p_actor: actor,
    p_remind: remind,
  });
  if (error) throw error;
  const r = (data ?? { ready: false }) as unknown as RequestResult;
  if (!r.ready || !r.cards?.length || !r.email) return { asked: 0, emailed: false };

  const label = consignmentLabel(r.consignmentNumber ?? 0);
  const mail: ConsignmentMinimumsRequestData = {
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
    consignorName: r.consignorName ?? "",
    consignmentLabel: label,
    reminder: remind,
    accountUrl: `${siteUrl()}/account/consignments`,
    cards: r.cards.map((c) => ({
      cardName: c.cardName,
      printing: `${c.setName ?? c.setCode.toUpperCase()} #${c.collectorNumber} · ${finishName(c.finish)}`,
      quantity: c.quantity,
      condition: c.condition ? (CONDITION_LABELS[c.condition] ?? c.condition) : "Not graded",
      estimatedValue: c.estimatedValueCents != null ? formatCents(c.estimatedValueCents) : null,
    })),
  };
  const sent = await sendTrackedEmail({
    emailType: remind ? "consignment_minimums_reminder" : "consignment_minimums_request",
    idempotencyKey: `consignment-minimums-${consignmentId}-${r.requestedAt ?? Date.now()}`,
    to: r.email,
    from: ServerEnv.fromOrders(),
    replyTo: ServerEnv.replyTo(),
    subject: remind ? `Reminder: set your minimum prices for ${label} — Geega Games` : `Your cards are graded: set your minimum prices — ${label}`,
    react: React.createElement(ConsignmentMinimumsRequest, mail),
    text: consignmentMinimumsRequestText(mail),
  });
  return { asked: r.cards.length, emailed: sent.status === "sent" || sent.status === "deduped" };
}

export interface MinimumsSet {
  consignmentId: string;
  consignmentNumber: number;
  consignorName: string;
  updated: { lotId: string; cardName: string; minPriceCents: number; previousMinPriceCents: number | null; listPriceRaisedTo: number | null; listed: boolean }[];
  stillWaiting: number;
}

/** Tell staff a consignor set or changed minimums: the cards can be listed (or a marketplace listing may need updating). */
export async function notifyStaffOfMinimums(result: MinimumsSet): Promise<void> {
  const label = consignmentLabel(result.consignmentNumber);
  const changed = result.updated.filter((u) => u.previousMinPriceCents != null);
  const names = result.updated.map((u) => `${u.cardName} ${formatCents(u.minPriceCents)}`);
  await notifyStaff({
    key: `consignment_minimums:${result.consignmentId}:${Date.now()}`,
    kind: "consignment",
    title: `${changed.length === result.updated.length ? "Minimums changed" : "Minimums set"} · ${label}`,
    body: [
      result.consignorName,
      names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "),
      result.stillWaiting ? `${result.stillWaiting} still waiting` : "ready to list",
    ]
      .filter(Boolean)
      .join(" · "),
    url: `/admin_dashboard/consignments?id=${result.consignmentId}`,
    tag: `consignment:${result.consignmentId}`,
  });
}
