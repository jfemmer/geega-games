import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { localDate, money, type BizSettings } from "../../utils/business";
import { bizAction, useBizView } from "./bizApi";
import { MoneyField, Muted } from "./BizBits";

interface Benefit {
  id: string;
  kind: "revenue" | "cost_saved" | "time_saved";
  amount_cents: number | null;
  minutes_saved: number | null;
  verified: boolean;
  evidence: string;
  occurred_on: string;
}

interface Project {
  id: string;
  name: string;
  kind: string;
  status: "active" | "paused" | "completed" | "archived";
  category_key: string | null;
  description: string | null;
  success_measure: string | null;
  planned_hours: number | null;
  planned_budget_cents: number | null;
  estimated_monthly_benefit_cents: number | null;
  hours: number;
  recentHours: number;
  laborCents: number;
  directExpensesCents: number;
  investmentCents: number;
  verifiedBenefitCents: number;
  estimatedBenefitCents: number;
  actualRoiPct: number | null;
  breakEvenMonths: number | null;
  benefits: Benefit[];
  flags: string[];
}

interface ProjectsData {
  settings: BizSettings;
  projects: Project[];
}

const KINDS: [string, string][] = [
  ["website", "Website improvement"],
  ["ai_development", "AI development"],
  ["automation", "Business automation"],
  ["seo", "SEO campaign"],
  ["whatnot", "Whatnot preparation"],
  ["printing_3d", "3D printed product"],
  ["product", "New product"],
  ["marketing", "Marketing campaign"],
  ["other", "Other"],
];
const STATUS_TONE = { active: "success", paused: "warning", completed: "info", archived: "neutral" } as const;

