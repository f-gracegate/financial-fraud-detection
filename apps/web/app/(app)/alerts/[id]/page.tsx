"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Briefcase, CircleCheck, ExternalLink, Merge, ShieldAlert, UserCheck } from "lucide-react";
import Link from "next/link";
import { use, useState, type FormEvent } from "react";
import { Dialog } from "@/components/dialog";
import {
  AlertStatusBadge,
  CaseStatusBadge,
  CreateCaseDialog,
  Gate,
  InlineError,
  MemberSelect,
  NoAccess,
  RiskBadge,
  SignalList,
  formatMoney,
  humanize,
  type AccountProfile,
  type Alert,
  type AlertDetail,
  type AlertItem,
} from "@/components/investigation-ui";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  CardHeader,
  EmptyState,
  Field,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
} from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { formatDate, formatDateTime, timeAgo } from "@/lib/format";
import {
  ACTIONS,
  CHANNELS,
  CONFIDENCE,
  DISPOSITIONS,
  TRANSACTION_TYPES,
  typologyLabel,
} from "@/lib/labels";

const NEEDS_REASON = new Set(["false_positive", "legitimate_unusual"]);
const dispositionLabel = (v: string | null) => DISPOSITIONS.find((d) => d.value === v)?.label ?? humanize(v);

const SETTABLE_STATUS = [
  { value: "assigned", label: "Assigned" },
  { value: "investigating", label: "Investigating" },
  { value: "escalated", label: "Escalated" },
];

function useAlertMutation(id: string) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<Alert>(`/alerts/${id}`, { method: "PATCH", body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [...orgKey, "alerts"] }),
  });
}

function TransactionCard({ item }: { item: AlertItem }) {
  const action = item.recommended_action ? ACTIONS[item.recommended_action] : null;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            href={`/transactions/${item.id}`}
            className="inline-flex items-center gap-1.5 font-mono text-[13px] font-medium text-primary-text hover:underline"
          >
            {item.transaction_ref}
            <ExternalLink className="size-3.5" aria-hidden />
          </Link>
          <p className="mt-0.5 text-xs text-muted">
            {formatDateTime(item.occurred_at)} · {CHANNELS[item.channel] ?? humanize(item.channel)} ·{" "}
            {TRANSACTION_TYPES[item.transaction_type] ?? humanize(item.transaction_type)}
          </p>
        </div>
        <div className="text-right">
          <p className="font-heading text-lg font-semibold tabular-nums text-fg">
            {formatMoney(item.amount, item.currency)}
          </p>
          <p className="text-xs text-muted">{humanize(item.direction)}</p>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-subtle">Risk</dt>
          <dd className="mt-1">
            <RiskBadge level={item.risk_level} score={item.risk_score} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-subtle">Recommended</dt>
          <dd className="mt-1">{action ? <Badge tone={action.tone}>{action.label}</Badge> : "—"}</dd>
        </div>
        <div>
          <dt className="text-xs text-subtle">Beneficiary</dt>
          <dd className="mt-1 font-mono text-[13px] text-fg">
            {item.beneficiary ? `${humanize(item.beneficiary.kind)} ${item.beneficiary.ref_hint}` : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-subtle">Confidence</dt>
          <dd className="mt-1 text-fg">{(item.confidence && CONFIDENCE[item.confidence]) || "—"}</dd>
        </div>
      </dl>

      <div className="mt-5 border-t border-border pt-4">
        <h3 className="mb-3 text-xs font-medium tracking-wide text-muted uppercase">Why it was flagged</h3>
        <SignalList signals={item.signals ?? []} />
      </div>
    </Card>
  );
}

