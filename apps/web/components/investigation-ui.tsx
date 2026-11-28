"use client";

// Shared pieces for the alert queue, investigations (cases) and the watchlist.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "@/components/dialog";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import { Badge, Button, Card, EmptyState, Field, Input, Select, Textarea, cn } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { ALERT_STATUS, CASE_STATUS, RISK_LEVELS, SEVERITY_TONE, riskTone, type Tone } from "@/lib/labels";
import type { Member, RoleInfo } from "@/lib/types";

// --- Types (mirror backend/app/api/v1/investigations.py) ---------------------------------------

export type Signal = {
  code: string;
  name: string;
  family: string;
  family_label: string;
  severity: string;
  weight: number;
  reason: string;
  rule_id?: string | null;
  rule_version?: number | null;
  custom?: boolean;
  source?: string;
};

export type TxRow = {
  id: string;
  transaction_ref: string;
  occurred_at: string;
  account: { id: string; ref_hint: string; type: string };
  beneficiary: { id: string; ref_hint: string; kind: string; account_id: string | null } | null;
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
};

export type Alert = {
  id: string;
  reference: string;
  title: string;
  status: string;
  risk_level: string;
  risk_score: number;
  typology: string | null;
  typology_label: string | null;
  amount_at_risk: number;
  transactions: number;
  account: { id: string; ref_hint: string };
  assignee_id: string | null;
  assignee: string | null;
  disposition: string | null;
  disposition_reason: string | null;
  case_id: string | null;
  merged_into: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
};

export type AlertItem = TxRow & { signals: Signal[]; assessment_id: string; confidence: string | null };
export type AlertDetail = Alert & { items: AlertItem[] };

export type Case = {
  id: string;
  case_number: string;
  title: string;
  summary: string;
  status: string;
  priority: string;
  typology: string | null;
  typology_label: string | null;
  assignee_id: string | null;
  assignee: string | null;
  created_by: string | null;
  account_ids: string[];
  transaction_ids: string[];
  value_at_risk: number;
  confirmed_loss: number;
  prevented_loss: number;
  outcome: string | null;
  approval_required: boolean;
  approved_by: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type CaseEvent = {
  id: string;
  kind: string;
  message: string;
  actor: string | null;
  created_at: string;
};

export type Evidence = {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  uploaded_by: string | null;
  created_at: string;
};

export type CaseDetail = Case & {
  transactions: TxRow[];
  accounts: { id: string; ref_hint: string; risk_level: string | null }[];
  alerts: Alert[];
  timeline: CaseEvent[];
  evidence: Evidence[];
};

export type WatchEntry = {
  id: string;
  entity_type: "beneficiary" | "account" | "device";
  entity_id: string;
  hint: string;
  reason: string;
  active: boolean;
  created_at: string;
  added_by: string | null;
  /** Not returned by the API yet; used when it is. */
  case_id?: string | null;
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
  };
  alerts: { id: string; reference: string; title: string; risk_level: string; status: string; created_at: string }[];
  cases: { id: string; case_number: string; status: string }[];
};

