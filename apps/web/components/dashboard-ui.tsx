"use client";

// Shared pieces for the Dashboard and Analytics pages: response types, data hooks, the period
// selector and the plain SVG/CSS charts. No chart library.

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Lock, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { useOrgKey } from "@/components/session";
import { Badge, Button, Card, EmptyState, Skeleton, cn } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useUrlState } from "@/lib/use-url-state";
import { CHANNELS, DISPOSITIONS, riskLabel, riskTone, typologyLabel } from "@/lib/labels";

// --- Response types (mirror backend/app/api/v1/analytics.py and investigations.alert_out) ----

export type TrendPoint = { day: string; assessed: number; flagged: number; high: number };

export type Overview = {
  days: number;
  assessed: number;
  flagged: number;
  high_risk: number;
  open_alerts: number;
  open_investigations: number;
  /** All money figures are in Ghana cedis (major units), never pesewas. */
  value_at_risk: number;
  confirmed_fraud_value: number;
  confirmed_loss: number;
  prevented_loss: number;
  false_positive_rate: number | null;
  dispositions: Record<string, number>;
  latency_p50_ms: number;
  latency_p95_ms: number;
  trend: TrendPoint[];
  by_channel: { channel: string; assessed: number; flagged: number }[];
  by_typology: { typology: string; label: string; count: number }[];
  integration: { active_keys: number; last_event_at: string | null; errors_24h: number };
};

export type TypologyPerformance = {
  typology: string;
  label: string;
  true_positives: number;
  false_positives: number;
  missed: number;
  precision: number | null;
  recall: number | null;
};

export type Performance = {
  days: number;
  by_typology: TypologyPerformance[];
  alerts_closed: number;
  median_hours_to_close: number;
  note: string;
};

export type AlertSummary = {
  id: string;
  reference: string;
  title: string | null;
  status: string;
  risk_level: string | null;
  risk_score: number | null;
  typology: string | null;
  typology_label: string | null;
  amount_at_risk: number;
  transactions: number;
  account: { id: string; ref_hint: string | null } | null;
  assignee: string | null;
  created_at: string;
};

export type AlertPage = { items: AlertSummary[]; total: number; page: number; page_size: number };

// --- Period ------------------------------------------------------------------------------------

export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

/** The selected reporting period, kept in the URL (?days=) so views can be shared. */
export function usePeriod(fallback: Period = 30): [Period, (p: Period) => void] {
  const url = useUrlState();
  const raw = Number(url.get("days"));
  const days = (PERIODS as readonly number[]).includes(raw) ? (raw as Period) : fallback;
  return [days, (p) => url.set({ days: p === fallback ? null : String(p) })];
}

export function PeriodSelector({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label="Reporting period"
      className="inline-flex rounded-[var(--radius-control)] border border-border-strong bg-surface p-0.5 shadow-sm"
    >
      {PERIODS.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={value === p}
          onClick={() => onChange(p)}
          className={cn(
            "h-8 rounded-[8px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors",
            value === p ? "bg-primary text-white" : "text-muted hover:bg-surface-2 hover:text-fg",
          )}
        >
          {p} days
        </button>
      ))}
    </div>
  );
}

// --- Data hooks --------------------------------------------------------------------------------

export function useOverview(days: number, enabled = true) {
  return useQuery({
    queryKey: useOrgKey("analytics", "overview", days),
    queryFn: () => api<Overview>("/analytics/overview", { query: { days } }),
    enabled,
    staleTime: 30_000,
  });
}

export function usePerformance(days: number, enabled = true) {
  return useQuery({
    queryKey: useOrgKey("analytics", "performance", days),
    queryFn: () => api<Performance>("/analytics/performance", { query: { days } }),
    enabled,
    staleTime: 60_000,
  });
}

export function useNewAlerts(enabled = true) {
  return useQuery({
    queryKey: useOrgKey("alerts", "dashboard-new"),
    queryFn: () => api<AlertPage>("/alerts", { query: { status: "new", page_size: 5 } }),
    enabled,
    staleTime: 15_000,
  });
}

// --- Formatting --------------------------------------------------------------------------------

const DASH = "—";

export function num(n: number | null | undefined) {
  return n === null || n === undefined ? DASH : n.toLocaleString("en-GB");
}

