import { Fragment, useEffect, useMemo, useState } from "react";
import { PageHeader } from "../components/layout/PageHeader";
import { SectionCard } from "../components/ui/Card";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Modal } from "../components/ui/Modal";
import { SearchInput, SelectField } from "../components/ui/Field";
import { Tabs } from "../components/ui/Nav";
import { DataTable, type Column } from "../components/ui/DataTable";
import { TableSkeleton, ErrorState, EmptyState } from "../components/ui/States";
import { useAsync } from "../hooks/useAsync";
import { useToast } from "../hooks/useToast";
import { PARTNER_LINK_DAYS, referralLeadsRepository } from "../repositories/referralLeads.supabase";
import { DeleteLeadSection } from "../components/leads/DeleteLeadSection";
import { ReferralLinksCard } from "../components/leads/ReferralLinksCard";
import {
  LeadSourcePanel,
  PartnerReferralPanel,
  ReferralRewardPanel,
} from "../components/partners/LeadPartnerPanels";
import { leadPartnerCategories } from "../../store/lib/partnerTypes";
import { formatDateTime } from "../utils/format";
import { REFERRAL_LEAD_STATUS_TONE } from "../utils/labels";
import type { ReferralLead, ReferralLeadStatus } from "../types";
import {
  REFERRAL_CONTACT_METHODS,
  REFERRAL_HANDOFF_OPTIONS,
  REFERRAL_LEAD_STATUSES,
  REFERRAL_SIZE_OPTIONS,
  optionLabel,
  referralCategoryLabel,
} from "../../store/lib/referralTypes";

// Partner Leads: sellers of Pokémon and One Piece cards, and video games, from
// the partner-store pages, who asked to be connected with a partner store.
// Each lead goes to one store from its drawer
// ("Partner store": the store and the seller are emailed, and the outcome and
// finder's fee are recorded there). New → Sent to partner → Closed (or back
// to New when a store passes). "Needs more photos" (like the Magic sell
// requests) emails the seller their add-photos link; when they add photos the
// lead comes back to New, or to Sent to partner if a store has it. The
// Referral links card above the list has those pages' addresses to copy or
// share.

type TabKey = "all" | ReferralLeadStatus;

const TABS: { key: TabKey; label: string }[] = [
  { key: "all", label: "All" },
  ...REFERRAL_LEAD_STATUSES.map((s) => ({ key: s.value, label: s.label })),
];

function statusLabel(status: ReferralLeadStatus): string {
  return optionLabel(REFERRAL_LEAD_STATUSES, status) ?? status;
}

function sellerName(lead: ReferralLead): string {
  return [lead.firstName, lead.lastName].filter(Boolean).join(" ");
}

function handoffLabel(handoff: string): string {
  return handoff === "not_sure" ? "Not sure yet" : (optionLabel(REFERRAL_HANDOFF_OPTIONS, handoff) ?? handoff);
}

function contactLabel(method: string): string {
  return optionLabel(REFERRAL_CONTACT_METHODS, method) ?? method;
}

/** Plain-text summary to paste into a text or email, when sending by hand. */
function partnerText(lead: ReferralLead, photoUrls: string[]): string {
  const lines = [
    `${lead.categories.map(referralCategoryLabel).join(", ")} — ${lead.referenceNumber}`,
    "",
    `Name: ${sellerName(lead)}`,
    `Email: ${lead.email}`,
    lead.phone ? `Phone: ${lead.phone}` : null,
    `Best way to reach them: ${contactLabel(lead.preferredContactMethod)}`,
    lead.location ? `Location: ${lead.location}` : null,
    `Meet up or ship: ${handoffLabel(lead.handoff)}`,
    lead.collectionSize ? `How much: ${optionLabel(REFERRAL_SIZE_OPTIONS, lead.collectionSize)}` : null,
    "",
    "What they have:",
    lead.description,
  ];
  if (photoUrls.length > 0) {
    lines.push("", `Photos (links work for ${PARTNER_LINK_DAYS} days):`, ...photoUrls);
  }
  return lines.filter((line) => line !== null).join("\n");
}

