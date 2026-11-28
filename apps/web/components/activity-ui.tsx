"use client";

// Shared pieces for transaction monitoring and account / beneficiary investigation.
// Customer references are pseudonymised by the backend: we only ever show hints like "…3456".

import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  CircleAlert,
  Gauge,
  KeyRound,
  LogIn,
  Smartphone,
  UserCog,
  UserPlus,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useOrgKey } from "@/components/session";
import { Badge, Callout, Input, Skeleton, Table, Td, Th, cn } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  ACTIONS,
  CHANNELS,
  CONFIDENCE,
  RISK_LEVELS,
  SEVERITY_TONE,
  TRANSACTION_TYPES,
  riskLabel,
  riskTone,
  type Tone,
} from "@/lib/labels";

// --- Types (mirror backend/app/api/v1/activity.py) -------------------------------------------

export type PageOf<T> = { items: T[]; total: number; page: number; page_size: number };

export type AccountRef = { id: string; ref_hint: string; type: string };
export type BeneficiaryRef = {
  id: string;
  ref_hint: string;
  kind: string;
  account_id: string | null;
};

export type TxRow = {
  id: string;
  transaction_ref: string;
  occurred_at: string;
  account: AccountRef;
  beneficiary: BeneficiaryRef | null;
  direction: string;
  amount: number;
  currency: string;
  channel: string;
  transaction_type: string;
  status: string;
  institution_decision: string | null;
  outcome: string | null;
  risk_score: number | null;
  risk_level: string | null;
  recommended_action: string | null;
  typology: string | null;
  typology_label: string | null;
  alert: { id: string; reference: string; status: string } | null;
};

export type Signal = {
  code?: string;
  name: string;
  family?: string;
  family_label?: string;
  severity: string;
  weight?: number;
  reason: string;
  rule_id?: string | null;
  rule_version?: number | null;
  custom?: boolean;
  source?: string;
};

export type Assessment = {
  id: string;
  risk_score: number;
  risk_level: string;
  recommended_action: string;
  confidence: string;
  typology: string | null;
  signals: Signal[];
  features: Record<string, unknown>;
  ruleset_version: string | null;
  model_version: string | null;
  policy_version: number | string | null;
  latency_ms: number | null;
  degraded: boolean;
  source: string;
  created_at: string;
};

export type AccountEvent = {
  event_type: string;
  occurred_at: string;
  source: string | null;
  new_device: boolean;
  details?: Record<string, unknown> | null;
};

export type TxDetail = TxRow & {
  location_hint: string | null;
  device_seen: boolean;
  assessments: Assessment[];
  account_history: TxRow[];
  beneficiary_history: TxRow[];
  account_events: AccountEvent[];
  alerts: { id: string; reference: string; status: string; risk_level: string | null }[];
  audit: { action: string; actor: string | null; created_at: string }[];
  /** Not returned by the detail endpoint today; shown when present. */
  next_steps?: string[];
};

export type AccountRow = {
  id: string;
  ref_hint: string;
  account_type: string;
  risk_level: string | null;
  watch: boolean;
  last_activity_at: string | null;
  opened_at: string | null;
};

export type AccountProfile = {
  account: {
    id: string;
    ref_hint: string;
    account_type: string;
    risk_level: string | null;
    watch: boolean;
    opened_at: string | null;
    first_seen_at: string | null;
    last_activity_at: string | null;
    confirmed_fraud_link: boolean;
  };
  behaviour: {
    outgoing_90d: number;
    average_amount: number;
    median_amount: number;
    largest_amount: number;
    per_active_day: number;
    devices_used: number;
    channels: { channel: string; count: number }[];
    hours: { hour: number; count: number }[];
    common_beneficiaries: (Partial<BeneficiaryRef> & { count: number; total: number })[];
  };
  events: AccountEvent[];
  alerts: {
    id: string;
    reference: string;
    title: string;
    risk_level: string | null;
    status: string;
    created_at: string;
  }[];
  cases: { id: string; case_number: string; status: string }[];
};

export type GraphNode = {
  id: string;
  type: "account" | "beneficiary" | string;
  label: string;
  risk_level?: string | null;
  focus?: boolean;
  flagged?: boolean;
  entity_id: string;
};

export type GraphEdge = {
  source: string;
  target: string;
  kind: "direct" | "inferred";
  count?: number;
  amount?: number;
  first_at?: string;
  last_at?: string;
  relation?: "shared_device" | "shared_beneficiary" | string;
  why?: string;
};