/** Ghana cedis from a major-unit amount, e.g. 350 → "GH₵350.00". */
export function cedis(n: number | null | undefined) {
  if (n === null || n === undefined) return DASH;
  return `GH₵${n.toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A 0–1 ratio as a percentage. */
export function pct(r: number | null | undefined, digits = 1) {
  if (r === null || r === undefined || Number.isNaN(r)) return DASH;
  return `${(r * 100).toFixed(digits)}%`;
}

export function ratio(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

export function channelLabel(c: string | null | undefined) {
  return (c && CHANNELS[c]) || (c ? c.replaceAll("_", " ") : "Not recorded");
}

export function dispositionLabel(d: string) {
  return DISPOSITIONS.find((x) => x.value === d)?.label ?? d.replaceAll("_", " ");
}

// --- States ------------------------------------------------------------------------------------

export function NoAccess({ what }: { what: string }) {
  return (
    <Card>
      <EmptyState
        icon={<Lock className="size-5" />}
        title="You don't have access to this"
        description={`Your role doesn't include ${what}. Ask a workspace owner or admin if you need it.`}
      />
    </Card>
  );
}

export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <Card>
      <EmptyState
        icon={<AlertTriangle className="size-5" />}
        title="We couldn't load these figures"
        description={errorMessage(error)}
        action={
          <Button variant="secondary" size="sm" onClick={onRetry}>
            <RotateCw className="size-3.5" aria-hidden />
            Try again
          </Button>
        }
      />
    </Card>
  );
}

export function StatGridSkeleton({ count, className }: { count: number; className?: string }) {
  return (
    <div className={cn("grid gap-4", className)}>
      {Array.from({ length: count }, (_, i) => (
        <Card key={i} className="space-y-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-7 w-20" />
          <Skeleton className="h-3 w-32" />
        </Card>
      ))}
    </div>
  );
}

export function CardSkeleton({ className }: { className?: string }) {
  return (
    <Card className="space-y-4">
      <Skeleton className="h-4 w-40" />
      <Skeleton className={cn("h-48 w-full", className)} />
    </Card>
  );
}

export function RiskBadge({ level, score }: { level: string | null; score?: number | null }) {
  return (
    <Badge tone={riskTone(level)} dot>
      {riskLabel(level)}
      {score !== null && score !== undefined && <span className="tabular-nums opacity-80">{score}</span>}
    </Badge>
  );
}

// --- Money -------------------------------------------------------------------------------------

const MONEY_ITEMS: {
  key: "value_at_risk" | "confirmed_fraud_value" | "confirmed_loss" | "prevented_loss";
  label: string;
  hint: string;
  accent: string;
}[] = [
  {
    key: "value_at_risk",
    label: "Value at risk",
    hint: "Total amount of transactions scored high or critical. Suspicious, not a loss.",
    accent: "bg-high",
  },
  {
    key: "confirmed_fraud_value",
    label: "Confirmed fraud value",
    hint: "Amount of transactions your team has marked as confirmed fraud.",
    accent: "bg-critical",
  },
  {
    key: "confirmed_loss",
    label: "Confirmed loss",
    hint: "Money actually lost, as recorded on closed investigations.",
    accent: "bg-critical",
  },
  {
    key: "prevented_loss",
    label: "Prevented loss",
    hint: "Money recorded as stopped or recovered on closed investigations.",
    accent: "bg-success",
  },
];

/** The four value figures, deliberately shown side by side and never added together. */
export function MoneyRow({ data, days }: { data: Overview; days: number }) {
  return (
    <section aria-labelledby="money-heading" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="money-heading" className="text-[15px] font-semibold text-fg">
          Value figures, last {days} days
        </h2>
        <p className="text-xs text-subtle">These measure different things and are never added together.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {MONEY_ITEMS.map((m) => (
          <Card key={m.key} className="relative overflow-hidden">
            <span className={cn("absolute inset-y-0 left-0 w-1", m.accent)} aria-hidden />
            <p className="text-[13px] font-medium text-muted">{m.label}</p>
            <p className="mt-2 font-heading text-[22px] leading-tight font-semibold tracking-tight break-words text-fg tabular-nums">
              {cedis(data[m.key])}
            </p>
            <p className="mt-2 text-xs text-subtle">{m.hint}</p>
          </Card>
        ))}
      </div>
    </section>
  );
}

// --- Bars --------------------------------------------------------------------------------------

/** A labelled horizontal bar for ranked lists. */
export function BarRow({
  label,
  value,
  max,
  display,
  sub,
  barClass = "bg-primary",
}: {
  label: ReactNode;
  value: number;
  max: number;
  display?: ReactNode;
  sub?: ReactNode;
  barClass?: string;
}) {
  const width = max > 0 && value > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <li className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate text-fg">{label}</span>
        <span className="shrink-0 text-right tabular-nums text-muted">
          {display ?? value.toLocaleString("en-GB")}
          {sub && <span className="ml-1.5 text-xs text-subtle">{sub}</span>}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
        <div className={cn("h-full rounded-full", barClass)} style={{ width: `${width}%` }} />
      </div>
    </li>
  );
}

