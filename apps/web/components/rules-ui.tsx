"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  FlaskConical,
  History,
  Lock,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
  TriangleAlert,
  Users,
  XCircle,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "@/components/dialog";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  cn,
  EmptyState,
  Field,
  Input,
  Select,
  Skeleton,
  Table,
  Td,
  Textarea,
  Th,
} from "@/components/ui";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import {
  CHANNELS,
  SEVERITIES,
  SEVERITY_TONE,
  TRANSACTION_TYPES,
  TYPOLOGIES,
  typologyLabel,
  type Tone,
} from "@/lib/labels";

// --- Types (mirror backend/app/api/v1/rules.py) ----------------------------------------------

export type RuleStatus = "draft" | "pending_approval" | "active" | "retired" | "rejected";

export type Condition = { feature: string; op: string; value: number | string };

export type Rule = {
  id: string;
  code: string;
  name: string;
  description: string;
  kind: "builtin" | "custom";
  typology: string | null;
  version: number;
  status: RuleStatus;
  enabled: boolean;
  weight: number;
  severity: string;
  config: Record<string, unknown>;
  exceptions: string[];
  change_reason: string;
  created_by: string | null;
  submitted_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type Builtin = {
  code: string;
  name: string;
  family: string;
  family_label: string | null;
  description: string;
  default_weight: number;
  default_severity: string;
  defaults: Record<string, number>;
  override: Rule | null;
  effective: { enabled: boolean; weight: number; config: Record<string, number> };
};

export type RulesResponse = {
  builtins: Builtin[];
  custom: Rule[];
  pending: Rule[];
  history: Rule[];
  ruleset_version: string;
  features: Record<string, string>;
  operators: string[];
};

export type TestResult = {
  evaluated: number;
  hits: number;
  hit_rate: number;
  value_flagged: number;
  confirmed_fraud_caught: number;
  confirmed_fraud_total: number;
  known_legitimate_flagged: number;
  precision_on_labelled: number | null;
  examples: { amount: number; outcome: string | null; score: number }[];
  note: string;
};

export type Fallback = "fail_open" | "fail_closed" | "institution";

export type PolicyVersion = {
  version: number;
  review_at: number;
  hold_enabled: boolean;
  hold_at: number;
  alert_at: number;
  fallback: Fallback;
  large_amount: number;
  created_at: string;
};

export type PolicyResponse = PolicyVersion & { history: PolicyVersion[] };

// --- Small helpers ---------------------------------------------------------------------------

export const NEVER = 999_999;

export function cedis(value: number) {
  return `GH₵${value.toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const pct = (v: number) => `${(v * 100).toLocaleString("en-GB", { maximumFractionDigits: 1 })}%`;

export function humanise(key: string) {
  const s = key.replaceAll("_", " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const FALLBACKS: { value: Fallback; label: string; help: string }[] = [
  {
    value: "institution",
    label: "Institution decides",
    help: "Your payment system applies its own rules when we can't be reached.",
  },
  {
    value: "fail_open",
    label: "Fail open (allow)",
    help: "Transactions continue if we can't be reached. Best for customer experience.",
  },
  {
    value: "fail_closed",
    label: "Fail closed (hold)",
    help: "Transactions wait if we can't be reached. Safest, but customers notice outages.",
  },
];

const STATUS: Record<RuleStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  pending_approval: { label: "Awaiting approval", tone: "warning" },
  active: { label: "Active", tone: "success" },
  retired: { label: "Retired", tone: "neutral" },
  rejected: { label: "Rejected", tone: "critical" },
};

/** Text features accepted by custom rules alongside the numeric catalogue. */
const STRING_FEATURES: Record<string, { label: string; options: Record<string, string> }> = {
  channel: { label: "Channel", options: CHANNELS },
  transaction_type: { label: "Transaction type", options: TRANSACTION_TYPES },
};

const OP_LABELS: Record<string, string> = {
  ">": "is more than",
  ">=": "is at least",
  "<": "is less than",
  "<=": "is at most",
  "==": "equals",
  "!=": "is not",
};

export function NoAccess({ what }: { what: string }) {
  return (
    <Card>
      <EmptyState
        icon={<Lock className="size-5" />}
        title="You don't have access to this"
        description={`Your role doesn't include ${what}. Ask an administrator if you need it.`}
      />
    </Card>
  );
}

