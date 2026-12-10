import { useId, useState, type ReactNode } from "react";
import { Icon, type IconName } from "../../components/ui/Icon";
import { Badge } from "../../components/ui/Badge";
import type { Indicator, IndicatorTone } from "../../utils/business";
import { centsToDollars, dollarsToCents } from "./bizApi";

// Small shared pieces for the Business pages.

export function Kpi({
  label,
  value,
  caption,
  tone = "default",
  icon,
  onClick,
}: {
  label: string;
  value: ReactNode;
  caption?: ReactNode;
  tone?: "default" | "good" | "warn" | "bad" | "brand";
  icon?: IconName;
  onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag className={`gg-card gg-biz-kpi gg-biz-kpi--${tone}`} onClick={onClick} {...(onClick ? { type: "button" as const } : {})}>
      <span className="gg-biz-kpi__label">
        {icon && <Icon name={icon} size={15} />}
        {label}
      </span>
      <span className="gg-biz-kpi__value">{value}</span>
      {caption && <span className="gg-biz-kpi__caption">{caption}</span>}
    </Tag>
  );
}

/** "+12% vs last week" with direction; neutral when there's nothing to compare. */
export function Delta({ now, before, label, invert = false }: { now: number; before: number; label: string; invert?: boolean }) {
  if (before === 0 && now === 0) return <span className="gg-biz-delta">— vs {label}</span>;
  const diff = now - before;
  const pct = before !== 0 ? (diff / Math.abs(before)) * 100 : null;
  const good = invert ? diff < 0 : diff > 0;
  return (
    <span className={`gg-biz-delta ${diff === 0 ? "" : good ? "gg-biz-delta--up" : "gg-biz-delta--down"}`}>
      {diff === 0 ? "No change" : `${diff > 0 ? "▲" : "▼"} ${pct == null ? "new" : `${Math.abs(pct).toFixed(0)}%`}`} vs {label}
    </span>
  );
}

const TONE_BADGE: Record<IndicatorTone, "success" | "warning" | "danger" | "neutral"> = {
  good: "success",
  warn: "warning",
  bad: "danger",
  unknown: "neutral",
};
const TONE_WORD: Record<IndicatorTone, string> = { good: "On track", warn: "Watch", bad: "Off track", unknown: "Not enough data" };

export function IndicatorList({ items }: { items: Indicator[] }) {
  return (
    <ul className="gg-biz-indicators">
      {items.map((i) => (
        <li key={i.key} className={`gg-biz-indicator gg-biz-indicator--${i.tone}`}>
          <div className="gg-biz-indicator__head">
            <span className="gg-biz-indicator__label">{i.label}</span>
            <Badge tone={TONE_BADGE[i.tone]} dot>
              {TONE_WORD[i.tone]}
            </Badge>
          </div>
          <p className="gg-biz-indicator__detail">{i.detail}</p>
        </li>
      ))}
    </ul>
  );
}

export function Flags({ blockers = [], warnings = [] }: { blockers?: string[]; warnings?: string[] }) {
  if (blockers.length === 0 && warnings.length === 0) return null;
  return (
    <div className="gg-biz-flags">
      {blockers.map((b) => (
        <p key={b} className="gg-biz-flag gg-biz-flag--block" role="alert">
          <Icon name="alert" size={15} /> {b}
        </p>
      ))}
      {warnings.map((w) => (
        <p key={w} className="gg-biz-flag">
          <Icon name="info" size={15} /> {w}
        </p>
      ))}
    </div>
  );
}

/** A dollars input that reports cents (null while empty or unreadable). */
export function MoneyField({
  label,
  cents,
  onChange,
  hint,
  required,
  allowNegative = false,
  id: idProp,
}: {
  label: string;
  cents: number | null;
  onChange: (cents: number | null) => void;
  hint?: string;
  required?: boolean;
  allowNegative?: boolean;
  id?: string;
}) {
  const auto = useId();
  const id = idProp ?? auto;
  const [text, setText] = useState(centsToDollars(cents));
  const [bad, setBad] = useState(false);
  return (
    <div className={`gg-field ${bad ? "gg-field--error" : ""}`}>
      <label className="gg-field__label" htmlFor={id}>
        {label}
        {required && <span className="gg-field__req" aria-hidden="true"> *</span>}
      </label>
      <div className="gg-biz-money">
        <span aria-hidden="true">$</span>
        <input
          id={id}
          className="gg-input"
          inputMode="decimal"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            const c = dollarsToCents(e.target.value);
            const ok = e.target.value.trim() === "" || (c != null && (allowNegative || c >= 0));
            setBad(!ok);
            onChange(ok ? c : null);
          }}
          aria-invalid={bad || undefined}
        />
      </div>
      {bad ? <p className="gg-field__error">Enter dollars and cents, like 12.50.</p> : hint ? <p className="gg-field__hint">{hint}</p> : null}
    </div>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <span className="gg-muted">{children}</span>;
}

/** A labelled bar from 0 to 100% (goal progress, allocation). */
export function Meter({ pct, target, label }: { pct: number | null; target?: number; label: string }) {
  const v = Math.max(0, Math.min(pct ?? 0, 100));
  return (
    <div className="gg-biz-meter" role="img" aria-label={`${label}: ${pct == null ? "no data" : `${pct.toFixed(0)}%`}${target != null ? `, target ${target}%` : ""}`}>
      <span className="gg-biz-meter__fill" style={{ width: `${v}%` }} />
      {target != null && <span className="gg-biz-meter__target" style={{ left: `${Math.min(target, 100)}%` }} />}
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const tone =
    status === "verified" || status === "ok" || status === "live" || status === "paid" || status === "confirmed"
      ? "success"
      : status === "pending" || status === "partial" || status === "approved" || status === "stale" || status === "incomplete"
        ? "warning"
        : status === "error" || status === "missing" || status === "rejected"
          ? "danger"
          : status === "estimated"
            ? "purple"
            : "neutral";
  return <Badge tone={tone}>{status.replace(/_/g, " ")}</Badge>;
}