export function TypologyBars({ items }: { items: Overview["by_typology"] }) {
  if (items.length === 0) {
    return <p className="py-6 text-center text-sm text-muted">No flagged transactions in this period.</p>;
  }
  const max = Math.max(...items.map((t) => t.count));
  return (
    <ul className="space-y-3.5">
      {items.map((t) => (
        <BarRow key={t.typology} label={t.label || typologyLabel(t.typology)} value={t.count} max={max} barClass="bg-high" />
      ))}
    </ul>
  );
}

export function ChannelVolumeBars({ items }: { items: Overview["by_channel"] }) {
  if (items.length === 0) {
    return <p className="py-6 text-center text-sm text-muted">No transactions assessed in this period.</p>;
  }
  const sorted = [...items].sort((a, b) => b.assessed - a.assessed);
  const max = Math.max(...sorted.map((c) => c.assessed));
  return (
    <ul className="space-y-3.5">
      {sorted.map((c) => (
        <BarRow
          key={c.channel ?? "none"}
          label={channelLabel(c.channel)}
          value={c.assessed}
          max={max}
          sub={`${num(c.flagged)} flagged`}
        />
      ))}
    </ul>
  );
}

/** Share of each channel's assessed transactions that were flagged (score 40 or above). */
export function ChannelRateBars({ items }: { items: Overview["by_channel"] }) {
  const rows = items
    .filter((c) => c.assessed > 0)
    .map((c) => ({ ...c, rate: c.flagged / c.assessed }))
    .sort((a, b) => b.rate - a.rate);
  if (rows.length === 0) {
    return <p className="py-6 text-center text-sm text-muted">No transactions assessed in this period.</p>;
  }
  return (
    <ul className="space-y-3.5">
      {rows.map((c) => (
        <BarRow
          key={c.channel ?? "none"}
          label={channelLabel(c.channel)}
          value={c.rate}
          max={1}
          display={pct(c.rate)}
          sub={`${num(c.flagged)} of ${num(c.assessed)}`}
          barClass={c.rate >= 0.2 ? "bg-critical" : c.rate >= 0.05 ? "bg-warning" : "bg-primary"}
        />
      ))}
    </ul>
  );
}

const DISPOSITION_COLOURS: Record<string, string> = {
  confirmed_fraud: "bg-critical",
  false_positive: "bg-warning",
  legitimate_unusual: "bg-primary",
  insufficient_evidence: "bg-subtle",
  duplicate: "bg-border-strong",
};