export const PRIORITIES = [
  { value: "critical", label: "Critical" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

export const ENTITY_TYPES: Record<string, string> = {
  beneficiary: "Beneficiary",
  account: "Account",
  device: "Device",
};

/** Mirrors ALLOWED_EVIDENCE on the server. */
export const EVIDENCE_TYPES = [
  "image/png",
  "image/jpeg",
  "application/pdf",
  "text/plain",
  "text/csv",
  "message/rfc822",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];
export const EVIDENCE_ACCEPT = `${EVIDENCE_TYPES.join(",")},.png,.jpg,.jpeg,.pdf,.txt,.csv,.eml,.xlsx`;
export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;

// --- Formatting ----------------------------------------------------------------------------

const moneyFormats = new Map<string, Intl.NumberFormat>();
/** Amounts arrive in major units (cedis), e.g. 1250.5 → "GH₵1,250.50". */
export function formatMoney(amount: number | null | undefined, currency = "GHS") {
  if (amount === null || amount === undefined) return "—";
  let f = moneyFormats.get(currency);
  if (!f) {
    try {
      f = new Intl.NumberFormat("en-GH", { style: "currency", currency, minimumFractionDigits: 2 });
    } catch {
      f = new Intl.NumberFormat("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    moneyFormats.set(currency, f);
  }
  return f.format(amount);
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const humanize = (v: string | null | undefined) =>
  v ? v.charAt(0).toUpperCase() + v.slice(1).replaceAll("_", " ") : "—";

// --- Badges --------------------------------------------------------------------------------

export function RiskBadge({ level, score }: { level: string | null; score?: number | null }) {
  if (!level) return <Badge>Not assessed</Badge>;
  return (
    <Badge tone={riskTone(level)} dot>
      {RISK_LEVELS[level]?.label ?? humanize(level)}
      {score !== undefined && score !== null && <span className="tabular-nums opacity-80">· {score}</span>}
    </Badge>
  );
}

export function AlertStatusBadge({ status }: { status: string }) {
  const s = ALERT_STATUS[status] ?? { label: humanize(status), tone: "neutral" as Tone };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function CaseStatusBadge({ status }: { status: string }) {
  const s = CASE_STATUS[status] ?? { label: humanize(status), tone: "neutral" as Tone };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function PriorityBadge({ priority }: { priority: string }) {
  return <Badge tone={SEVERITY_TONE[priority] ?? "neutral"}>{humanize(priority)} priority</Badge>;
}

// --- Permissions ---------------------------------------------------------------------------

/** Shown in place of a page when the person's role doesn't include the permission. */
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

/**
 * Wraps a control that may be unavailable. Disabled buttons swallow hover events, so the
 * explanation lives on a wrapper and is also exposed to screen readers.
 */
export function Gate({
  reason,
  children,
  className,
}: {
  /** Why the control is unavailable; null/undefined when it is available. */
  reason?: string | null;
  children: ReactNode;
  className?: string;
}) {
  if (!reason) return <>{children}</>;
  return (
    <span title={reason} className={cn("inline-flex cursor-not-allowed", className)}>
      {children}
      <span className="sr-only"> ({reason})</span>
    </span>
  );
}

export function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p className="rounded-[var(--radius-control)] bg-critical-soft px-3 py-2 text-[13px] text-critical-text" role="alert">
      {errorMessage(error)}
    </p>
  );
}

// --- Members -------------------------------------------------------------------------------

/** Active members whose role includes `permission` (for assignee pickers). */
export function useAssignableMembers(permission: string) {
  const { orgId, can } = useSession();
  const canList = can("members:read");
  const members = useQuery({
    queryKey: useOrgKey("members"),
    queryFn: () => api<Member[]>(`/organisations/${orgId}/members`),
    enabled: !!orgId && canList,
  });
  const roles = useQuery({
    queryKey: ["roles"],
    queryFn: () => api<RoleInfo[]>("/roles", { org: false }),
    staleTime: 5 * 60_000,
    enabled: canList,
  });
  const data = useMemo(() => {
    if (!members.data) return [];
    const perms = new Map((roles.data ?? []).map((r) => [r.value, new Set(r.permissions)]));
    return members.data.filter(
      (m) => m.status === "active" && (!roles.data || perms.get(m.role)?.has(permission)),
    );
  }, [members.data, roles.data, permission]);
  return { data, isPending: canList && members.isPending, canList };
}

export function MemberSelect({
  id,
  value,
  onChange,
  permission,
  currentName,
  emptyLabel = "Unassigned",
  disabled,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  permission: string;
  currentName?: string | null;
  emptyLabel?: string;
  disabled?: boolean;
}) {
  const members = useAssignableMembers(permission);
  const listed = members.data.some((m) => m.user_id === value);
  return (
    <Select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled || members.isPending}
    >
      <option value="">{emptyLabel}</option>
      {value && !listed && <option value={value}>{currentName ?? "Current assignee"}</option>}
      {members.data.map((m) => (
        <option key={m.user_id} value={m.user_id}>
          {m.full_name || m.email}
          {m.is_you ? " (you)" : ""}
        </option>
      ))}
    </Select>
  );
}

// --- Signals and transactions ---------------------------------------------------------------

export function SignalList({ signals }: { signals: Signal[] }) {
  if (!signals.length) return <p className="text-sm text-muted">No risk signals fired for this transaction.</p>;
  const max = Math.max(...signals.map((s) => s.weight), 1);
  return (
    <ul className="space-y-3">
      {signals.map((s, i) => (
        <li key={`${s.code}-${i}`} className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-fg">{s.name}</span>
            <Badge tone={SEVERITY_TONE[s.severity] ?? "neutral"}>{humanize(s.severity)}</Badge>
            <span className="text-xs text-subtle">{s.family_label}</span>
            {s.custom && <Badge tone="primary">Institution rule</Badge>}
            <span className="ml-auto text-xs tabular-nums text-muted">+{s.weight} pts</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.max(4, Math.round((s.weight / max) * 100))}%` }}
            />
          </div>
          <p className="text-[13px] text-muted">{s.reason}</p>
        </li>
      ))}
    </ul>
  );
}

// --- Create case ---------------------------------------------------------------------------

export function CreateCaseDialog({
  open,
  onClose,
  alertIds = [],
  transactionIds = [],
  defaultTitle = "",
  defaultPriority = "medium",
  context,
}: {
  open: boolean;
  onClose: () => void;
  alertIds?: string[];
  transactionIds?: string[];
  defaultTitle?: string;
  defaultPriority?: string;
  context?: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const orgKey = useOrgKey();
  const [title, setTitle] = useState(defaultTitle);
  const [summary, setSummary] = useState("");
  const [priority, setPriority] = useState(defaultPriority);
  const [assignee, setAssignee] = useState("");

  const create = useMutation({
    mutationFn: () =>
      api<Case>("/cases", {
        method: "POST",
        body: {
          title: title.trim(),
          summary: summary.trim(),
          priority,
          alert_ids: alertIds,
          transaction_ids: transactionIds,
          assignee_id: assignee || null,
        },
      }),
    onSuccess: (c) => {
      queryClient.invalidateQueries({ queryKey: orgKey });
      toast("success", `Investigation ${c.case_number} opened.`);
      onClose();
      router.push(`/investigations/${c.id}`);
    },
  });

  const titleOk = title.trim().length >= 3;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Open an investigation"
      description={context}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="create-case" loading={create.isPending} disabled={!titleOk}>
            Open investigation
          </Button>
        </>
      }
    >
      <form
        id="create-case"
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (titleOk) create.mutate();
        }}
      >
        <Field label="Title" htmlFor="case-title" hint="At least 3 characters.">
          <Input
            id="case-title"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Suspected SIM swap on wallet ending 4821"
          />
        </Field>
        <Field label="Summary" htmlFor="case-summary" optional>
          <Textarea
            id="case-summary"
            value={summary}
            maxLength={10000}
            rows={3}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="What prompted this investigation?"
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Priority" htmlFor="case-priority">
            <Select id="case-priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
              {PRIORITIES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Investigator" htmlFor="case-assignee" hint="Defaults to you.">
            <MemberSelect
              id="case-assignee"
              value={assignee}
              onChange={setAssignee}
              permission="cases:manage"
              emptyLabel="Me"
            />
          </Field>
        </div>
        <InlineError error={create.error} />
      </form>
    </Dialog>
  );
}