export function BizProjects() {
  const toast = useToast();
  const { data, error, reload, setData } = useBizView<ProjectsData>("projects");
  const [editing, setEditing] = useState<Partial<Project> | null>(null);
  const [benefitFor, setBenefitFor] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: string, body: Record<string, unknown>, success: string) {
    setBusy(true);
    try {
      setData(await bizAction<ProjectsData>(action, body));
      toast.success(success);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) {
    return (
      <SectionCard title="Projects">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Projects">
        <TableSkeleton rows={4} cols={4} />
      </SectionCard>
    );
  }

  return (
    <div className="gg-biz-stack">
      <SectionCard title="Projects" action={<Button size="sm" variant="primary" icon="plus" onClick={() => setEditing({ status: "active", kind: "website" })}>New project</Button>}>
        <p className="gg-muted">
          Development time isn't wasted time — but it should pay off. Link timer sessions and expenses to a project, then record what it actually achieved (sales, costs cut, hours saved). Only verified results count toward actual return; your hours are valued at your {money(data.settings.hourlyTargetCents)}/h target, as an economic cost, not an accounting expense.
        </p>
        {data.projects.length === 0 && <p className="gg-muted">No projects yet.</p>}
        <div className="gg-biz-projects">
          {data.projects.map((p) => (
            <article key={p.id} className="gg-card gg-biz-project">
              <header className="gg-biz-project__head">
                <div>
                  <h3>{p.name}</h3>
                  <Muted>{KINDS.find(([k]) => k === p.kind)?.[1] ?? p.kind}</Muted>
                </div>
                <Badge tone={STATUS_TONE[p.status]}>{p.status}</Badge>
              </header>
              {p.flags.map((f) => (
                <p key={f} className="gg-biz-flag gg-biz-flag--block">{f}</p>
              ))}
              <dl className="gg-biz-dl gg-biz-dl--compact">
                <div><dt>Hours</dt><dd>{p.hours.toFixed(1)}{p.planned_hours != null ? ` of ${p.planned_hours}` : ""}</dd></div>
                <div><dt>Your time (at target)</dt><dd>{money(p.laborCents)}</dd></div>
                <div><dt>Direct expenses</dt><dd>{money(p.directExpensesCents)}{p.planned_budget_cents != null ? ` of ${money(p.planned_budget_cents)}` : ""}</dd></div>
                <div><dt>Total invested</dt><dd><strong>{money(p.investmentCents)}</strong></dd></div>
                <div><dt>Verified benefit</dt><dd>{money(p.verifiedBenefitCents)}</dd></div>
                <div><dt>Unverified (estimated)</dt><dd>{money(p.estimatedBenefitCents)}</dd></div>
                <div><dt>Actual return</dt><dd>{p.actualRoiPct == null ? "—" : `${p.actualRoiPct.toFixed(0)}%`}</dd></div>
                <div><dt>Break-even (estimate)</dt><dd>{p.breakEvenMonths == null ? "—" : p.breakEvenMonths === 0 ? "Paid off" : `${p.breakEvenMonths.toFixed(1)} months`}</dd></div>
              </dl>
              {p.success_measure && <p className="gg-muted">Success looks like: {p.success_measure}</p>}
              {p.benefits.length > 0 && (
                <ul className="gg-biz-list">
                  {p.benefits.map((b) => (
                    <li key={b.id}>
                      <span>
                        {b.kind === "time_saved" ? `${b.minutes_saved} min saved` : `${money(b.amount_cents)} ${b.kind === "revenue" ? "revenue" : "saved"}`} <Muted>{b.occurred_on} · {b.evidence}</Muted>
                      </span>
                      <Button size="sm" variant={b.verified ? "ghost" : "secondary"} disabled={busy} onClick={() => void act("benefit.verify", { id: b.id, verified: !b.verified }, b.verified ? "Marked unverified." : "Marked verified.")}>
                        {b.verified ? "Verified ✓" : "Verify"}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="gg-biz-row">
                <Button size="sm" variant="secondary" onClick={() => setBenefitFor(p)}>Record a result</Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>Edit</Button>
              </div>
            </article>
          ))}
        </div>
      </SectionCard>

      {editing && (
        <ProjectModal
          initial={editing}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (body) => {
            if (await act("project.save", body, "Project saved.")) setEditing(null);
          }}
        />
      )}
      {benefitFor && (
        <BenefitModal
          project={benefitFor}
          busy={busy}
          onClose={() => setBenefitFor(null)}
          onSave={async (body) => {
            if (await act("benefit.add", { projectId: benefitFor.id, ...body }, "Result recorded.")) setBenefitFor(null);
          }}
        />
      )}
    </div>
  );
}

function ProjectModal({ initial, busy, onClose, onSave }: { initial: Partial<Project>; busy: boolean; onClose: () => void; onSave: (b: Record<string, unknown>) => void }) {
  const [name, setName] = useState(initial.name ?? "");
  const [kind, setKind] = useState(initial.kind ?? "website");
  const [status, setStatus] = useState(initial.status ?? "active");
  const [description, setDescription] = useState(initial.description ?? "");
  const [success, setSuccess] = useState(initial.success_measure ?? "");
  const [hours, setHours] = useState(initial.planned_hours != null ? String(initial.planned_hours) : "");
  const [budget, setBudget] = useState<number | null>(initial.planned_budget_cents ?? null);
  const [monthly, setMonthly] = useState<number | null>(initial.estimated_monthly_benefit_cents ?? null);
  return (
    <Modal
      open
      onClose={onClose}
      title={initial.id ? "Edit project" : "New project"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!name.trim()}
            onClick={() =>
              onSave({ id: initial.id, name, kind, status, description, successMeasure: success, plannedHours: hours === "" ? null : Number(hours), plannedBudgetCents: budget, estimatedMonthlyBenefitCents: monthly })
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="gg-biz-form">
        <label className="gg-field__label" htmlFor="biz-proj-name">Name</label>
        <input id="biz-proj-name" className="gg-input" value={name} maxLength={120} placeholder="Automated inventory tool" onChange={(e) => setName(e.target.value)} />
        <div className="gg-form-grid">
          <div>
            <label className="gg-field__label" htmlFor="biz-proj-kind">Type</label>
            <select id="biz-proj-kind" className="gg-input" value={kind} onChange={(e) => setKind(e.target.value)}>
              {KINDS.map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="gg-field__label" htmlFor="biz-proj-status">Status</label>
            <select id="biz-proj-status" className="gg-input" value={status} onChange={(e) => setStatus(e.target.value as Project["status"])}>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
              <option value="archived">Archived</option>
            </select>
          </div>
        </div>
        <label className="gg-field__label" htmlFor="biz-proj-success">How will you know it worked?</label>
        <input id="biz-proj-success" className="gg-input" value={success} maxLength={500} placeholder="Cuts listing time from 6 to 2 hours a week" onChange={(e) => setSuccess(e.target.value)} />
        <div className="gg-form-grid">
          <div>
            <label className="gg-field__label" htmlFor="biz-proj-hours">Planned hours</label>
            <input id="biz-proj-hours" className="gg-input" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value.replace(/[^0-9.]/g, ""))} />
          </div>
          <MoneyField label="Spending budget" cents={budget} onChange={setBudget} />
        </div>
        <MoneyField label="Estimated monthly benefit" cents={monthly} onChange={setMonthly} hint="Your estimate, used only for the break-even estimate." />
        <label className="gg-field__label" htmlFor="biz-proj-desc">Notes</label>
        <textarea id="biz-proj-desc" className="gg-input" rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
    </Modal>
  );
}

function BenefitModal({ project, busy, onClose, onSave }: { project: Project; busy: boolean; onClose: () => void; onSave: (b: Record<string, unknown>) => void }) {
  const [kind, setKind] = useState<Benefit["kind"]>("time_saved");
  const [amount, setAmount] = useState<number | null>(null);
  const [minutes, setMinutes] = useState("");
  const [evidence, setEvidence] = useState("");
  const [verified, setVerified] = useState(false);
  const [occurredOn, setOccurredOn] = useState(localDate());
  return (
    <Modal
      open
      onClose={onClose}
      title={`Record a result · ${project.name}`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!evidence.trim() || (kind === "time_saved" ? !Number(minutes) : !amount)}
            onClick={() => onSave({ kind, amountCents: kind === "time_saved" ? null : amount, minutesSaved: kind === "time_saved" ? Number(minutes) : null, evidence, verified, occurredOn })}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="gg-biz-form">
        <select className="gg-input" aria-label="Kind of result" value={kind} onChange={(e) => setKind(e.target.value as Benefit["kind"])}>
          <option value="time_saved">Time saved</option>
          <option value="revenue">Revenue it brought in</option>
          <option value="cost_saved">Cost it cut</option>
        </select>
        {kind === "time_saved" ? (
          <>
            <label className="gg-field__label" htmlFor="biz-ben-min">Minutes saved</label>
            <input id="biz-ben-min" className="gg-input" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />
          </>
        ) : (
          <MoneyField label="Amount" cents={amount} onChange={setAmount} required />
        )}
        <label className="gg-field__label" htmlFor="biz-ben-ev">How do you know?</label>
        <input id="biz-ben-ev" className="gg-input" value={evidence} maxLength={1000} placeholder="Listing 200 cards took 1h 40m vs 4h before (time log)" onChange={(e) => setEvidence(e.target.value)} />
        <label className="gg-field__label" htmlFor="biz-ben-date">Date</label>
        <input id="biz-ben-date" type="date" className="gg-input" value={occurredOn} max={localDate()} onChange={(e) => setOccurredOn(e.target.value)} />
        <label className="gg-check-inline">
          <input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} /> Verified with real data (not an estimate)
        </label>
        <p className="gg-muted">Don't credit a project with revenue unless you can show it caused it.</p>
      </div>
    </Modal>
  );
}