export function DispositionBreakdown({ dispositions }: { dispositions: Record<string, number> }) {
  const entries = Object.entries(dispositions)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  if (total === 0) {
    return <p className="py-6 text-center text-sm text-muted">No alerts were closed with a disposition in this period.</p>;
  }
  return (
    <div className="space-y-4">
      <div className="flex h-3 overflow-hidden rounded-full bg-surface-2" aria-hidden>
        {entries.map(([d, n]) => (
          <div
            key={d}
            className={DISPOSITION_COLOURS[d] ?? "bg-muted"}
            style={{ width: `${(n / total) * 100}%` }}
          />
        ))}
      </div>
      <ul className="space-y-2">
        {entries.map(([d, n]) => (
          <li key={d} className="flex items-center justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              <span className={cn("size-2.5 shrink-0 rounded-sm", DISPOSITION_COLOURS[d] ?? "bg-muted")} aria-hidden />
              <span className="truncate text-fg">{dispositionLabel(d)}</span>
            </span>
            <span className="shrink-0 tabular-nums text-muted">
              {num(n)} <span className="text-xs text-subtle">({pct(n / total, 0)})</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// --- Trend chart -------------------------------------------------------------------------------

const SERIES = [
  { key: "assessed", label: "Assessed", colour: "var(--primary)", dot: "bg-primary" },
  { key: "flagged", label: "Flagged", colour: "var(--warning)", dot: "bg-warning" },
  { key: "high", label: "High or critical", colour: "var(--critical)", dot: "bg-critical" },
] as const;

/** Fill missing days with zeros so the x-axis is continuous across the whole period. */
function fillDays(points: TrendPoint[], days: number): TrendPoint[] {
  const byDay = new Map(points.map((p) => [p.day, p]));
  const out: TrendPoint[] = [];
  const today = new Date();
  const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(end - i * 86_400_000).toISOString().slice(0, 10);
    out.push(byDay.get(day) ?? { day, assessed: 0, flagged: 0, high: 0 });
  }
  return out;
}

const shortDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const fmtDay = (iso: string) => shortDay.format(new Date(`${iso}T00:00:00Z`));

function niceMax(n: number) {
  if (n <= 4) return 4;
  const mag = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * mag * 4 >= n) ?? 10;
  return step * mag * 4;
}

export function TrendChart({ points, days }: { points: TrendPoint[]; days: number }) {
  const data = fillDays(points, days);
  const total = data.reduce((s, p) => s + p.assessed, 0);
  if (total === 0) {
    return <p className="py-16 text-center text-sm text-muted">No transactions assessed in this period yet.</p>;
  }

  const W = 640;
  const H = 220;
  const max = niceMax(Math.max(...data.map((p) => p.assessed)));
  const n = data.length;
  const x = (i: number) => (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - (v / max) * H;
  const path = (key: (typeof SERIES)[number]["key"]) =>
    data.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(" ");
  const area = `${path("assessed")} L${x(n - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  // About five evenly spaced date labels; always end on the latest day.
  const labelEvery = Math.max(1, Math.ceil((n - 1) / 4));
  const labelIdx: number[] = [];
  for (let i = 0; i < n - 1; i += labelEvery) if (n - 1 - i >= labelEvery / 2 || i === 0) labelIdx.push(i);
  if (n > 1 || labelIdx.length === 0) labelIdx.push(n - 1);
  const totals = SERIES.map((s) => ({ ...s, total: data.reduce((acc, p) => acc + p[s.key], 0) }));

  return (
    <figure className="space-y-3">
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        {totals.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-2 text-[13px] text-muted">
            <span className={cn("size-2.5 rounded-full", s.dot)} aria-hidden />
            {s.label}
            <span className="font-medium tabular-nums text-fg">{num(s.total)}</span>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <div className="relative w-9 shrink-0 text-right text-[11px] tabular-nums text-subtle" style={{ height: H }} aria-hidden>
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - t / max) * 100}%` }}>
              {t.toLocaleString("en-GB")}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="block w-full overflow-visible"
            style={{ height: H }}
            role="img"
            aria-label={`Daily assessments over the last ${days} days: ${totals
              .map((s) => `${s.label.toLowerCase()} ${s.total}`)
              .join(", ")}.`}
          >
            {ticks.map((t) => (
              <line
                key={t}
                x1={0}
                x2={W}
                y1={y(t)}
                y2={y(t)}
                stroke="var(--border)"
                strokeDasharray={t === 0 ? undefined : "3 4"}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <path d={area} fill="var(--primary)" opacity={0.08} />
            {SERIES.map((s) => (
              <path
                key={s.key}
                d={path(s.key)}
                fill="none"
                stroke={s.colour}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {data.map((p, i) => {
              const w = n === 1 ? W : W / (n - 1);
              return (
                <rect key={p.day} x={x(i) - w / 2} y={0} width={w} height={H} fill="transparent">
                  <title>
                    {`${fmtDay(p.day)}: ${p.assessed} assessed, ${p.flagged} flagged, ${p.high} high or critical`}
                  </title>
                </rect>
              );
            })}
          </svg>
          <div className="relative mt-2 h-4 text-[11px] text-subtle" aria-hidden>
            {labelIdx.map((i) => (
              <span
                key={data[i].day}
                className={cn(
                  "absolute whitespace-nowrap",
                  i === 0 ? "left-0" : i === n - 1 ? "right-0" : "-translate-x-1/2",
                )}
                style={i === 0 || i === n - 1 ? undefined : { left: `${(x(i) / W) * 100}%` }}
              >
                {fmtDay(data[i].day)}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="text-xs text-subtle">
        Flagged means a risk score of 40 or more. Hover a day for its figures.
      </figcaption>
    </figure>
  );
}

// --- Misc --------------------------------------------------------------------------------------

/** A small label/value tile used inside cards (latency, integration health). */
export function MiniStat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "warning" | "success" | "critical";
}) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium text-muted">{label}</p>
      <p
        className={cn(
          "mt-1 font-heading text-lg font-semibold tabular-nums",
          tone === "warning" ? "text-warning-text" : tone === "critical" ? "text-critical-text" : tone === "success" ? "text-success-text" : "text-fg",
        )}
      >
        {value}
      </p>
      {hint && <p className="mt-0.5 text-xs text-subtle">{hint}</p>}
    </div>
  );
}