function AccountContext({ alert }: { alert: AlertDetail }) {
  const { can } = useSession();
  const canRead = can("activity:read");
  const profile = useQuery({
    queryKey: useOrgKey("accounts", alert.account.id, "profile"),
    queryFn: () => api<AccountProfile>(`/accounts/${alert.account.id}/profile`),
    enabled: canRead,
  });
  const p = profile.data;
  const otherAlerts = p?.alerts.filter((a) => a.id !== alert.id) ?? [];

  return (
    <Card>
      <CardHeader
        title="Account context"
        action={
          canRead && (
            <Link href={`/accounts/${alert.account.id}`} className="text-[13px] font-medium text-primary-text hover:underline">
              Open profile
            </Link>
          )
        }
      />
      <p className="font-mono text-sm text-fg">{alert.account.ref_hint}</p>
      {!canRead ? (
        <p className="mt-2 text-[13px] text-muted">Your role can&apos;t view account activity.</p>
      ) : profile.isPending ? (
        <Skeleton className="mt-3 h-32" />
      ) : profile.isError ? (
        <div className="mt-3">
          <InlineError error={profile.error} />
        </div>
      ) : p ? (
        <div className="mt-3 space-y-4">
          <div className="flex flex-wrap gap-2">
            <RiskBadge level={p.account.risk_level} />
            <Badge>{humanize(p.account.account_type)}</Badge>
            {p.account.watch && <Badge tone="warning">On watch</Badge>}
            {p.account.confirmed_fraud_link && <Badge tone="critical">On watchlist</Badge>}
          </div>
          <dl className="space-y-2 text-sm">
            {[
              ["Opened", formatDate(p.account.opened_at)],
              ["Last activity", timeAgo(p.account.last_activity_at)],
              ["Outgoing (90 days)", p.behaviour.outgoing_90d.toLocaleString("en-GB")],
              ["Typical payment", formatMoney(p.behaviour.median_amount)],
              ["Largest payment", formatMoney(p.behaviour.largest_amount)],
              ["Devices used", String(p.behaviour.devices_used)],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-muted">{k}</dt>
                <dd className="text-right tabular-nums text-fg">{v}</dd>
              </div>
            ))}
          </dl>
          {(otherAlerts.length > 0 || p.cases.length > 0) && (
            <div className="space-y-2 border-t border-border pt-3">
              {otherAlerts.length > 0 && (
                <p className="text-[13px] text-muted">
                  {otherAlerts.length} other alert{otherAlerts.length === 1 ? "" : "s"} on this account.
                </p>
              )}
              {p.cases.map((c) => (
                <Link
                  key={c.id}
                  href={`/investigations/${c.id}`}
                  className="flex items-center justify-between gap-2 text-sm hover:underline"
                >
                  <span className="font-mono text-[13px] text-primary-text">{c.case_number}</span>
                  <CaseStatusBadge status={c.status} />
                </Link>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </Card>
  );
}

function CloseDialog({ alert, onClose }: { alert: AlertDetail; onClose: () => void }) {
  const toast = useToast();
  const update = useAlertMutation(alert.id);
  const [disposition, setDisposition] = useState("");
  const [reason, setReason] = useState("");
  const needsReason = NEEDS_REASON.has(disposition);
  const reasonOk = !needsReason || reason.trim().length >= 5;
  const valid = !!disposition && reasonOk;

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Close ${alert.reference}`}
      description="Record what you found. Confirmed fraud marks the transactions and adds receiving beneficiaries to the watchlist. It never freezes accounts or reverses payments."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="close-alert" loading={update.isPending} disabled={!valid}>
            Close alert
          </Button>
        </>
      }
    >
      <form
        id="close-alert"
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!valid) return;
          update.mutate(
            { status: "closed", disposition, disposition_reason: reason.trim() || null },
            {
              onSuccess: () => {
                toast("success", `${alert.reference} closed as ${dispositionLabel(disposition).toLowerCase()}.`);
                onClose();
              },
            },
          );
        }}
      >
        <Field label="Disposition" htmlFor="alert-disposition">
          <Select id="alert-disposition" value={disposition} onChange={(e) => setDisposition(e.target.value)}>
            <option value="">Choose a disposition</option>
            {DISPOSITIONS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Reason"
          htmlFor="alert-reason"
          optional={!needsReason}
          hint={needsReason ? "Required: explain why this is not fraud (at least 5 characters)." : undefined}
          error={needsReason && reason.length > 0 && !reasonOk ? "Add a little more detail." : undefined}
        >
          <Textarea
            id="alert-reason"
            value={reason}
            maxLength={2000}
            rows={3}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Customer confirmed the payment by phone; matches their salary cycle."
            invalid={needsReason && reason.length > 0 && !reasonOk}
          />
        </Field>
        <InlineError error={update.error} />
      </form>
    </Dialog>
  );
}

function ActionsCard({ alert }: { alert: AlertDetail }) {
  const { can, me } = useSession();
  const toast = useToast();
  const canManage = can("alerts:manage");
  const canOpenCase = can("cases:manage");
  const closed = alert.status === "closed";
  const assign = useAlertMutation(alert.id);
  const status = useAlertMutation(alert.id);
  const [closing, setClosing] = useState(false);
  const [opening, setOpening] = useState(false);

  const manageReason = !canManage
    ? "Your role can't change alerts (needs alert management)."
    : closed
      ? "This alert is closed."
      : null;
  const caseReason = !canOpenCase
    ? "Your role can't open investigations (needs case management)."
    : closed
      ? "This alert is closed."
      : null;

  return (
    <Card>
      <CardHeader title="Actions" />
      <div className="space-y-4">
        <Field label="Assignee" htmlFor="alert-assignee">
          <Gate reason={manageReason} className="w-full">
            <MemberSelect
              id="alert-assignee"
              value={alert.assignee_id ?? ""}
              currentName={alert.assignee}
              permission="alerts:manage"
              disabled={!!manageReason || assign.isPending}
              onChange={(v) =>
                assign.mutate(
                  { assignee_id: v || null },
                  { onSuccess: (a) => toast("success", a.assignee ? `Assigned to ${a.assignee}.` : "Alert unassigned.") },
                )
              }
            />
          </Gate>
        </Field>
        {alert.assignee_id !== me.user.id && (
          <Gate reason={manageReason}>
            <Button
              variant="secondary"
              size="sm"
              disabled={!!manageReason}
              loading={assign.isPending}
              onClick={() =>
                assign.mutate({ assignee_id: me.user.id }, { onSuccess: () => toast("success", "Assigned to you.") })
              }
            >
              <UserCheck className="size-4" aria-hidden />
              Assign to me
            </Button>
          </Gate>
        )}
        <InlineError error={assign.error} />

        <Field label="Status" htmlFor="alert-status">
          <Gate reason={manageReason} className="w-full">
            <Select
              id="alert-status"
              value={SETTABLE_STATUS.some((s) => s.value === alert.status) ? alert.status : ""}
              disabled={!!manageReason || status.isPending}
              onChange={(e) =>
                e.target.value &&
                status.mutate(
                  { status: e.target.value },
                  { onSuccess: (a) => toast("success", `Status set to ${humanize(a.status).toLowerCase()}.`) },
                )
              }
            >
              <option value="" disabled>
                {closed ? "Closed" : "New"}
              </option>
              {SETTABLE_STATUS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Gate>
        </Field>
        <InlineError error={status.error} />

        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <Gate reason={manageReason} className="w-full">
            <Button className="w-full" disabled={!!manageReason} onClick={() => setClosing(true)}>
              <CircleCheck className="size-4" aria-hidden />
              Close with disposition
            </Button>
          </Gate>
          {alert.case_id ? (
            <ButtonLink href={`/investigations/${alert.case_id}`} variant="secondary" className="w-full">
              <Briefcase className="size-4" aria-hidden />
              View linked investigation
            </ButtonLink>
          ) : (
            <Gate reason={caseReason} className="w-full">
              <Button variant="secondary" className="w-full" disabled={!!caseReason} onClick={() => setOpening(true)}>
                <Briefcase className="size-4" aria-hidden />
                Open investigation from this alert
              </Button>
            </Gate>
          )}
        </div>
      </div>

      {closing && <CloseDialog alert={alert} onClose={() => setClosing(false)} />}
      {opening && (
        <CreateCaseDialog
          open
          onClose={() => setOpening(false)}
          alertIds={[alert.id]}
          defaultTitle={alert.title}
          defaultPriority={alert.risk_level === "critical" ? "critical" : alert.risk_level === "high" ? "high" : "medium"}
          context={`Links ${alert.reference} and its ${alert.transactions} transaction${alert.transactions === 1 ? "" : "s"}.`}
        />
      )}
    </Card>
  );
}

export default function AlertDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const allowed = can("alerts:read");

  const { data: alert, isPending, isError, error, refetch } = useQuery({
    queryKey: useOrgKey("alerts", "detail", id),
    queryFn: () => api<AlertDetail>(`/alerts/${id}`),
    enabled: allowed,
  });

  if (!allowed) return <NoAccess what="fraud alerts" />;

  const back = (
    <Link href="/alerts" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
      <ArrowLeft className="size-4" aria-hidden /> Alert queue
    </Link>
  );

  if (isPending) {
    return (
      <div className="space-y-6">
        {back}
        <Skeleton className="h-16" />
        <div className="grid gap-6 lg:grid-cols-3">
          <Skeleton className="h-96 lg:col-span-2" />
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }
  if (isError || !alert) {
    return (
      <div>
        {back}
        <Card>
          <EmptyState
            title="We couldn't load this alert"
            description={errorMessage(error)}
            action={
              <Button variant="secondary" onClick={() => refetch()}>
                Try again
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        back={back}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono text-base font-medium text-subtle">{alert.reference}</span>
            <span className="min-w-0 break-words">{alert.title}</span>
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <RiskBadge level={alert.risk_level} score={alert.risk_score} />
            <AlertStatusBadge status={alert.status} />
            <Badge>{alert.typology_label ?? typologyLabel(alert.typology)}</Badge>
            <span className="text-xs text-subtle">
              Raised {formatDateTime(alert.created_at)} · {alert.assignee ? `Assigned to ${alert.assignee}` : "Unassigned"}
            </span>
          </span>
        }
      />

      {alert.merged_into && (
        <Callout
          tone="neutral"
          icon={<Merge className="size-4" />}
          title="Merged into another alert"
          action={
            <ButtonLink href={`/alerts/${alert.merged_into}`} variant="secondary" size="sm">
              Open it
            </ButtonLink>
          }
        >
          This alert was closed as a duplicate. Its transactions are reviewed on the alert it was merged into.
        </Callout>
      )}
      {alert.status === "closed" && !alert.merged_into && (
        <Callout tone="neutral" icon={<CircleCheck className="size-4" />} title={`Closed as ${dispositionLabel(alert.disposition)}`}>
          {alert.disposition_reason || "No reason recorded."}
          {alert.closed_at && <span className="block text-xs">{formatDateTime(alert.closed_at)}</span>}
        </Callout>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-[15px] font-semibold text-fg">
              Linked transactions <span className="font-normal text-muted">({alert.items.length})</span>
            </h2>
            <p className="text-sm text-muted">
              Value at risk <span className="font-semibold tabular-nums text-fg">{formatMoney(alert.amount_at_risk)}</span>
            </p>
          </div>
          {alert.items.length === 0 ? (
            <Card>
              <EmptyState icon={<ShieldAlert className="size-5" />} title="No transactions linked" />
            </Card>
          ) : (
            alert.items.map((item) => <TransactionCard key={item.assessment_id} item={item} />)
          )}
        </div>

        <div className="space-y-6">
          <ActionsCard alert={alert} />
          <AccountContext alert={alert} />
        </div>
      </div>
    </div>
  );
}