export function StatusBadge({ status }: { status: RuleStatus }) {
  const s = STATUS[status] ?? { label: status, tone: "neutral" as Tone };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function SeverityBadge({ severity }: { severity: string }) {
  return (
    <Badge tone={SEVERITY_TONE[severity] ?? "neutral"} dot>
      {humanise(severity)}
    </Badge>
  );
}

/** Accessible tab strip. Values are stable identifiers used in the URL. */
export function Tabs({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { value: string; label: string; count?: number }[];
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div role="tablist" aria-label={label} className="flex min-w-max gap-1 border-b border-border">
        {tabs.map((t) => {
          const active = t.value === value;
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(t.value)}
              className={cn(
                "-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors",
                active
                  ? "border-primary text-fg"
                  : "border-transparent text-muted hover:border-border-strong hover:text-fg",
              )}
            >
              {t.label}
              {t.count !== undefined && t.count > 0 && (
                <span
                  className={cn(
                    "rounded-full px-1.5 text-xs tabular-nums",
                    active ? "bg-primary-soft text-primary-text" : "bg-surface-2 text-muted",
                  )}
                >
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ConditionText({ c, features }: { c: Condition; features: Record<string, string> }) {
  const strFeat = STRING_FEATURES[c.feature];
  const label = strFeat?.label ?? features[c.feature] ?? humanise(c.feature);
  const value =
    strFeat && typeof c.value === "string"
      ? (strFeat.options[c.value] ?? c.value)
      : c.value === NEVER
        ? "never"
        : String(c.value);
  return (
    <span>
      <span className="text-fg">{label}</span>{" "}
      <span className="text-muted">{OP_LABELS[c.op] ?? c.op}</span>{" "}
      <span className="font-medium text-fg tabular-nums">{value}</span>
    </span>
  );
}

function conditionsOf(rule: Rule): Condition[] {
  const all = (rule.config as { all?: unknown }).all;
  return Array.isArray(all) ? (all as Condition[]) : [];
}

function ConfigList({
  config,
  defaults,
  features,
  kind,
}: {
  config: Record<string, unknown>;
  defaults?: Record<string, number>;
  features: Record<string, string>;
  kind: "builtin" | "custom";
}) {
  if (kind === "custom") {
    const conds = Array.isArray(config.all) ? (config.all as Condition[]) : [];
    if (!conds.length) return <p className="text-sm text-subtle">No conditions.</p>;
    return (
      <ul className="space-y-1 text-[13px]">
        {conds.map((c, i) => (
          <li key={i} className="flex gap-2">
            <span className="w-8 shrink-0 text-xs font-medium text-subtle uppercase">{i === 0 ? "If" : "and"}</span>
            <ConditionText c={c} features={features} />
          </li>
        ))}
      </ul>
    );
  }
  const keys = Object.keys(config);
  if (!keys.length) return <p className="text-sm text-subtle">No settings.</p>;
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-2">
      {keys.map((k) => {
        const changed = defaults && defaults[k] !== undefined && defaults[k] !== config[k];
        return (
          <div key={k} className="flex items-baseline justify-between gap-2 border-b border-dashed border-border py-0.5">
            <dt className="text-muted">{humanise(k)}</dt>
            <dd className={cn("font-medium tabular-nums", changed ? "text-primary-text" : "text-fg")}>
              {String(config[k])}
              {changed && <span className="ml-1 text-xs font-normal text-subtle">(default {defaults[k]})</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function useInvalidateRules() {
  const queryClient = useQueryClient();
  const key = useOrgKey("rules");
  return () => queryClient.invalidateQueries({ queryKey: key });
}

function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const details = error instanceof ApiError ? error.details : undefined;
  return (
    <Callout tone="critical" title={errorMessage(error)}>
      {details && details.length > 0 && (
        <ul className="list-inside list-disc">
          {details.map((d, i) => (
            <li key={i}>
              {d.field ? `${humanise(d.field.split(".").pop() ?? d.field)}: ` : ""}
              {d.message}
            </li>
          ))}
        </ul>
      )}
    </Callout>
  );
}

// --- Replay test -----------------------------------------------------------------------------

export function ReplayTest({ ruleId }: { ruleId: string }) {
  const [days, setDays] = useState("30");
  const test = useMutation({
    mutationFn: () =>
      api<TestResult>(`/rules/${ruleId}/test`, { method: "POST", body: { days: Number(days), limit: 5000 } }),
  });
  const r = test.data;

  return (
    <div className="space-y-3 rounded-[var(--radius-control)] border border-border bg-surface-2/50 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm font-medium text-fg">
            <FlaskConical className="size-4 text-muted" aria-hidden /> Test against history
          </p>
          <p className="text-[13px] text-muted">
            Replays this version against stored assessments. Nothing changes in live scoring.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor={`days-${ruleId}`} className="sr-only">
            Look-back period
          </label>
          <Select id={`days-${ruleId}`} value={days} onChange={(e) => setDays(e.target.value)} className="h-8 w-32 text-[13px]">
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="180">Last 180 days</option>
          </Select>
          <Button size="sm" variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>
            {r ? "Run again" : "Run test"}
          </Button>
        </div>
      </div>
      {test.isError && <Callout tone="critical">{errorMessage(test.error)}</Callout>}
      {r && (
        <div className="space-y-3">
          {r.evaluated === 0 ? (
            <Callout tone="info">
              No assessments in that period to replay against. Generate synthetic data in the sandbox or wait for
              live traffic.
            </Callout>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Metric label="Would flag" value={r.hits.toLocaleString("en-GB")} hint={`${pct(r.hit_rate)} of ${r.evaluated.toLocaleString("en-GB")}`} />
                <Metric label="Value flagged" value={cedis(r.value_flagged)} />
                <Metric
                  label="Confirmed fraud caught"
                  value={`${r.confirmed_fraud_caught} / ${r.confirmed_fraud_total}`}
                  hint={`${r.known_legitimate_flagged} known-legitimate flagged`}
                />
                <Metric
                  label="Precision (labelled)"
                  value={r.precision_on_labelled === null ? "—" : pct(r.precision_on_labelled)}
                  hint={r.precision_on_labelled === null ? "No labelled hits yet" : undefined}
                />
              </div>
              {r.examples.length > 0 && (
                <div>
                  <p className="mb-1 text-xs font-medium tracking-wide text-subtle uppercase">Examples</p>
                  <ul className="divide-y divide-border rounded-[var(--radius-control)] border border-border bg-surface text-[13px]">
                    {r.examples.map((e, i) => (
                      <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                        <span className="font-medium tabular-nums">{cedis(e.amount)}</span>
                        <span className="text-muted">Score {e.score}</span>
                        <Badge
                          tone={e.outcome === "confirmed_fraud" ? "critical" : e.outcome === "legitimate" ? "success" : "neutral"}
                        >
                          {e.outcome ? humanise(e.outcome) : "Unlabelled"}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
          <p className="text-xs text-subtle">{r.note}</p>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-[var(--radius-control)] border border-border bg-surface p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-1 font-heading text-lg leading-tight font-semibold text-fg tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-subtle">{hint}</p>}
    </div>
  );
}

// --- Built-in typologies ---------------------------------------------------------------------

function ProposeOverrideDialog({
  builtin,
  onClose,
}: {
  builtin: Builtin;
  onClose: () => void;
}) {
  const invalidate = useInvalidateRules();
  const toast = useToast();
  const current = builtin.override;
  const [enabled, setEnabled] = useState(builtin.effective.enabled);
  const [weight, setWeight] = useState(String(builtin.effective.weight));
  const [severity, setSeverity] = useState(current?.severity ?? builtin.default_severity);
  const [config, setConfig] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(builtin.effective.config).map(([k, v]) => [k, String(v)])),
  );
  const [reason, setReason] = useState("");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = useMutation({
    mutationFn: async () => {
      let id = draftId;
      if (!id) {
        const cfg: Record<string, number> = {};
        for (const [k, v] of Object.entries(config)) {
          // Only send settings that differ from the defaults so future default tuning still applies.
          const n = Number(v);
          if (n !== builtin.defaults[k]) cfg[k] = n;
        }
        const draft = await api<Rule>("/rules", {
          method: "POST",
          body: {
            code: builtin.code,
            name: builtin.name,
            description: builtin.description,
            kind: "builtin",
            enabled,
            weight: Number(weight),
            severity,
            config: cfg,
            exceptions: current?.exceptions ?? [],
            change_reason: reason.trim(),
          },
        });
        id = draft.id;
        setDraftId(id);
      }
      return api<Rule>(`/rules/${id}/submit`, { method: "POST" });
    },
    onSuccess: () => {
      invalidate();
      toast("success", "Change submitted for approval.");
      onClose();
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    const w = Number(weight);
    if (!Number.isInteger(w) || w < 1 || w > 95) return setLocalError("Weight must be a whole number from 1 to 95.");
    for (const [k, v] of Object.entries(config)) {
      if (v.trim() === "" || !Number.isFinite(Number(v)) || Number(v) < 0)
        return setLocalError(`${humanise(k)} must be a positive number.`);
    }
    if (reason.trim().length < 5) return setLocalError("Explain the reason for this change (at least 5 characters).");
    submit.mutate();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title={`Propose a change: ${builtin.name}`}
      description="Your change is saved as a new version and sent for approval. It only takes effect once a different person approves it."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="override-form" loading={submit.isPending}>
            {draftId ? "Retry submit" : "Submit for approval"}
          </Button>
        </>
      }
    >
      <form id="override-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        {localError && <Callout tone="critical">{localError}</Callout>}
        {submit.isError && <FormError error={submit.error} />}
        {draftId && submit.isError && (
          <Callout tone="warning">The draft was saved but not yet submitted. Retry to send it for approval.</Callout>
        )}
        <label className="flex items-start gap-3 rounded-[var(--radius-control)] border border-border p-3">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={!!draftId}
            className="mt-0.5 size-4 accent-[var(--primary)]"
          />
          <span>
            <span className="block text-sm font-medium text-fg">Rule enabled</span>
            <span className="block text-[13px] text-muted">
              Turning a built-in off removes its contribution from every score.
            </span>
          </span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Weight" htmlFor="ov-weight" hint={`1 to 95. Default ${builtin.default_weight}.`}>
            <Input
              id="ov-weight"
              type="number"
              min={1}
              max={95}
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              disabled={!!draftId}
            />
          </Field>
          <Field label="Severity" htmlFor="ov-severity" hint={`Default ${humanise(builtin.default_severity)}.`}>
            <Select id="ov-severity" value={severity} onChange={(e) => setSeverity(e.target.value)} disabled={!!draftId}>
              {SEVERITIES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {Object.keys(config).length > 0 && (
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-medium text-fg">Settings</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              {Object.entries(config).map(([k, v]) => (
                <Field key={k} label={humanise(k)} htmlFor={`ov-${k}`} hint={`Default ${builtin.defaults[k]}`}>
                  <Input
                    id={`ov-${k}`}
                    type="number"
                    min={0}
                    step="any"
                    value={v}
                    onChange={(e) => setConfig((c) => ({ ...c, [k]: e.target.value }))}
                    disabled={!!draftId}
                  />
                </Field>
              ))}
            </div>
          </fieldset>
        )}
        <Field label="Reason for change" htmlFor="ov-reason" hint="Recorded in the audit trail and shown to the approver.">
          <Textarea
            id="ov-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={2000}
            disabled={!!draftId}
            placeholder="e.g. Too many alerts on salary-day transfers; raising the ratio after reviewing 40 false positives."
          />
        </Field>
      </form>
    </Dialog>
  );
}

export function BuiltinsPanel({ data }: { data: RulesResponse }) {
  const { can } = useSession();
  const [editing, setEditing] = useState<Builtin | null>(null);
  const pendingCodes = new Set(data.pending.map((p) => p.code));
  const families = [...new Set(data.builtins.map((b) => b.family))];

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">
        Built-in typologies cover the fraud patterns we see across Ghanaian banks and mobile money. You can tune
        their weight and thresholds or turn them off; every change needs a second person to approve.
      </p>
      {families.map((family) => {
        const items = data.builtins.filter((b) => b.family === family);
        return (
          <section key={family} className="space-y-3">
            <h3 className="text-xs font-semibold tracking-wide text-subtle uppercase">
              {items[0].family_label ?? typologyLabel(family)}
            </h3>
            <div className="grid gap-3 lg:grid-cols-2">
              {items.map((b) => (
                <Card key={b.code} className={cn("flex flex-col gap-3", !b.effective.enabled && "opacity-70")}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-fg">{b.name}</p>
                      <p className="font-mono text-xs text-subtle">{b.code}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                      {b.effective.enabled ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
                      {b.override && <Badge tone="primary">Tuned v{b.override.version}</Badge>}
                    </div>
                  </div>
                  {b.description && <p className="text-[13px] text-muted">{b.description}</p>}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
                    <span className="text-muted">
                      Weight{" "}
                      <span className={cn("font-semibold tabular-nums", b.effective.weight !== b.default_weight ? "text-primary-text" : "text-fg")}>
                        {b.effective.weight}
                      </span>
                      {b.effective.weight !== b.default_weight && (
                        <span className="text-xs text-subtle"> (default {b.default_weight})</span>
                      )}
                    </span>
                    <SeverityBadge severity={b.override?.severity ?? b.default_severity} />
                  </div>
                  <ConfigList config={b.effective.config} defaults={b.defaults} features={data.features} kind="builtin" />
                  {(can("rules:edit") || pendingCodes.has(b.code)) && (
                    <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3">
                      {pendingCodes.has(b.code) ? (
                        <p className="text-[13px] text-warning-text">A change is awaiting approval.</p>
                      ) : (
                        <span />
                      )}
                      {can("rules:edit") && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={pendingCodes.has(b.code)}
                          onClick={() => setEditing(b)}
                        >
                          <Pencil className="size-3.5" aria-hidden /> Propose change
                        </Button>
                      )}
                    </div>
                  )}
                </Card>
              ))}
            </div>
          </section>
        );
      })}
      {editing && <ProposeOverrideDialog builtin={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

// --- Custom rules ----------------------------------------------------------------------------

type DraftCondition = { feature: string; op: string; value: string };

function RuleBuilderDialog({
  data,
  base,
  onClose,
}: {
  data: RulesResponse;
  base: Rule | null;
  onClose: () => void;
}) {
  const invalidate = useInvalidateRules();
  const toast = useToast();
  const featureKeys = Object.keys(data.features);
  const firstFeature = featureKeys[0] ?? "amount";
  const [name, setName] = useState(base?.name ?? "");
  const [code, setCode] = useState(base?.code ?? "");
  const [codeTouched, setCodeTouched] = useState(!!base);
  const [description, setDescription] = useState(base?.description ?? "");
  const [typology, setTypology] = useState(base?.typology ?? "custom");
  const [weight, setWeight] = useState(String(base?.weight ?? 30));
  const [severity, setSeverity] = useState(base?.severity ?? "medium");
  const [enabled, setEnabled] = useState(base?.enabled ?? true);
  const [conditions, setConditions] = useState<DraftCondition[]>(() =>
    base
      ? conditionsOf(base).map((c) => ({ feature: c.feature, op: c.op, value: String(c.value) }))
      : [{ feature: firstFeature, op: ">", value: "" }],
  );
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Rule | null>(null);

  const autoCode = (n: string) =>
    ("CUSTOM_" + n.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")).slice(0, 48);

  const save = useMutation({
    mutationFn: () =>
      api<Rule>("/rules", {
        method: "POST",
        body: {
          code,
          name: name.trim(),
          description: description.trim(),
          kind: "custom",
          typology,
          enabled,
          weight: Number(weight),
          severity,
          config: {
            all: conditions.map((c) => ({
              feature: c.feature,
              op: c.op,
              value: STRING_FEATURES[c.feature] ? c.value : Number(c.value),
            })),
          },
          exceptions: base?.exceptions ?? [],
          change_reason: reason.trim(),
        },
      }),
    onSuccess: (r) => {
      setDraft(r);
      invalidate();
    },
  });

  const submit = useMutation({
    mutationFn: () => api<Rule>(`/rules/${draft!.id}/submit`, { method: "POST" }),
    onSuccess: () => {
      invalidate();
      toast("success", "Rule submitted for approval.");
      onClose();
    },
  });

  function onSave(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    if (name.trim().length < 3) return setLocalError("Give the rule a name (at least 3 characters).");
    if (!/^[A-Z0-9_]{3,48}$/.test(code))
      return setLocalError("The code must be 3 to 48 characters: capital letters, numbers and underscores.");
    const w = Number(weight);
    if (!Number.isInteger(w) || w < 1 || w > 95) return setLocalError("Weight must be a whole number from 1 to 95.");
    if (!conditions.length || conditions.length > 10) return setLocalError("Add between 1 and 10 conditions.");
    for (const [i, c] of conditions.entries()) {
      if (STRING_FEATURES[c.feature]) {
        if (!c.value) return setLocalError(`Condition ${i + 1}: choose a value.`);
      } else if (c.value.trim() === "" || !Number.isFinite(Number(c.value))) {
        return setLocalError(`Condition ${i + 1}: enter a number.`);
      }
    }
    if (reason.trim().length < 5) return setLocalError("Explain why this rule is needed (at least 5 characters).");
    save.mutate();
  }

  function updateCondition(i: number, patch: Partial<DraftCondition>) {
    setConditions((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  }

  const title = draft ? "Draft saved: test it, then submit" : base ? `New version of ${base.name}` : "New custom rule";

  return (
    <Dialog
      open
      onClose={onClose}
      wide
      title={title}
      description={
        draft
          ? "Replay the draft against past assessments to see what it would have flagged. When you're happy, send it for approval."
          : "Custom rules add to the risk score when every condition matches. They go live only after a different person approves them."
      }
      footer={
        draft ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              Keep as draft
            </Button>
            <Button loading={submit.isPending} onClick={() => submit.mutate()}>
              Submit for approval
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form="rule-form" loading={save.isPending}>
              Save draft and test
            </Button>
          </>
        )
      }
    >
      {draft ? (
        <div className="space-y-4">
          <div className="rounded-[var(--radius-control)] border border-border p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="font-medium text-fg">{draft.name}</p>
              <span className="font-mono text-xs text-subtle">
                {draft.code} v{draft.version}
              </span>
              <StatusBadge status={draft.status} />
            </div>
            <ConfigList config={draft.config} features={data.features} kind="custom" />
          </div>
          <ReplayTest ruleId={draft.id} />
          {submit.isError && <FormError error={submit.error} />}
        </div>
      ) : (
        <form id="rule-form" className="space-y-4" onSubmit={onSave} noValidate>
          {localError && <Callout tone="critical">{localError}</Callout>}
          {save.isError && <FormError error={save.error} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="rule-name">
              <Input
                id="rule-name"
                value={name}
                maxLength={160}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!codeTouched) setCode(autoCode(e.target.value));
                }}
                placeholder="Large cash-out after SIM swap"
              />
            </Field>
            <Field label="Code" htmlFor="rule-code" hint={base ? "Same code, so this becomes a new version." : "Unique identifier."}>
              <Input
                id="rule-code"
                value={code}
                maxLength={48}
                disabled={!!base}
                className="font-mono"
                onChange={(e) => {
                  setCodeTouched(true);
                  setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""));
                }}
              />
            </Field>
          </div>
          <Field label="Description" htmlFor="rule-desc" optional>
            <Textarea
              id="rule-desc"
              value={description}
              maxLength={2000}
              onChange={(e) => setDescription(e.target.value)}
              className="min-h-14"
            />
          </Field>

          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-fg">Conditions (all must match)</legend>
            {conditions.map((c, i) => {
              const strFeat = STRING_FEATURES[c.feature];
              const isMinutes = c.feature.endsWith("_minutes");
              return (
                <div
                  key={i}
                  className="grid grid-cols-[1fr_auto] gap-2 rounded-[var(--radius-control)] border border-border p-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
                >
                  <div className="col-span-2 sm:col-span-1">
                    <label htmlFor={`cond-f-${i}`} className="sr-only">
                      Feature {i + 1}
                    </label>
                    <Select
                      id={`cond-f-${i}`}
                      value={c.feature}
                      onChange={(e) => {
                        const f = e.target.value;
                        const sf = STRING_FEATURES[f];
                        updateCondition(i, {
                          feature: f,
                          op: sf ? "==" : c.op,
                          value: sf ? Object.keys(sf.options)[0] : STRING_FEATURES[c.feature] ? "" : c.value,
                        });
                      }}
                    >
                      <optgroup label="Behaviour">
                        {featureKeys.map((f) => (
                          <option key={f} value={f}>
                            {data.features[f]}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Transaction">
                        {Object.entries(STRING_FEATURES).map(([f, sf]) => (
                          <option key={f} value={f}>
                            {sf.label}
                          </option>
                        ))}
                      </optgroup>
                    </Select>
                  </div>
                  <div>
                    <label htmlFor={`cond-o-${i}`} className="sr-only">
                      Operator {i + 1}
                    </label>
                    <Select id={`cond-o-${i}`} value={c.op} onChange={(e) => updateCondition(i, { op: e.target.value })}>
                      {(strFeat ? ["==", "!="] : data.operators).map((op) => (
                        <option key={op} value={op}>
                          {OP_LABELS[op] ?? op}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="col-start-1 sm:col-start-auto">
                    <label htmlFor={`cond-v-${i}`} className="sr-only">
                      Value {i + 1}
                    </label>
                    {strFeat ? (
                      <Select id={`cond-v-${i}`} value={c.value} onChange={(e) => updateCondition(i, { value: e.target.value })}>
                        {Object.entries(strFeat.options).map(([v, l]) => (
                          <option key={v} value={v}>
                            {l}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        id={`cond-v-${i}`}
                        type="number"
                        step="any"
                        value={c.value}
                        onChange={(e) => updateCondition(i, { value: e.target.value })}
                        placeholder={isMinutes ? "e.g. 60" : "Value"}
                        title={isMinutes ? "999999 means the event never happened" : undefined}
                      />
                    )}
                  </div>
                  <div className="row-start-2 flex items-center justify-end sm:row-start-auto">
                    <button
                      type="button"
                      onClick={() => setConditions((cs) => cs.filter((_, j) => j !== i))}
                      disabled={conditions.length === 1}
                      className="rounded-md p-2 text-subtle hover:bg-surface-2 hover:text-critical-text disabled:opacity-40"
                      aria-label={`Remove condition ${i + 1}`}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                </div>
              );
            })}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={conditions.length >= 10}
                onClick={() => setConditions((cs) => [...cs, { feature: firstFeature, op: ">", value: "" }])}
              >
                <Plus className="size-3.5" aria-hidden /> Add condition
              </Button>
              <p className="text-xs text-subtle">
                Up to 10. Amounts are in GH₵. For &ldquo;minutes since&rdquo; features, 999999 means it never happened.
              </p>
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Weight" htmlFor="rule-weight" hint="1 to 95: how much a match adds to the score.">
              <Input id="rule-weight" type="number" min={1} max={95} value={weight} onChange={(e) => setWeight(e.target.value)} />
            </Field>
            <Field label="Severity" htmlFor="rule-severity">
              <Select id="rule-severity" value={severity} onChange={(e) => setSeverity(e.target.value)}>
                {SEVERITIES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Typology" htmlFor="rule-typology">
              <Select id="rule-typology" value={typology} onChange={(e) => setTypology(e.target.value)}>
                {Object.entries(TYPOLOGIES).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="size-4 accent-[var(--primary)]"
            />
            Enabled once approved
          </label>
          <Field label="Reason" htmlFor="rule-reason" hint="Why this rule is needed. Shown to the approver and kept in the audit trail.">
            <Textarea id="rule-reason" value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </form>
      )}
    </Dialog>
  );
}

function ConfirmRetire({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const invalidate = useInvalidateRules();
  const toast = useToast();
  const retire = useMutation({
    mutationFn: () => api<Rule>(`/rules/${rule.id}/retire`, { method: "POST" }),
    onSuccess: () => {
      invalidate();
      toast("success", rule.status === "draft" ? "Draft discarded." : `${rule.name} retired.`);
      onClose();
    },
  });
  const isDraft = rule.status === "draft";
  return (
    <Dialog
      open
      onClose={onClose}
      title={isDraft ? "Discard this draft?" : "Retire this rule?"}
      description={
        isDraft
          ? "The draft is kept in history but will never go live."
          : "It stops contributing to scores straight away. Past assessments keep their record of it."
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={retire.isPending} onClick={() => retire.mutate()}>
            {isDraft ? "Discard draft" : "Retire rule"}
          </Button>
        </>
      }
    >
      <p className="text-sm text-fg">
        {rule.name} <span className="font-mono text-xs text-subtle">v{rule.version}</span>
      </p>
      {retire.isError && (
        <div className="mt-3">
          <FormError error={retire.error} />
        </div>
      )}
    </Dialog>
  );
}

export function CustomPanel({ data }: { data: RulesResponse }) {
  const { can } = useSession();
  const invalidate = useInvalidateRules();
  const toast = useToast();
  const [builder, setBuilder] = useState<{ base: Rule | null } | null>(null);
  const [retiring, setRetiring] = useState<Rule | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const submit = useMutation({
    mutationFn: (id: string) => api<Rule>(`/rules/${id}/submit`, { method: "POST" }),
    onSuccess: () => {
      invalidate();
      toast("success", "Rule submitted for approval.");
    },
    onError: (e) => toast("error", errorMessage(e)),
  });

  const rules = data.custom.filter((r) => r.status === "active" || r.status === "draft" || r.status === "pending_approval");
  const busyCodes = new Set(data.custom.filter((r) => r.status === "draft" || r.status === "pending_approval").map((r) => r.code));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted">
          Write your own rules from the behavioural features we compute for every transaction. Test a draft against
          history before sending it for approval.
        </p>
        {can("rules:edit") && (
          <Button onClick={() => setBuilder({ base: null })}>
            <Plus className="size-4" aria-hidden /> New rule
          </Button>
        )}
      </div>
      {rules.length === 0 ? (
        <Card>
          <EmptyState
            icon={<ShieldAlert className="size-5" />}
            title="No custom rules yet"
            description="Built-in typologies already run on every transaction. Add a custom rule for patterns specific to your institution."
            action={
              can("rules:edit") ? (
                <Button variant="secondary" onClick={() => setBuilder({ base: null })}>
                  <Plus className="size-4" aria-hidden /> New rule
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {rules.map((r) => (
            <Card key={r.id} className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-fg">{r.name}</p>
                    <StatusBadge status={r.status} />
                    {!r.enabled && <Badge>Disabled</Badge>}
                  </div>
                  <p className="font-mono text-xs text-subtle">
                    {r.code} · v{r.version}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
                  <span>
                    Weight <span className="font-semibold text-fg tabular-nums">{r.weight}</span>
                  </span>
                  <SeverityBadge severity={r.severity} />
                  <Badge tone="info">{typologyLabel(r.typology)}</Badge>
                </div>
              </div>
              {r.description && <p className="text-[13px] text-muted">{r.description}</p>}
              <ConfigList config={r.config} features={data.features} kind="custom" />
              <p className="text-xs text-subtle">
                {r.status === "active"
                  ? `Approved by ${r.approved_by ?? "—"} on ${formatDateTime(r.approved_at)}`
                  : `Drafted by ${r.created_by ?? "—"} on ${formatDateTime(r.created_at)}`}
              </p>
              {testing === r.id && <ReplayTest ruleId={r.id} />}
              <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
                <Button size="sm" variant="ghost" onClick={() => setTesting(testing === r.id ? null : r.id)}>
                  <FlaskConical className="size-3.5" aria-hidden /> {testing === r.id ? "Hide test" : "Test against history"}
                </Button>
                {r.status === "draft" && can("rules:edit") && (
                  <Button
                    size="sm"
                    loading={submit.isPending && submit.variables === r.id}
                    onClick={() => submit.mutate(r.id)}
                  >
                    Submit for approval
                  </Button>
                )}
                {r.status === "active" && can("rules:edit") && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busyCodes.has(r.code)}
                    title={busyCodes.has(r.code) ? "A newer version is already in progress" : undefined}
                    onClick={() => setBuilder({ base: r })}
                  >
                    <Pencil className="size-3.5" aria-hidden /> New version
                  </Button>
                )}
                {(r.status === "active" || r.status === "draft") && can("rules:approve") && (
                  <Button size="sm" variant="ghost" className="text-critical-text" onClick={() => setRetiring(r)}>
                    {r.status === "draft" ? "Discard" : "Retire"}
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {builder && <RuleBuilderDialog data={data} base={builder.base} onClose={() => setBuilder(null)} />}
      {retiring && <ConfirmRetire rule={retiring} onClose={() => setRetiring(null)} />}
    </div>
  );
}

// --- Pending approval ------------------------------------------------------------------------

function DecisionDialog({
  rule,
  approve,
  onClose,
}: {
  rule: Rule;
  approve: boolean;
  onClose: () => void;
}) {
  const invalidate = useInvalidateRules();
  const toast = useToast();
  const [comment, setComment] = useState("");
  const decide = useMutation({
    mutationFn: () =>
      api<Rule>(`/rules/${rule.id}/approve`, { method: "POST", body: { approve, comment: comment.trim() } }),
    onSuccess: () => {
      invalidate();
      toast("success", approve ? `${rule.name} v${rule.version} is now live.` : "Change rejected.");
      onClose();
    },
  });
  const isSelf = decide.error instanceof ApiError && decide.error.status === 403;

  return (
    <Dialog
      open
      onClose={onClose}
      title={approve ? "Approve this change?" : "Reject this change?"}
      description={
        approve
          ? "It goes live immediately and replaces the current version. New assessments will use it."
          : "The change is closed and kept in history. The author can draft a new one."
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={approve ? "primary" : "danger"}
            loading={decide.isPending}
            disabled={comment.trim().length < 3}
            onClick={() => decide.mutate()}
          >
            {approve ? "Approve and activate" : "Reject change"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-fg">
          {rule.name} <span className="font-mono text-xs text-subtle">v{rule.version}</span>
        </p>
        {decide.isError && (
          <Callout tone="critical" icon={isSelf ? <Users className="size-4" /> : undefined}>
            {errorMessage(decide.error)}
            {isSelf && " Ask another approver on your team to review it."}
          </Callout>
        )}
        <Field label="Comment" htmlFor="decision-comment" hint="Required (at least 3 characters). Recorded in the audit trail.">
          <Textarea
            id="decision-comment"
            value={comment}
            maxLength={2000}
            onChange={(e) => setComment(e.target.value)}
            placeholder={approve ? "Reviewed the replay results; precision looks acceptable." : "Too broad: flags most salary transfers."}
          />
        </Field>
      </div>
    </Dialog>
  );
}

export function PendingPanel({ data }: { data: RulesResponse }) {
  const { can, me } = useSession();
  const [decision, setDecision] = useState<{ rule: Rule; approve: boolean } | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const myNames = new Set([me.user.full_name, me.user.email].filter(Boolean));
  const builtinByCode = new Map(data.builtins.map((b) => [b.code, b]));

  return (
    <div className="space-y-4">
      <Callout tone="info" icon={<Users className="size-4" />} title="Four-eyes approval">
        A change must be approved by someone other than the person who drafted or submitted it. The system blocks
        self-approval.
      </Callout>
      {data.pending.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CheckCircle2 className="size-5" />}
            title="Nothing waiting for approval"
            description="Submitted rule changes appear here until someone approves or rejects them."
          />
        </Card>
      ) : (
        data.pending.map((r) => {
          const mine = (r.created_by && myNames.has(r.created_by)) || (r.submitted_by && myNames.has(r.submitted_by));
          const b = r.kind === "builtin" ? builtinByCode.get(r.code) : undefined;
          return (
            <Card key={r.id} className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-fg">{r.name}</p>
                    <Badge tone={r.kind === "builtin" ? "primary" : "info"}>
                      {r.kind === "builtin" ? "Built-in change" : "Custom rule"}
                    </Badge>
                    {!r.enabled && <Badge tone="warning">Turns rule off</Badge>}
                  </div>
                  <p className="font-mono text-xs text-subtle">
                    {r.code} · v{r.version}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
                  <span>
                    Weight <span className="font-semibold text-fg tabular-nums">{r.weight}</span>
                    {b && b.effective.weight !== r.weight && (
                      <span className="text-xs text-subtle"> (now {b.effective.weight})</span>
                    )}
                  </span>
                  <SeverityBadge severity={r.severity} />
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-surface-2/60 p-3 text-[13px]">
                <p className="text-xs font-medium tracking-wide text-subtle uppercase">Reason</p>
                <p className="mt-1 whitespace-pre-wrap text-fg">{r.change_reason}</p>
              </div>
              {r.kind === "builtin" && b ? (
                <ConfigList config={{ ...b.defaults, ...(r.config as Record<string, number>) }} defaults={b.defaults} features={data.features} kind="builtin" />
              ) : (
                <ConfigList config={r.config} features={data.features} kind={r.kind} />
              )}
              <p className="text-xs text-subtle">
                Drafted by {r.created_by ?? "—"}
                {r.submitted_by && r.submitted_by !== r.created_by && `, submitted by ${r.submitted_by}`} ·{" "}
                {formatDateTime(r.updated_at)}
              </p>
              {testing === r.id && <ReplayTest ruleId={r.id} />}
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
                {mine && can("rules:approve") && (
                  <p className="mr-auto text-[13px] text-muted">You made this change, so a colleague must approve it.</p>
                )}
                <Button size="sm" variant="ghost" onClick={() => setTesting(testing === r.id ? null : r.id)}>
                  <FlaskConical className="size-3.5" aria-hidden /> {testing === r.id ? "Hide test" : "Test against history"}
                </Button>
                {can("rules:approve") && (
                  <>
                    <Button size="sm" variant="secondary" disabled={!!mine} onClick={() => setDecision({ rule: r, approve: false })}>
                      <XCircle className="size-3.5" aria-hidden /> Reject
                    </Button>
                    <Button size="sm" disabled={!!mine} onClick={() => setDecision({ rule: r, approve: true })}>
                      <CheckCircle2 className="size-3.5" aria-hidden /> Approve
                    </Button>
                  </>
                )}
              </div>
            </Card>
          );
        })
      )}
      {decision && <DecisionDialog rule={decision.rule} approve={decision.approve} onClose={() => setDecision(null)} />}
    </div>
  );
}

// --- History ---------------------------------------------------------------------------------

export function HistoryPanel({ data }: { data: RulesResponse }) {
  const rows = [...data.history].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  if (!rows.length) {
    return (
      <Card>
        <EmptyState
          icon={<History className="size-5" />}
          title="No history yet"
          description="Retired and rejected rule versions are kept here for audit."
        />
      </Card>
    );
  }
  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader title="Rule history" description="Retired and rejected versions (latest 100). Nothing is edited in place." />
      </div>
      <Table>
        <thead>
          <tr>
            <Th>Rule</Th>
            <Th>Status</Th>
            <Th>Weight</Th>
            <Th>Reason</Th>
            <Th>People</Th>
            <Th>Updated</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <Td>
                <p className="font-medium text-fg">{r.name}</p>
                <p className="font-mono text-xs text-subtle">
                  {r.code} v{r.version}
                </p>
              </Td>
              <Td>
                <StatusBadge status={r.status} />
              </Td>
              <Td className="tabular-nums">{r.weight}</Td>
              <Td className="max-w-xs text-[13px] text-muted">
                <span className="line-clamp-2">{r.change_reason}</span>
              </Td>
              <Td className="text-xs whitespace-nowrap text-muted">
                <p>By {r.created_by ?? "—"}</p>
                {r.approved_by && <p>Approved by {r.approved_by}</p>}
              </Td>
              <Td className="text-[13px] whitespace-nowrap text-muted">{formatDateTime(r.updated_at)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

// --- Risk policy -----------------------------------------------------------------------------

function PolicyForm({ policy, editable }: { policy: PolicyResponse; editable: boolean }) {
  const queryClient = useQueryClient();
  const policyKey = useOrgKey("policy");
  const rulesKey = useOrgKey("rules");
  const toast = useToast();
  const [alertAt, setAlertAt] = useState(String(policy.alert_at));
  const [reviewAt, setReviewAt] = useState(String(policy.review_at));
  const [holdAt, setHoldAt] = useState(String(policy.hold_at));
  const [holdEnabled, setHoldEnabled] = useState(policy.hold_enabled);
  const [fallback, setFallback] = useState<Fallback>(policy.fallback);
  const [largeAmount, setLargeAmount] = useState(String(policy.large_amount));
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api<PolicyVersion>("/policy", {
        method: "PUT",
        body: {
          alert_at: Number(alertAt),
          review_at: Number(reviewAt),
          hold_at: Number(holdAt),
          hold_enabled: holdEnabled,
          fallback,
          large_amount: Number(largeAmount),
          reason: reason.trim(),
        },
      }),
    onSuccess: (p) => {
      queryClient.invalidateQueries({ queryKey: policyKey });
      queryClient.invalidateQueries({ queryKey: rulesKey });
      toast("success", `Risk policy v${p.version} is now active.`);
    },
  });

  const dirty =
    alertAt !== String(policy.alert_at) ||
    reviewAt !== String(policy.review_at) ||
    holdAt !== String(policy.hold_at) ||
    holdEnabled !== policy.hold_enabled ||
    fallback !== policy.fallback ||
    largeAmount !== String(policy.large_amount);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    const nums = { "Alert threshold": alertAt, "Review threshold": reviewAt, "Hold threshold": holdAt };
    for (const [label, v] of Object.entries(nums)) {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 100) return setLocalError(`${label} must be a whole number from 1 to 100.`);
    }
    if (holdEnabled && Number(holdAt) < Number(reviewAt))
      return setLocalError("The hold threshold must be at or above the review threshold.");
    if (!(Number(largeAmount) > 0)) return setLocalError("The large-amount threshold must be more than zero.");
    if (reason.trim().length < 5) return setLocalError("Explain the reason for this change (at least 5 characters).");
    save.mutate();
  }

  const disabled = !editable || save.isPending;
  const fb = FALLBACKS.find((f) => f.value === fallback);

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-5">
      {localError && <Callout tone="critical">{localError}</Callout>}
      {save.isError && <FormError error={save.error} />}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Raise an alert at" htmlFor="pol-alert" hint="Score 1–100. Creates an alert for analysts.">
          <Input id="pol-alert" type="number" min={1} max={100} value={alertAt} onChange={(e) => setAlertAt(e.target.value)} disabled={disabled} />
        </Field>
        <Field label="Recommend review at" htmlFor="pol-review" hint="Score 1–100. Response says “review”.">
          <Input id="pol-review" type="number" min={1} max={100} value={reviewAt} onChange={(e) => setReviewAt(e.target.value)} disabled={disabled} />
        </Field>
        <Field label="Recommend hold at" htmlFor="pol-hold" hint="Only used when hold is enabled.">
          <Input id="pol-hold" type="number" min={1} max={100} value={holdAt} onChange={(e) => setHoldAt(e.target.value)} disabled={disabled} />
        </Field>
      </div>

      <ScoreBands alertAt={Number(alertAt)} reviewAt={Number(reviewAt)} holdAt={Number(holdAt)} holdEnabled={holdEnabled} />

      <div className="space-y-2">
        <label className="flex items-start gap-3 rounded-[var(--radius-control)] border border-border p-3">
          <input
            type="checkbox"
            checked={holdEnabled}
            onChange={(e) => setHoldEnabled(e.target.checked)}
            disabled={disabled}
            className="mt-0.5 size-4 accent-[var(--primary)]"
          />
          <span>
            <span className="block text-sm font-medium text-fg">Recommend &ldquo;hold&rdquo; for the highest scores</span>
            <span className="block text-[13px] text-muted">
              When off, the strongest recommendation is &ldquo;review&rdquo;.
            </span>
          </span>
        </label>
        {holdEnabled && (
          <Callout tone="warning" icon={<TriangleAlert className="size-4" />} title="Only enable hold after pilot calibration">
            Holds delay real customers&apos; money. Run the pilot in review-only mode first, check precision on labelled
            outcomes, and agree the hold threshold with operations before turning this on.
          </Callout>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="If the service is unavailable" htmlFor="pol-fallback" hint={fb?.help}>
          <Select id="pol-fallback" value={fallback} onChange={(e) => setFallback(e.target.value as Fallback)} disabled={disabled}>
            {FALLBACKS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Large-amount threshold (GH₵)"
          htmlFor="pol-large"
          hint="Used by amount and structuring rules (e.g. payments just under this value)."
        >
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-subtle">GH₵</span>
            <Input
              id="pol-large"
              type="number"
              min={1}
              step="0.01"
              value={largeAmount}
              onChange={(e) => setLargeAmount(e.target.value)}
              disabled={disabled}
              className="pl-12"
            />
          </div>
        </Field>
      </div>
      <p className="text-xs text-subtle">
        The fallback mode is documented for your integration team; your own payment system applies it when it can&apos;t
        reach us.
      </p>

      {editable && (
        <>
          <Field label="Reason for change" htmlFor="pol-reason" hint="Required. Recorded in the audit trail.">
            <Textarea id="pol-reason" value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} disabled={save.isPending} />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" loading={save.isPending} disabled={!dirty}>
              Save as v{policy.version + 1}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

function ScoreBands({
  alertAt,
  reviewAt,
  holdAt,
  holdEnabled,
}: {
  alertAt: number;
  reviewAt: number;
  holdAt: number;
  holdEnabled: boolean;
}) {
  const clamp = (n: number) => (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0);
  const r = clamp(reviewAt);
  const h = holdEnabled ? Math.max(r, clamp(holdAt)) : 100;
  const a = clamp(alertAt);
  return (
    <div aria-hidden className="space-y-1">
      <div className="relative flex h-3 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full bg-success/60" style={{ width: `${r}%` }} />
        <div className="h-full bg-warning/70" style={{ width: `${h - r}%` }} />
        {holdEnabled && <div className="h-full bg-critical/70" style={{ width: `${100 - h}%` }} />}
        <div className="absolute inset-y-0 w-0.5 bg-fg" style={{ left: `${a}%` }} title="Alert threshold" />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1">
          <span className="size-2 rounded-full bg-success/60" /> Allow below {r}
        </span>
        <span className="flex items-center gap-1">
          <span className="size-2 rounded-full bg-warning/70" /> Review {r}
          {holdEnabled ? `–${h - 1}` : "+"}
        </span>
        {holdEnabled && (
          <span className="flex items-center gap-1">
            <span className="size-2 rounded-full bg-critical/70" /> Hold {h}+
          </span>
        )}
        <span className="flex items-center gap-1">
          <span className="h-2 w-0.5 bg-fg" /> Alert at {a}
        </span>
      </div>
    </div>
  );
}

export function PolicyPanel() {
  const { can } = useSession();
  const editable = can("policy:manage");
  const policy = useQuery({
    queryKey: useOrgKey("policy"),
    queryFn: () => api<PolicyResponse>("/policy"),
  });

  if (policy.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-80" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (policy.isError) return <Callout tone="critical">{errorMessage(policy.error)}</Callout>;
  const p = policy.data;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              Risk policy <Badge tone="primary">v{p.version}</Badge>
            </span>
          }
          description={`How scores turn into recommendations. Active since ${formatDateTime(p.created_at)}.`}
        />
        {!editable && (
          <div className="mb-4">
            <Callout tone="neutral" icon={<Lock className="size-4" />}>
              You can view the policy. Changing it needs the policy management permission.
            </Callout>
          </div>
        )}
        <PolicyForm key={p.version} policy={p} editable={editable} />
      </Card>

      <Card padded={false}>
        <div className="p-5 pb-0">
          <CardHeader title="Version history" description="Every change creates a new version. The latest 20 are shown." />
        </div>
        {p.history.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted">No earlier versions.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Version</Th>
                <Th>Alert</Th>
                <Th>Review</Th>
                <Th>Hold</Th>
                <Th>Fallback</Th>
                <Th>Large amount</Th>
                <Th>Created</Th>
              </tr>
            </thead>
            <tbody>
              {p.history.map((h) => (
                <tr key={h.version}>
                  <Td>
                    <span className="font-medium">v{h.version}</span>
                    {h.version === p.version && (
                      <Badge tone="success" className="ml-2">
                        Active
                      </Badge>
                    )}
                  </Td>
                  <Td className="tabular-nums">{h.alert_at}</Td>
                  <Td className="tabular-nums">{h.review_at}</Td>
                  <Td className="tabular-nums">{h.hold_enabled ? h.hold_at : <span className="text-subtle">Off</span>}</Td>
                  <Td className="text-[13px] whitespace-nowrap">{FALLBACKS.find((f) => f.value === h.fallback)?.label ?? h.fallback}</Td>
                  <Td className="whitespace-nowrap tabular-nums">{cedis(h.large_amount)}</Td>
                  <Td className="text-[13px] whitespace-nowrap text-muted">{formatDateTime(h.created_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
