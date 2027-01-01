import { useCallback, useEffect, useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { ErrorState, Spinner } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { CHANNEL_LABELS, CONSIGNMENT_CHANNELS } from "../../../store/lib/consignmentMath";
import { ACKNOWLEDGMENTS, DECLINE_INSURANCE_ACK } from "../../../store/lib/consignmentAgreement";
import { CONSIGNMENT_STATUS_LABELS, consignmentAdminApi, type ConsignmentDetail } from "./consignmentAdminApi";
import { ReceiveCardsPanel } from "./ReceiveCardsPanel";
import { ConsignmentLotsPanel } from "./ConsignmentLotsPanel";
import { ConsignmentSalesPanel } from "./ConsignmentSalesPanel";

// One consignment: its consignor, status, the agreement invitations sent
// (with send, resend and cancel, and sending an updated agreement to a
// consignor who already signed), each signing record with its signed PDF,
// the channels and insurance in force with every change, and the cards:
// receiving batches and inspection.

const SOURCE_LABELS: Record<string, string> = {
  signature: "at signing",
  consignor_request: "by the consignor in their account",
  staff_on_consignor_request: "by staff, at the consignor's request",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "—");

export function ConsignmentDetailPanel({ id, onBack, onChanged }: { id: string; onBack: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<ConsignmentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastLink, setLastLink] = useState<string | null>(null);
  const [receiving, setReceiving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await consignmentAdminApi.detail(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the consignment.");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <Spinner label="Loading consignment" />;

  const { consignment: c, consignor: p, agreements, signatures, elections, insuranceHistory = [], channelHistory = [], versions = [], batches = [], lots = [], lotEvents = [] } = data;
  const { sales = [], payouts = [], lotQuantities = [] } = data;
  const canReceive = Boolean(c.signed_at) && ["signed", "inventory_received", "active"].includes(c.status);
  const selling = {
    quantities: lotQuantities,
    onSiteByLot: Object.fromEntries(lotQuantities.map((q) => [q.lot_id, q.on_sale])),
    approved: {
      website: elections?.channels.website === true,
      tcgplayer: elections?.channels.tcgplayer === true,
      ebay: elections?.channels.ebay === true,
    },
    canSell: canReceive,
  };
  const refresh = async () => {
    await load();
    onChanged();
  };
  const open = agreements.find((a) => a.status === "pending");
  const inForce = agreements.find((a) => a.status === "signed" && !a.superseded_at) ?? null;
  const ended = c.status === "terminated" || c.status === "closed";
  // Before signing: send or resend. After: send an updated agreement (Section 8.5).
  const canSend = c.status === "draft" || c.status === "awaiting_signature" || (inForce !== null && !ended);
  const versionNumber = (id: string | undefined) => versions.find((v) => v.id === id)?.version_number ?? null;
  const published = versions.find((v) => v.status === "published") ?? null;
  const signedVersion = versionNumber(inForce?.version_id);
  const newerPublished = inForce && published && published.id !== inForce.version_id ? published.version_number : null;
  const replacedBy = (id: string | null | undefined) => versionNumber(agreements.find((a) => a.id === id)?.version_id);

  return (
    <div className="gg-cs">
      <div className="gg-btn-row">
        <Button variant="ghost" icon="chevronLeft" onClick={onBack}>
          All consignments
        </Button>
      </div>

      <SectionCard
        title={`${c.label} · ${p.legal_name}`}
        action={<Badge tone={c.status === "awaiting_signature" ? "warning" : c.signed_at ? "success" : "neutral"}>{CONSIGNMENT_STATUS_LABELS[c.status]}</Badge>}
      >
        <dl className="gg-cn-facts">
          <div>
            <dt>Email</dt>
            <dd>
              {p.email} {p.user_id ? <Badge tone="info">Has an account</Badge> : <Badge tone="neutral">No account yet</Badge>}
            </dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>{p.phone ?? "—"}</dd>
          </div>
          <div>
            <dt>Mailing address</dt>
            <dd>{[p.address_line1, p.address_line2, [p.city, p.state_code].filter(Boolean).join(", "), p.postal_code].filter(Boolean).join(" · ") || "—"}</dd>
          </div>
          <div>
            <dt>State of residence</dt>
            <dd>{p.state_code ?? "—"}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>
              {when(c.created_at)}
              {c.created_by ? ` by ${c.created_by}` : ""}
            </dd>
          </div>
          <div>
            <dt>Term</dt>
            <dd>{c.term_started_at ? `${c.initial_term_days} days from ${when(c.term_started_at)}` : `${c.initial_term_days} days, starts when accepted cards are posted`}</dd>
          </div>
          {c.admin_notes && (
            <div>
              <dt>Internal notes</dt>
              <dd className="gg-cn-pre">{c.admin_notes}</dd>
            </div>
          )}
        </dl>
      </SectionCard>

      <SectionCard
        title="Agreement"
        action={
          canSend ? (
            <Button
              variant="primary"
              icon="mail"
              loading={busy === "send"}
              onClick={() => {
                if (
                  inForce &&
                  !window.confirm(
                    `Send ${p.legal_name} the updated agreement to sign? Their signed agreement stays in force until they sign the new one, and if they never sign, it continues.`,
                  )
                ) {
                  return;
                }
                void run("send", async () => {
                  const r = await consignmentAdminApi.invite(c.id);
                  setLastLink(r.signUrl);
                  if (r.emailed) toast.success(`${r.revision ? "Updated agreement" : "Agreement"} emailed to ${p.email}.`);
                  else toast.error("The invitation was created, but the email didn't go out. Copy the link below and send it yourself.");
                });
              }}
            >
              {inForce ? (open ? "Send a new link to the update" : "Send updated agreement") : open ? "Send a new link" : "Send agreement"}
            </Button>
          ) : undefined
        }
      >
        {lastLink && (
          <div className="gg-cn-link">
            <p>
              Signing link (shown once; it works only for {p.email}):
            </p>
            <code>{lastLink}</code>
            <Button
              size="sm"
              icon="copy"
              onClick={() => {
                void navigator.clipboard?.writeText(lastLink).then(() => toast.success("Link copied."));
              }}
            >
              Copy link
            </Button>
          </div>
        )}
        {newerPublished && !open && (
          <p className="gg-cs-note">
            Version {newerPublished} is published; {p.legal_name} signed version {signedVersion ?? "an earlier one"}. Their signed agreement stays in force
            until they sign the new one. Send it if the change affects them.
          </p>
        )}
        {agreements.length === 0 ? (
          <p className="gg-muted">
            No agreement sent yet. Sending emails {p.email} a link to review and sign the published agreement, filled in with today's rates. Cards
            can't be listed until it's signed.
          </p>
        ) : (
          <table className="gg-cs-table">
            <thead>
              <tr>
                <th scope="col">Sent</th>
                <th scope="col">Version</th>
                <th scope="col">Status</th>
                <th scope="col">Details</th>
                <th scope="col">
                  <span className="gg-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {agreements.map((a) => (
                <tr key={a.id}>
                  <td>
                    {when(a.invited_at)}
                    {a.invited_by ? <span className="gg-cs-note">by {a.invited_by}</span> : null}
                  </td>
                  <td>{versionNumber(a.version_id) ?? "—"}</td>
                  <td>
                    <Badge tone={a.superseded_at ? "neutral" : a.status === "signed" ? "success" : a.status === "pending" ? "warning" : "neutral"}>
                      {a.superseded_at ? "Replaced" : a.status === "pending" ? (inForce ? "Update awaiting signature" : "Awaiting signature") : a.status === "signed" ? "Signed, in force" : "Cancelled"}
                    </Badge>
                  </td>
                  <td>
                    {a.status === "pending" && <>Link expires {when(a.invite_expires_at)}. {a.last_emailed_at ? `Emailed ${when(a.last_emailed_at)}.` : "Not emailed."}</>}
                    {a.status === "signed" && <>Signed {when(a.signed_at)}</>}
                    {a.superseded_at && (
                      <>
                        {" "}
                        · replaced {when(a.superseded_at)}
                        {replacedBy(a.superseded_by) ? ` by version ${replacedBy(a.superseded_by)}` : ""}; still governs sales made before then
                      </>
                    )}
                    {a.status === "void" && (
                      <>
                        {a.void_reason} ({when(a.voided_at)}
                        {a.voided_by ? `, ${a.voided_by}` : ""})
                      </>
                    )}
                    <span className="gg-cs-note">Agreement SHA-256 {a.rendered_sha256.slice(0, 16)}…</span>
                  </td>
                  <td>
                    {a.status === "pending" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={busy === `void-${a.id}`}
                        onClick={() => {
                          const reason = window.prompt("Why are you cancelling this invitation? (Kept in the record.)");
                          if (!reason?.trim()) return;
                          void run(`void-${a.id}`, async () => {
                            await consignmentAdminApi.voidAgreement(a.id, reason.trim());
                            toast.success("Invitation cancelled. Its link no longer works.");
                          });
                        }}
                      >
                        Cancel
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </SectionCard>

      {signatures.map((s) => {
        const signedAgreement = agreements.find((a) => a.id === s.agreement_id);
        const version = versionNumber(signedAgreement?.version_id);
        return (
          <SectionCard
            key={s.id}
            title={`Signing record${version ? ` · version ${version}` : ""}${signedAgreement?.superseded_at ? " (replaced)" : ""}`}
            action={
              <div className="gg-btn-row">
                <Button
                  size="sm"
                  icon="download"
                  loading={busy === `pdf-${s.id}`}
                  onClick={() =>
                    void run(`pdf-${s.id}`, async () => {
                      const tab = window.open("", "_blank");
                      try {
                        const url = await consignmentAdminApi.pdfUrl(s.id);
                        if (tab) tab.location.href = url;
                        else window.location.href = url;
                      } catch (e) {
                        tab?.close();
                        throw e;
                      }
                    })
                  }
                >
                  Signed PDF
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="mail"
                  loading={busy === `resend-${s.id}`}
                  onClick={() =>
                    void run(`resend-${s.id}`, async () => {
                      const r = await consignmentAdminApi.resendSignedCopy(s.id);
                      if (r.emailed) toast.success(`Signed copy emailed to ${s.signer_email}.`);
                      else toast.error("The email didn't go out. Try again later.");
                    })
                  }
                >
                  Email copy again
                </Button>
              </div>
            }
          >
            <dl className="gg-cn-facts">
              <div>
                <dt>Signed by</dt>
                <dd>
                  {s.legal_name} (typed signature "{s.typed_signature}")
                </dd>
              </div>
              <div>
                <dt>Account email</dt>
                <dd>{s.signer_email}</dd>
              </div>
              <div>
                <dt>Signed at</dt>
                <dd>{when(s.signed_at)}</dd>
              </div>
              <div>
                <dt>IP and browser</dt>
                <dd>
                  {s.ip ?? "—"} · <span className="gg-cs-note">{s.user_agent ?? "—"}</span>
                </dd>
              </div>
              <div>
                <dt>Sales channels</dt>
                <dd>{CONSIGNMENT_CHANNELS.map((ch) => `${CHANNEL_LABELS[ch]}: ${s.channels[ch] ? "Yes" : "No"}`).join(" · ")}</dd>
              </div>
              <div>
                <dt>Additional insurance</dt>
                <dd>
                  {s.additional_insurance ? (
                    "Approved (Option A)"
                  ) : (
                    <Badge tone="warning">Declined (Option B): consignor accepted the risk</Badge>
                  )}
                </dd>
              </div>
              <div>
                <dt>Acknowledgments</dt>
                <dd>
                  All {ACKNOWLEDGMENTS.length} ticked
                  {s.acknowledgments?.[DECLINE_INSURANCE_ACK.key] === true && ", plus the separate confirmation for declining insurance"}
                </dd>
              </div>
              <div>
                <dt>Fingerprints</dt>
                <dd className="gg-cn-hash">
                  Agreement {s.agreement_sha256}
                  <br />
                  Record {s.record_sha256}
                  <br />
                  PDF {s.pdf_sha256 ?? "not made yet"}
                </dd>
              </div>
              <div>
                <dt>Copy emailed</dt>
                <dd>{s.emailed_at ? when(s.emailed_at) : "Not yet"}</dd>
              </div>
            </dl>
          </SectionCard>
        );
      })}

      {elections && signatures.length > 0 && (
        <SectionCard title="Channels and insurance in force">
          <p className="gg-muted">
            {CONSIGNMENT_CHANNELS.map((ch) => `${CHANNEL_LABELS[ch]} ${elections.channels[ch] ? "approved" : "declined"}`).join(", ")}; additional
            insurance {elections.additionalInsurance ? "approved" : "declined"}.
          </p>
          {channelHistory.length > 0 && (
            <details className="gg-cs-history">
              <summary>Channel answers and changes ({channelHistory.length})</summary>
              <ul>
                {channelHistory.map((e) => (
                  <li key={e.id}>
                    {when(e.recorded_at)}: {CHANNEL_LABELS[e.channel]} {e.authorized ? "on" : "off"} · {SOURCE_LABELS[e.source]}
                    {e.recorded_by ? ` (${e.recorded_by})` : ""}
                    {e.note && <span className="gg-cs-note"> · confirmed: “{e.note}”</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {insuranceHistory.length > 0 && (
            <details className="gg-cs-history">
              <summary>Insurance choices and changes ({insuranceHistory.length})</summary>
              <ul>
                {insuranceHistory.map((e) => (
                  <li key={e.id}>
                    {when(e.recorded_at)}: {e.additional_insurance ? "approved" : "declined"} · {SOURCE_LABELS[e.source]}
                    {e.recorded_by ? ` (${e.recorded_by})` : ""}
                    {e.risk_acknowledgment && <span className="gg-cs-note"> · confirmed: “{e.risk_acknowledgment}”</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </SectionCard>
      )}
      <SectionCard
        title="Cards"
        action={
          canReceive && !receiving ? (
            <Button variant="primary" icon="package" onClick={() => setReceiving(true)}>
              Receive cards
            </Button>
          ) : undefined
        }
      >
        {receiving && (
          <ReceiveCardsPanel
            consignmentId={c.id}
            onCancel={() => setReceiving(false)}
            onReceived={() => {
              setReceiving(false);
              void load();
              onChanged();
            }}
          />
        )}
        {!receiving && lots.length === 0 && (
          <p className="gg-muted">
            {canReceive
              ? "No cards received yet. Use Receive cards when the consignor's cards arrive."
              : "Cards can be received once the consignor has signed the agreement."}
          </p>
        )}
        {lots.length > 0 && (
          <ConsignmentLotsPanel consignmentId={c.id} batches={batches} lots={lots} events={lotEvents} onChanged={refresh} selling={selling} />
        )}
        {lots.some((l) => l.status === "accepted") && !selling.approved.website && (
          <p className="gg-cs-note">
            The consignor didn't approve website sales, so accepted cards are sold on {[selling.approved.tcgplayer && "TCGplayer", selling.approved.ebay && "eBay"].filter(Boolean).join(" or ") || "no channel yet"} and recorded here.
          </p>
        )}
      </SectionCard>

      {(sales.length > 0 || payouts.length > 0 || lots.some((l) => l.status === "listed" || l.status === "sold")) && (
        <SectionCard title="Sales and payouts">
          <ConsignmentSalesPanel consignmentId={c.id} sales={sales} payouts={payouts} lots={lots} onChanged={refresh} />
        </SectionCard>
      )}
    </div>
  );
}