export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };

export type BeneficiaryRisk = {
  id: string;
  ref_hint: string;
  kind: string;
  first_seen_at: string | null;
  senders_24h: number;
  senders_7d: number;
  received_7d: number;
  linked_account_id: string | null;
  risk_level: string;
  reasons: string[];
};

// --- Formatting ------------------------------------------------------------------------------

/** Amounts from the activity API are in cedis (major units), e.g. 350 → "GH₵350.00". */
export function formatGhs(amount: number | null | undefined) {
  if (amount === null || amount === undefined) return "—";
  return `GH₵${amount.toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const humanize = (v: string | null | undefined) =>
  v ? v.charAt(0).toUpperCase() + v.slice(1).replaceAll("_", " ") : "—";

export const channelLabel = (c: string | null | undefined) => (c && CHANNELS[c]) || humanize(c);
export const txTypeLabel = (t: string | null | undefined) =>
  (t && TRANSACTION_TYPES[t]) || humanize(t);

/** "3 years", "5 months", "12 days". */
export function ageFrom(value: string | null | undefined) {
  if (!value) return "Unknown";
  const days = Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000);
  if (days < 1) return "Less than a day";
  if (days < 60) return `${days} day${days === 1 ? "" : "s"}`;
  const months = Math.floor(days / 30.4);
  if (months < 24) return `${months} months`;
  return `${Math.floor(days / 365)} years`;
}

export const TX_STATUS: Record<string, { label: string; tone: Tone }> = {
  initiated: { label: "Initiated", tone: "neutral" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Failed", tone: "neutral" },
  reversed: { label: "Reversed", tone: "warning" },
  held: { label: "Held", tone: "high" },
  rejected: { label: "Rejected", tone: "critical" },
};

export const DECISIONS: Record<string, { label: string; tone: Tone }> = {
  allow: { label: "Allowed", tone: "success" },
  review: { label: "Reviewing", tone: "warning" },
  hold: { label: "Held", tone: "high" },
  reject: { label: "Rejected", tone: "critical" },
};

export const EVENT_LABELS: Record<string, string> = {
  login_success: "Signed in",
  login_failed: "Failed sign-in",
  password_reset: "Password reset",
  pin_reset: "PIN reset",
  contact_change: "Contact details changed",
  device_change: "Device changed",
  beneficiary_added: "Beneficiary added",
  beneficiary_removed: "Beneficiary removed",
  sim_swap: "SIM swap",
  limit_change: "Limit changed",
  account_opened: "Account opened",
  account_frozen: "Account frozen",
};

const RISKY_EVENTS = new Set([
  "sim_swap",
  "password_reset",
  "pin_reset",
  "device_change",
  "contact_change",
  "login_failed",
  "account_frozen",
]);

// --- Badges ----------------------------------------------------------------------------------

export function RiskBadge({
  level,
  score,
  className,
}: {
  level: string | null | undefined;
  score?: number | null;
  className?: string;
}) {
  const label = riskLabel(level);
  return (
    <Badge
      tone={riskTone(level)}
      dot={!!level}
      className={className}
    >
      <span>{label}</span>
      {score !== null && score !== undefined && (
        <span className="font-mono opacity-80" aria-label={`score ${score} out of 100`}>
          {score}
        </span>
      )}
    </Badge>
  );
}

export function ActionBadge({ action }: { action: string | null | undefined }) {
  if (!action) return <span className="text-subtle">—</span>;
  const a = ACTIONS[action];
  return <Badge tone={a?.tone ?? "neutral"}>{a?.label ?? humanize(action)}</Badge>;
}

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="text-subtle">—</span>;
  const s = TX_STATUS[status];
  return <Badge tone={s?.tone ?? "neutral"}>{s?.label ?? humanize(status)}</Badge>;
}

export function DecisionBadge({ decision }: { decision: string | null | undefined }) {
  if (!decision) return <span className="text-subtle">Not reported</span>;
  const d = DECISIONS[decision];
  return <Badge tone={d?.tone ?? "neutral"}>{d?.label ?? humanize(decision)}</Badge>;
}

export function ConfidenceText({ confidence }: { confidence: string | null | undefined }) {
  return <span className="text-muted">{(confidence && CONFIDENCE[confidence]) || "—"}</span>;
}

/** The standing reminder that we recommend and the institution decides. */
export function Disclaimer({ className }: { className?: string }) {
  return (
    <p className={cn("flex items-center gap-1.5 text-xs text-subtle", className)}>
      <CircleAlert className="size-3.5 shrink-0" aria-hidden />
      Recommendation only. The institution&apos;s own systems decide.
    </p>
  );
}

// --- Signals ---------------------------------------------------------------------------------

export function SignalList({ signals }: { signals: Signal[] }) {
  if (signals.length === 0) {
    return (
      <p className="text-sm text-muted">
        No risk signals fired. The transaction looked consistent with this account&apos;s normal
        behaviour.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border">
      {signals.map((s, i) => (
        <li key={`${s.code ?? s.name}-${i}`} className="flex gap-3 py-3 first:pt-0 last:pb-0">
          <span
            className={cn(
              "mt-1.5 size-2 shrink-0 rounded-full",
              {
                critical: "bg-critical",
                high: "bg-high",
                medium: "bg-warning",
                low: "bg-info-text",
              }[s.severity] ?? "bg-subtle",
            )}
            aria-hidden
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-fg">{s.name}</p>
              <Badge tone={SEVERITY_TONE[s.severity] ?? "neutral"}>{humanize(s.severity)}</Badge>
              {s.family_label && <span className="text-xs text-subtle">{s.family_label}</span>}
              {s.custom && <Badge tone="primary">Institution rule</Badge>}
            </div>
            <p className="mt-0.5 text-sm text-muted">{s.reason}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

// --- Event timeline --------------------------------------------------------------------------

function eventIcon(type: string) {
  if (type === "sim_swap" || type === "device_change") return Smartphone;
  if (type === "password_reset" || type === "pin_reset") return KeyRound;
  if (type.startsWith("login")) return LogIn;
  if (type.startsWith("beneficiary")) return UserPlus;
  if (type === "limit_change") return Gauge;
  return UserCog;
}

export function EventTimeline({
  events,
  empty = "No account events recorded.",
}: {
  events: AccountEvent[];
  empty?: string;
}) {
  if (events.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ol className="relative space-y-4 border-l border-border pl-5">
      {events.map((e, i) => {
        const Icon = eventIcon(e.event_type);
        const risky = RISKY_EVENTS.has(e.event_type);
        return (
          <li key={`${e.event_type}-${e.occurred_at}-${i}`} className="relative">
            <span
              className={cn(
                "absolute top-0 -left-[31px] flex size-5 items-center justify-center rounded-full border",
                risky
                  ? "border-transparent bg-warning-soft text-warning-text"
                  : "border-border bg-surface text-muted",
              )}
              aria-hidden
            >
              <Icon className="size-3" />
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-fg">
                {EVENT_LABELS[e.event_type] ?? humanize(e.event_type)}
              </p>
              {e.new_device && <Badge tone="warning">New device</Badge>}
              {e.source && <span className="text-xs text-subtle">via {humanize(e.source)}</span>}
            </div>
            <p className="text-xs text-subtle">{formatDateTime(e.occurred_at)}</p>
          </li>
        );
      })}
    </ol>
  );
}

// --- Compact transaction table ---------------------------------------------------------------

export function MiniTxTable({
  rows,
  show = "beneficiary",
  empty,
}: {
  rows: TxRow[];
  show?: "beneficiary" | "account";
  empty: string;
}) {
  if (rows.length === 0) return <p className="px-5 pb-5 text-sm text-muted">{empty}</p>;
  return (
    <Table>
      <thead>
        <tr>
          <Th>Time</Th>
          <Th>{show === "account" ? "From account" : "Beneficiary"}</Th>
          <Th className="text-right">Amount</Th>
          <Th>Channel</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((t) => (
          <tr key={t.id} className="hover:bg-surface-2/50">
            <Td className="whitespace-nowrap">
              <Link href={`/transactions/${t.id}`} className="text-primary-text hover:underline">
                {formatDateTime(t.occurred_at)}
              </Link>
            </Td>
            <Td className="font-mono whitespace-nowrap text-muted">
              {show === "account" ? t.account.ref_hint : (t.beneficiary?.ref_hint ?? "—")}
            </Td>
            <Td className="text-right font-mono whitespace-nowrap">{formatGhs(t.amount)}</Td>
            <Td className="whitespace-nowrap text-muted">{channelLabel(t.channel)}</Td>
            <Td>
              <StatusBadge status={t.status} />
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

// --- Beneficiary risk ------------------------------------------------------------------------

export function BeneficiaryRiskPanel({ id }: { id: string }) {
  const key = useOrgKey("beneficiary-risk", id);
  const { data, isPending, error } = useQuery({
    queryKey: key,
    queryFn: () => api<BeneficiaryRisk>(`/beneficiaries/${id}/risk`),
  });
  if (isPending) return <Skeleton className="h-28" />;
  if (error) return <Callout tone="critical">{errorMessage(error)}</Callout>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm text-fg">
          {humanize(data.kind)} {data.ref_hint}
        </span>
        <RiskBadge level={data.risk_level} />
      </div>
      <dl className="grid grid-cols-3 gap-3 text-sm">
        <div>
          <dt className="text-xs text-subtle">Senders, 24h</dt>
          <dd className="font-mono text-fg">{data.senders_24h}</dd>
        </div>
        <div>
          <dt className="text-xs text-subtle">Senders, 7 days</dt>
          <dd className="font-mono text-fg">{data.senders_7d}</dd>
        </div>
        <div>
          <dt className="text-xs text-subtle">Received, 7 days</dt>
          <dd className="font-mono text-fg">{formatGhs(data.received_7d)}</dd>
        </div>
      </dl>
      {data.reasons.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          {data.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No beneficiary-level warning signs right now.</p>
      )}
      <p className="text-xs text-subtle">First seen {formatDate(data.first_seen_at)}</p>
      {data.linked_account_id && (
        <Link
          href={`/accounts/${data.linked_account_id}`}
          className="inline-flex items-center gap-1 text-sm font-medium text-primary-text hover:underline"
        >
          Open the receiving account&apos;s profile <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </div>
  );
}

// --- Filters ---------------------------------------------------------------------------------

/** A text input that writes to the URL after a short pause, without losing focus. */
export function DebouncedInput({
  value,
  onCommit,
  delay = 400,
  ...rest
}: {
  value: string;
  onCommit: (v: string) => void;
  delay?: number;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [draft, setDraft] = useState(value);
  const [prev, setPrev] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (value !== prev) {
    setPrev(value);
    setDraft(value);
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <Input
      {...rest}
      value={draft}
      onChange={(e) => {
        const v = e.target.value;
        setDraft(v);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => onCommit(v.trim()), delay);
      }}
    />
  );
}

export function RiskLevelOptions() {
  return (
    <>
      {Object.entries(RISK_LEVELS).map(([value, { label }]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </>
  );
}

// --- Network graph ---------------------------------------------------------------------------

const RISK_FILL: Record<string, string> = {
  critical: "var(--critical)",
  high: "var(--high)",
  medium: "var(--warning)",
  guarded: "var(--info-text)",
  low: "var(--success)",
};

type Placed = GraphNode & { x: number; y: number; ring: number };

const W = 720;
const H = 520;
const R = 13;

function layout(nodes: GraphNode[], edges: GraphEdge[]): Placed[] {
  if (nodes.length === 0) return [];
  const focus = nodes.find((n) => n.focus) ?? nodes[0];
  const adj = new Map<string, Set<string>>();
  for (const n of nodes) adj.set(n.id, new Set());
  for (const e of edges) {
    adj.get(e.source)?.add(e.target);
    adj.get(e.target)?.add(e.source);
  }
  // Breadth-first hops from the focus account decide the ring.
  const dist = new Map<string, number>([[focus.id, 0]]);
  const parent = new Map<string, string>();
  const queue = [focus.id];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const nb of adj.get(cur) ?? []) {
      if (!dist.has(nb)) {
        dist.set(nb, dist.get(cur)! + 1);
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }
  const maxReach = Math.max(0, ...dist.values());
  const rings = new Map<number, GraphNode[]>();
  for (const n of nodes) {
    const d = dist.get(n.id) ?? maxReach + 1;
    rings.set(d, [...(rings.get(d) ?? []), n]);
  }
  const ringCount = Math.max(...rings.keys());
  const step = ringCount ? (Math.min(W, H) / 2 - 40) / ringCount : 0;
  const angle = new Map<string, number>([[focus.id, 0]]);
  const placed: Placed[] = [];
  for (let d = 0; d <= ringCount; d++) {
    const members = rings.get(d) ?? [];
    // Keep children near their parent's angle so lines cross less.
    members.sort((a, b) => {
      const pa = angle.get(parent.get(a.id) ?? "") ?? 0;
      const pb = angle.get(parent.get(b.id) ?? "") ?? 0;
      return pa - pb;
    });
    const offset = d % 2 ? 0 : Math.PI / Math.max(members.length, 1);
    members.forEach((n, i) => {
      const a = d === 0 ? 0 : offset + (i / members.length) * Math.PI * 2 - Math.PI / 2;
      angle.set(n.id, a);
      const radius = d * step;
      placed.push({
        ...n,
        ring: d,
        x: W / 2 + radius * Math.cos(a) * (W / Math.min(W, H)) * 0.92,
        y: H / 2 + radius * Math.sin(a),
      });
    });
  }
  return placed;
}

function relationLabel(e: GraphEdge) {
  if (e.kind === "direct") return "Payment";
  if (e.relation === "shared_device") return "Shared device";
  if (e.relation === "shared_beneficiary") return "Shared beneficiary";
  return "Inferred link";
}

export function NetworkGraph({
  graph,
  focusId,
}: {
  graph: Graph;
  /** The account whose profile we're on; its node is not linked to itself. */
  focusId?: string;
}) {
  const placed = useMemo(() => layout(graph.nodes, graph.edges), [graph]);
  const byId = useMemo(() => new Map(placed.map((p) => [p.id, p])), [placed]);
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const sel = selected ? byId.get(selected) : undefined;
  const showAllLabels = placed.length <= 14;
  const direct = graph.edges.filter((e) => e.kind === "direct").length;
  const inferred = graph.edges.length - direct;

  if (graph.nodes.length <= 1 && graph.edges.length === 0) {
    return (
      <p className="py-10 text-center text-sm text-muted">
        No payments or shared attributes link this account to others in this period.
      </p>
    );
  }

  const touching = (id: string) => graph.edges.filter((e) => e.source === id || e.target === id);
  const name = (id: string) => byId.get(id)?.label ?? id;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
        <span className="flex items-center gap-2">
          <svg width="28" height="8" aria-hidden>
            <line x1="0" y1="4" x2="28" y2="4" stroke="var(--text-muted)" strokeWidth="2" />
          </svg>
          Direct payment (money moved)
        </span>
        <span className="flex items-center gap-2">
          <svg width="28" height="8" aria-hidden>
            <line
              x1="0"
              y1="4"
              x2="28"
              y2="4"
              stroke="var(--primary)"
              strokeWidth="2"
              strokeDasharray="5 4"
            />
          </svg>
          Inferred link (shared device or beneficiary)
        </span>
        <span className="flex items-center gap-2">
          <svg width="14" height="14" aria-hidden>
            <circle cx="7" cy="7" r="6" fill="var(--surface-2)" stroke="var(--text-muted)" />
          </svg>
          Account
        </span>
        <span className="flex items-center gap-2">
          <svg width="14" height="14" aria-hidden>
            <rect x="1" y="1" width="12" height="12" rx="2" fill="var(--surface-2)" stroke="var(--text-muted)" />
          </svg>
          External beneficiary
        </span>
        <span className="flex items-center gap-2">
          <svg width="14" height="14" aria-hidden>
            <circle cx="7" cy="7" r="5" fill="none" stroke="var(--critical)" strokeWidth="2" strokeDasharray="2 2" />
          </svg>
          On the watchlist
        </span>
      </div>
      <Callout tone="info">
        Inferred links are leads, not proof. A shared device or beneficiary does not show that the
        same person controls both accounts. Confirm before you act.
      </Callout>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="overflow-hidden rounded-[var(--radius-control)] border border-border bg-surface-2/40">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-auto w-full touch-manipulation select-none"
            role="group"
            aria-label={`Relationship graph: ${placed.length} entities, ${direct} payment links and ${inferred} inferred links. A list version follows.`}
            onClick={() => setSelected(null)}
          >
            <defs>
              <marker
                id="ffd-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M0,0 L10,5 L0,10 z" fill="var(--text-muted)" />
              </marker>
            </defs>
            {graph.edges.map((e, i) => {
              const s = byId.get(e.source);
              const t = byId.get(e.target);
              if (!s || !t) return null;
              const dx = t.x - s.x;
              const dy = t.y - s.y;
              const len = Math.hypot(dx, dy) || 1;
              const ux = dx / len;
              const uy = dy / len;
              const x1 = s.x + ux * R;
              const y1 = s.y + uy * R;
              const x2 = t.x - ux * (R + 3);
              const y2 = t.y - uy * (R + 3);
              const active =
                !!(selected || hover) &&
                [e.source, e.target].includes((selected ?? hover) as string);
              const dim = !!(selected || hover) && !active;
              if (e.kind === "direct") {
                return (
                  <line
                    key={`e${i}`}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="var(--text-muted)"
                    strokeWidth={active ? 2.5 : Math.min(1.2 + (e.count ?? 1) * 0.25, 3)}
                    opacity={dim ? 0.15 : 0.8}
                    markerEnd="url(#ffd-arrow)"
                  >
                    <title>{e.why ?? "Payment"}</title>
                  </line>
                );
              }
              // Inferred edges bow slightly so they never hide a payment between the same pair.
              const mx = (x1 + x2) / 2 - uy * 28;
              const my = (y1 + y2) / 2 + ux * 28;
              return (
                <path
                  key={`e${i}`}
                  d={`M${x1},${y1} Q${mx},${my} ${x2},${y2}`}
                  fill="none"
                  stroke="var(--primary)"
                  strokeWidth={active ? 2.5 : 1.6}
                  strokeDasharray="6 5"
                  opacity={dim ? 0.15 : 0.85}
                >
                  <title>{e.why ?? relationLabel(e)}</title>
                </path>
              );
            })}
            {placed.map((n) => {
              const fill = (n.risk_level && RISK_FILL[n.risk_level]) || "var(--surface-3)";
              const isSel = n.id === selected;
              const dim =
                !!(selected || hover) &&
                n.id !== (selected ?? hover) &&
                !touching((selected ?? hover) as string).some(
                  (e) => e.source === n.id || e.target === n.id,
                );
              const r = n.focus ? R + 5 : R;
              const showLabel = showAllLabels || n.focus || isSel || n.id === hover;
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x},${n.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${n.label}${n.risk_level ? `, ${riskLabel(n.risk_level)} risk` : ""}${n.flagged ? ", on the watchlist" : ""}${n.focus ? ", this account" : ""}`}
                  aria-pressed={isSel}
                  className="cursor-pointer outline-none [&:focus-visible>.ffd-halo]:opacity-100"
                  opacity={dim ? 0.3 : 1}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setSelected(isSel ? null : n.id);
                  }}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      setSelected(isSel ? null : n.id);
                    }
                  }}
                  onMouseEnter={() => setHover(n.id)}
                  onMouseLeave={() => setHover(null)}
                >
                  <circle className="ffd-halo opacity-0" r={r + 6} fill="none" stroke="var(--primary)" strokeWidth="2" />
                  {isSel && <circle r={r + 6} fill="none" stroke="var(--primary)" strokeWidth="2.5" />}
                  {n.type === "beneficiary" ? (
                    <rect
                      x={-r}
                      y={-r}
                      width={r * 2}
                      height={r * 2}
                      rx={3}
                      fill="var(--surface)"
                      stroke="var(--text-muted)"
                      strokeWidth="1.5"
                    />
                  ) : (
                    <circle
                      r={r}
                      fill={fill}
                      stroke={n.focus ? "var(--text)" : "var(--surface)"}
                      strokeWidth={n.focus ? 3 : 2}
                    />
                  )}
                  {n.flagged && (
                    <circle
                      r={r + 3}
                      fill="none"
                      stroke="var(--critical)"
                      strokeWidth="2"
                      strokeDasharray="3 2"
                    />
                  )}
                  {showLabel && (
                    <text
                      y={r + 15}
                      textAnchor="middle"
                      className="fill-fg text-[11px] font-medium"
                      style={{ paintOrder: "stroke", stroke: "var(--bg)", strokeWidth: 3 }}
                    >
                      {n.focus ? "This account" : n.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="rounded-[var(--radius-control)] border border-border p-4" aria-live="polite">
          {sel ? (
            <NodeDetails
              node={sel}
              edges={touching(sel.id)}
              name={name}
              isProfile={!!focusId && sel.entity_id === focusId}
            />
          ) : (
            <p className="text-sm text-muted">
              Select an account or beneficiary in the graph to see how it is connected.
            </p>
          )}
        </div>
      </div>

      <details className="group rounded-[var(--radius-control)] border border-border">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-fg">
          Connections as a list ({graph.edges.length})
        </summary>
        <Table>
          <thead>
            <tr>
              <Th>From</Th>
              <Th>To</Th>
              <Th>Link</Th>
              <Th>Why</Th>
            </tr>
          </thead>
          <tbody>
            {graph.edges.map((e, i) => (
              <tr key={`l${i}`}>
                <Td className="whitespace-nowrap">
                  <EntityLink node={byId.get(e.source)} focusId={focusId} />
                </Td>
                <Td className="whitespace-nowrap">
                  <EntityLink node={byId.get(e.target)} focusId={focusId} />
                </Td>
                <Td>
                  <Badge tone={e.kind === "direct" ? "neutral" : "primary"}>{relationLabel(e)}</Badge>
                </Td>
                <Td className="text-muted">
                  {e.why ?? "—"}
                  {e.kind === "direct" && e.last_at && (
                    <span className="block text-xs text-subtle">
                      {formatDate(e.first_at)} to {formatDate(e.last_at)}
                    </span>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </details>
    </div>
  );
}

function EntityLink({ node, focusId }: { node: Placed | undefined; focusId?: string }) {
  if (!node) return <span className="text-subtle">Outside this view</span>;
  const label = (
    <span className="inline-flex items-center gap-1.5">
      {node.type === "account" && node.risk_level && (
        <span
          className="size-2 rounded-full"
          style={{ background: RISK_FILL[node.risk_level] }}
          aria-hidden
        />
      )}
      {node.focus ? "This account" : node.label}
    </span>
  );
  if (node.type === "account" && node.entity_id !== focusId) {
    return (
      <Link href={`/accounts/${node.entity_id}`} className="text-primary-text hover:underline">
        {label}
      </Link>
    );
  }
  return <span className="text-fg">{label}</span>;
}

function NodeDetails({
  node,
  edges,
  name,
  isProfile,
}: {
  node: Placed;
  edges: GraphEdge[];
  name: (id: string) => string;
  isProfile: boolean;
}) {
  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs tracking-wide text-subtle uppercase">
          {node.type === "account" ? "Account" : "External beneficiary"}
        </p>
        <p className="font-mono text-sm font-medium text-fg">{node.label}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {node.type === "account" && <RiskBadge level={node.risk_level} />}
          {node.flagged && <Badge tone="critical">On the watchlist</Badge>}
          {node.focus && <Badge tone="primary">This account</Badge>}
        </div>
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-muted">Connections ({edges.length})</p>
        <ul className="space-y-2 text-sm">
          {edges.slice(0, 8).map((e, i) => {
            const other = e.source === node.id ? e.target : e.source;
            const out = e.source === node.id;
            return (
              <li key={i}>
                <span className="text-fg">
                  {e.kind === "direct" ? (out ? "Paid " : "Paid by ") : `${relationLabel(e)} with `}
                  <span className="font-mono">{name(other)}</span>
                </span>
                {e.why && <span className="block text-xs text-subtle">{e.why}</span>}
              </li>
            );
          })}
          {edges.length > 8 && (
            <li className="text-xs text-subtle">And {edges.length - 8} more in the list below.</li>
          )}
        </ul>
      </div>
      {node.type === "account" && !isProfile && (
        <Link
          href={`/accounts/${node.entity_id}`}
          className="inline-flex items-center gap-1 text-sm font-medium text-primary-text hover:underline"
        >
          Open risk profile <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      )}
      {node.type === "beneficiary" && <BeneficiaryRiskPanel id={node.entity_id} />}
    </div>
  );
}

// --- Small layout helpers --------------------------------------------------------------------

export function KeyValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-subtle">{label}</dt>
      <dd className="mt-0.5 text-sm text-fg">{children}</dd>
    </div>
  );
}

/** Mirrors backend next_steps() so the detail page can show guidance the API doesn't persist. */
export function suggestedSteps(level: string | null, typology: string | null, action: string | null) {
  const steps: string[] = [];
  if (action === "hold")
    steps.push(
      "Hold under your approved policy and verify with the customer through an independent, known channel before releasing.",
    );
  else if (action === "review")
    steps.push("Review before or soon after processing; consider step-up verification.");
  if (typology === "account_takeover")
    steps.push("Confirm recent sign-ins, resets and contact changes with the customer.");
  if (typology === "mule")
    steps.push("Review the beneficiary network for linked accounts before concluding.");
  if (typology === "momo")
    steps.push("Check wallet access changes (SIM, PIN, device) with the customer and telecom partner.");
  if (level === "high" || level === "critical") steps.push("Record the outcome so detection can improve.");
  return steps;
}