export function ReferralLeadsPage({
  query,
  onNavigate,
}: {
  query: URLSearchParams;
  onNavigate?: (to: string) => void;
}) {
  const [tab, setTab] = useState<TabKey>("all");
  const [search, setSearch] = useState("");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<ReferralLead | null>(null);
  // ?lead=<id> opens that lead from the list until it's closed.
  const [deepLinkId, setDeepLinkId] = useState(() => query.get("lead"));

  const repoQuery = useMemo(() => ({ status: tab, search: search.trim() || undefined }), [tab, search]);
  const leads = useAsync(() => referralLeadsRepository.list(repoQuery), [repoQuery]);
  const rows = useMemo(() => leads.data ?? [], [leads.data]);

  useEffect(() => {
    referralLeadsRepository.counts().then(setCounts).catch(() => undefined);
  }, [leads.data]);

  const openLead = selected ?? (deepLinkId ? (rows.find((l) => l.id === deepLinkId) ?? null) : null);

  const columns: Column<ReferralLead>[] = [
    {
      key: "ref",
      header: "Reference",
      render: (l) => (
        <div className="gg-ordercell">
          <span className="gg-ordercell__num">
            {l.status === "new" && <span className="gg-newdot" aria-hidden="true" />}
            {l.referenceNumber}
          </span>
          <span className="gg-ordercell__cust">{sellerName(l)}</span>
        </div>
      ),
    },
    {
      key: "what",
      header: "Selling",
      render: (l) => l.categories.map(referralCategoryLabel).join(", "),
    },
    {
      key: "date",
      header: "Date",
      secondary: true,
      render: (l) => formatDateTime(l.createdAt),
    },
    {
      key: "handoff",
      header: "Meet or ship",
      secondary: true,
      render: (l) => handoffLabel(l.handoff),
    },
    {
      key: "location",
      header: "Location",
      secondary: true,
      render: (l) => l.location || "—",
    },
    {
      key: "photos",
      header: "Photos",
      align: "right",
      secondary: true,
      render: (l) => (l.photoPaths.length > 0 ? l.photoPaths.length : "—"),
    },
    {
      key: "status",
      header: "Status",
      render: (l) => <Badge tone={REFERRAL_LEAD_STATUS_TONE[l.status]}>{statusLabel(l.status)}</Badge>,
    },
  ];

  return (
    <div className="gg-page">
      <PageHeader
        title="Partner Leads"
        description="Sellers of Pokémon cards, One Piece cards and video games — send each one to a partner store."
      />

      <ReferralLinksCard onNavigate={onNavigate} />

      <SectionCard title="Leads">
        <div className="gg-toolbar">
          <SearchInput
            label="Search partner leads"
            placeholder="Name, email, phone, reference or location…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Tabs
          ariaLabel="Filter partner leads"
          active={tab}
          onChange={(k) => setTab(k as TabKey)}
          items={TABS.map((t) => ({ key: t.key, label: t.label, count: counts[t.key] }))}
        />

        {leads.loading ? (
          <TableSkeleton rows={6} cols={7} />
        ) : leads.error ? (
          <ErrorState message="Could not load partner leads." onRetry={leads.reload} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon="users"
            title="No leads match this filter"
            message="Sellers from the partner-store pages (Pokémon, One Piece and video games) will appear here."
          />
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(l) => l.id}
            onRowClick={(l) => setSelected(l)}
            caption="Partner leads"
          />
        )}
      </SectionCard>

      <ReferralLeadDrawer
        lead={openLead}
        onClose={() => {
          setSelected(null);
          setDeepLinkId(null);
        }}
        onStatusChanged={(status) => {
          // Keep the drawer open even if the new status filters it out of the list.
          if (openLead) setSelected({ ...openLead, status });
          leads.reload();
        }}
        onReferralChanged={() => {
          // Sending or recording an outcome moves the lead's status on the server.
          leads.reload();
        }}
        onDeleted={() => {
          setSelected(null);
          setDeepLinkId(null);
          leads.reload();
        }}
      />
    </div>
  );
}

