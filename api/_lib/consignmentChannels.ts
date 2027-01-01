import * as React from "react";
import { ServerEnv } from "./env.js";
import { logoUrl, siteUrl } from "./assets.js";
import { sendTrackedEmail } from "./emailService.js";
import { notifyStaff } from "./staffPush.js";
import {
  ConsignmentChannelChanged,
  consignmentChannelChangedText,
  type ConsignmentChannelChangedData,
} from "./emails/ConsignmentEmails.js";
import { consignmentLabel } from "../../src/store/lib/consignmentAgreement.js";
import { CHANNEL_LABELS, CONSIGNMENT_CHANNELS, type ConsignmentChannel } from "../../src/store/lib/consignmentMath.js";
import { addBusinessDays, formatBusinessDate } from "../../src/store/lib/businessDays.js";

// A consignor turning a sales channel off or on from their account
// (consignment_set_channel, agreement Section 3.3): the email record of the
// change, and the push that tells staff what to do: take TCGplayer or eBay
// listings down within 2 Business Days, or that they can list there now.

/** Business Days staff have to take a channel's listings down. */
export const CHANNEL_REMOVAL_BUSINESS_DAYS = 2;

export interface ChannelChange {
  changed: boolean;
  channel: ConsignmentChannel;
  authorized: boolean;
  recordedAt?: string;
  consignmentId: string;
  consignmentNumber: number;
  consignorName: string;
  websiteCopiesRemoved: number;
  channels?: Partial<Record<ConsignmentChannel, boolean>>;
}

/** "Geega Games website and eBay", for the channels still on. */
export function channelList(channels: Partial<Record<ConsignmentChannel, boolean>> | undefined): string {
  const on = CONSIGNMENT_CHANNELS.filter((c) => channels?.[c] === true).map((c) => CHANNEL_LABELS[c]);
  if (on.length === 0) return "none";
  return on.length === 1 ? on[0] : `${on.slice(0, -1).join(", ")} and ${on[on.length - 1]}`;
}

/** When listings on a channel turned off at `atMs` must be down ("YYYY-MM-DD"), or null for the website (immediate). */
export function removalDeadline(channel: ConsignmentChannel, atMs: number): string | null {
  return channel === "website" ? null : addBusinessDays(atMs, CHANNEL_REMOVAL_BUSINESS_DAYS);
}

export async function sendChannelChangeEmail(change: ChannelChange, to: string, approval: string | null): Promise<boolean> {
  const at = new Date(change.recordedAt ?? Date.now());
  const deadline = change.authorized ? null : removalDeadline(change.channel, at.getTime());
  const label = consignmentLabel(change.consignmentNumber);
  const data: ConsignmentChannelChangedData = {
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
    consignorName: change.consignorName,
    consignmentLabel: label,
    channelLabel: CHANNEL_LABELS[change.channel],
    on: change.authorized,
    changedAt: at.toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "long", timeStyle: "short" }),
    removeBy: deadline ? formatBusinessDate(deadline) : null,
    websiteCopiesRemoved: change.websiteCopiesRemoved,
    approval: change.authorized ? approval : null,
    channelsOn: channelList(change.channels),
    accountUrl: `${siteUrl()}/account/consignments`,
  };
  const sent = await sendTrackedEmail({
    emailType: "consignment_channel_changed",
    idempotencyKey: `consignment-channel-${change.consignmentId}-${change.channel}-${at.toISOString()}`,
    to,
    from: ServerEnv.fromOrders(),
    replyTo: ServerEnv.replyTo(),
    subject: `${CHANNEL_LABELS[change.channel]} sales are ${change.authorized ? "on" : "off"} for ${label} — Geega Games`,
    react: React.createElement(ConsignmentChannelChanged, data),
    text: consignmentChannelChangedText(data),
  });
  return sent.status === "sent" || sent.status === "deduped";
}

/** Tell staff, so listings come down (or can go up) on time. */
export async function notifyStaffOfChannelChange(change: ChannelChange): Promise<void> {
  const label = consignmentLabel(change.consignmentNumber);
  const name = CHANNEL_LABELS[change.channel];
  const at = new Date(change.recordedAt ?? Date.now()).getTime();
  const deadline = removalDeadline(change.channel, at);
  let body: string;
  if (change.authorized) {
    body = `${change.consignorName} approved ${name} sales. You can list their accepted cards there.`;
  } else if (deadline) {
    body = `${change.consignorName} turned off ${name}. Take their cards off ${name} by ${formatBusinessDate(deadline)}.`;
  } else {
    body = `${change.consignorName} turned off website sales. ${
      change.websiteCopiesRemoved === 1 ? "1 copy was" : `${change.websiteCopiesRemoved} copies were`
    } taken off the site automatically.`;
  }
  await notifyStaff({
    key: `consignment_channel:${change.consignmentId}:${change.channel}:${at}`,
    kind: "consignment",
    title: `${name} ${change.authorized ? "turned on" : "turned off"} · ${label}`,
    body,
    url: `/admin_dashboard/consignments?id=${change.consignmentId}`,
    tag: `consignment:${change.consignmentId}`,
  });
}