function ReferralLeadDrawer({
  lead,
  onClose,
  onStatusChanged,
  onReferralChanged,
  onDeleted,
}: {
  lead: ReferralLead | null;
  onClose: () => void;
  onStatusChanged: (status: ReferralLeadStatus) => void;
  /** A referral was sent or updated (which can change the lead's status): refresh the list. */
  onReferralChanged: () => void;
  /** The lead was deleted: close the drawer and refresh the list. */
  onDeleted: () => void;
}) {
  const toast = useToast();
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [photosLoading, setPhotosLoading] = useState(false);
  const [savingStatus, setSavingStatus] = useState(false);
  const [copying, setCopying] = useState(false);
  // Bumped when a referral changes, so the reward panel re-reads whether they sold.
  const [referralVersion, setReferralVersion] = useState(0);

  const leadId = lead?.id;
  const photoPaths = lead?.photoPaths;
  useEffect(() => {
    setPhotoUrls([]);
    if (!photoPaths || photoPaths.length === 0) return;
    let cancelled = false;
    setPhotosLoading(true);
    referralLeadsRepository
      .photoUrls(photoPaths)
      .then((urls) => {
        if (!cancelled) setPhotoUrls(urls);
      })
      .finally(() => {
        if (!cancelled) setPhotosLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Re-sign only when a different lead opens, not when its status changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId]);

  if (!lead) return null;

  const name = sellerName(lead);
  const emailSubject = encodeURIComponent(`Your Geega Games request ${lead.referenceNumber}`);

  async function changeStatus(status: ReferralLeadStatus) {
    if (!lead || status === lead.status) return;
    setSavingStatus(true);
    try {
      const { photosRequest } = await referralLeadsRepository.setStatus(lead.id, status);
      onStatusChanged(status);
      if (status !== "needs_more_photos") {
        toast.success(`Marked ${statusLabel(status).toLowerCase()}.`);
      } else if (photosRequest === "sent") {
        toast.success(`Marked needs more photos — emailed ${lead.firstName} a link to add photos.`);
      } else if (photosRequest === "deduped") {
        toast.info(
          `Marked needs more photos. ${lead.firstName} was already asked and hasn't added photos since, so no new email went out.`,
        );
      } else {
        toast.error(
          `Marked needs more photos, but the email to ${lead.firstName} didn't send. Email them from the button above.`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the status.");
    } finally {
      setSavingStatus(false);
    }
  }

  async function copyForPartner() {
    if (!lead) return;
    setCopying(true);
    try {
      // Longer-lived links than the drawer's, since the partner may open them later.
      const urls = await referralLeadsRepository.photoUrls(lead.photoPaths, PARTNER_LINK_DAYS * 24 * 60 * 60);
      await navigator.clipboard.writeText(partnerText(lead, urls));
      toast.success("Copied lead details.");
    } catch {
      toast.error("Couldn't copy to the clipboard. Forward the new-lead email instead.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`Lead ${lead.referenceNumber}`} variant="drawer" size="lg">
      <div className="gg-leaddetail">
        <section className="gg-leaddetail__section">
          <h3>Seller</h3>
          <p>
            <strong>{name}</strong>{" "}
            <Badge tone={REFERRAL_LEAD_STATUS_TONE[lead.status]}>{statusLabel(lead.status)}</Badge>
          </p>
          <p className="gg-card-meta">Submitted {formatDateTime(lead.createdAt)}</p>
          <div className="gg-leaddetail__contactlinks">
            <a className="gg-btn gg-btn-ghost gg-btn-sm" href={`mailto:${lead.email}?subject=${emailSubject}`}>
              <Icon name="mail" size={14} /> {lead.email}
            </a>
            {lead.phone && (
              <>
                <a className="gg-btn gg-btn-ghost gg-btn-sm" href={`tel:${lead.phone}`}>
                  Call {lead.phone}
                </a>
                <a className="gg-btn gg-btn-ghost gg-btn-sm" href={`sms:${lead.phone}`}>
                  Text {lead.phone}
                </a>
              </>
            )}
          </div>
          <p className="gg-card-meta">
            Prefers {contactLabel(lead.preferredContactMethod)}
            {lead.location ? ` · ${lead.location}` : ""}
          </p>
          <p className="gg-card-meta">Meet up or ship: {handoffLabel(lead.handoff)}</p>
        </section>

        <section className="gg-leaddetail__section">
          <h3>What they have</h3>
          <p>
            {lead.categories.map((c, i) => (
              <Fragment key={c}>
                {i > 0 && " "}
                <Badge tone="info">{referralCategoryLabel(c)}</Badge>
              </Fragment>
            ))}
            {lead.collectionSize && (
              <span className="gg-card-meta"> · {optionLabel(REFERRAL_SIZE_OPTIONS, lead.collectionSize)}</span>
            )}
          </p>
          <p style={{ whiteSpace: "pre-wrap" }}>{lead.description}</p>
        </section>

        {lead.photoPaths.length > 0 && (
          <section className="gg-leaddetail__section">
            <h3>Photos ({lead.photoPaths.length})</h3>
            {photosLoading ? (
              <p className="gg-card-meta">Loading photos…</p>
            ) : photoUrls.length === 0 ? (
              <p className="gg-card-meta">Couldn&rsquo;t load the photos. Close and reopen to try again.</p>
            ) : (
              <ul className="gg-leaddetail__photos">
                {photoUrls.map((url, i) => (
                  <li key={url}>
                    <a href={url} target="_blank" rel="noopener noreferrer">
                      <img src={url} alt={`Photo ${i + 1}`} loading="lazy" />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <PartnerReferralPanel
          kind="referral_lead"
          leadId={lead.id}
          leadReference={lead.referenceNumber}
          leadCategories={leadPartnerCategories({ kind: "referral_lead", categories: lead.categories })}
          onChanged={() => {
            setReferralVersion((v) => v + 1);
            onReferralChanged();
          }}
        />

        <LeadSourcePanel source={lead.source} />

        <ReferralRewardPanel
          key={referralVersion}
          kind="referral_lead"
          leadId={lead.id}
          refCode={lead.source.refCode ?? null}
        />

        <section className="gg-leaddetail__section">
          <h3>Status &amp; consent</h3>
          <div className="gg-inline-note gg-inline-note--info">
            <Icon name="checkCircle" size={16} />
            <div>
              Asked to be connected with a partner store (and told the store may pay us a referral fee)
              on {formatDateTime(lead.consentToShareAt)}
              {lead.sourcePath ? ` (from ${lead.sourcePath})` : ""}.
            </div>
          </div>
          {lead.status === "needs_more_photos" && (
            <div className="gg-inline-note gg-inline-note--warning">
              <Icon name="info" size={16} />
              <div>
                Waiting on {lead.firstName} for more photos. When they add some, this lead moves back to
                New — or to Sent to partner if a store has it — and you get a notification.
              </div>
            </div>
          )}
          <div className="gg-form-grid">
            <SelectField
              label="Status"
              value={lead.status}
              disabled={savingStatus}
              onChange={(e) => void changeStatus(e.target.value as ReferralLeadStatus)}
              hint={`Choosing “Needs more photos” emails ${lead.firstName} a link to add photos.`}
            >
              {REFERRAL_LEAD_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </SelectField>
          </div>
          <div className="gg-drawer-actions__buttons">
            <Button variant="secondary" size="sm" icon="copy" loading={copying} onClick={copyForPartner}>
              Copy details (to send by hand)
            </Button>
          </div>
          <p className="gg-card-meta">
            Sending from &ldquo;Partner store&rdquo; above emails the store and the seller and keeps the
            fee record. Copied photo links work for {PARTNER_LINK_DAYS} days.
          </p>
        </section>

        <DeleteLeadSection
          referenceNumber={lead.referenceNumber}
          warning={
            lead.status === "sent_to_partner"
              ? "If you already sent it to a partner store, their copy isn't affected. Fee records are kept."
              : null
          }
          onDelete={async () => {
            try {
              await referralLeadsRepository.remove(lead.id);
              toast.success(`Lead ${lead.referenceNumber} deleted.`);
              onDeleted();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Could not delete the lead.");
            }
          }}
        />
      </div>
    </Modal>
  );
}
