"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Briefcase, CircleAlert, History, UserSearch } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState, type FormEvent } from "react";
import {
  ActionBadge,
  BeneficiaryRiskPanel,
  ConfidenceText,
  DecisionBadge,
  Disclaimer,
  EventTimeline,
  KeyValue,
  MiniTxTable,
  RiskBadge,
  SignalList,
  StatusBadge,
  channelLabel,
  formatGhs,
  humanize,
  suggestedSteps,
  txTypeLabel,
  type TxDetail,
} from "@/components/activity-ui";
import { Dialog } from "@/components/dialog";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  ButtonLink,
  Callout,
  Card,
  CardHeader,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Td,
  Th,
} from "@/components/ui";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { ALERT_STATUS, auditLabel, typologyLabel } from "@/lib/labels";

function BackLink() {
  return (
    <Link
      href="/transactions"
      className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
    >
      <ArrowLeft className="size-4" aria-hidden /> Transactions
    </Link>
  );
}

const PRIORITY_FOR: Record<string, string> = {
  critical: "critical",
  high: "high",
  medium: "medium",
};

function OpenCaseDialog({
  tx,
  open,
  onClose,
}: {
  tx: TxDetail;
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = useState(
    `${tx.typology_label ?? (tx.typology ? typologyLabel(tx.typology) : "Suspicious transaction")}:${formatGhs(tx.amount)} from account ${tx.account.ref_hint}`.slice(
      0,
      200,
    ),
  );
  const [priority, setPriority] = useState(PRIORITY_FOR[tx.risk_level ?? ""] ?? "low");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useMutation({
    mutationFn: () =>
      api<{ id: string; case_number: string }>("/cases", {
        method: "POST",
        body: { title: title.trim(), transaction_ids: [tx.id], priority },
      }),
    onSuccess: (c) => {
      toast("success", `Investigation ${c.case_number} opened.`);
      router.push(`/investigations/${c.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Open an investigation"
      description="Creates a case with this transaction attached and assigns it to you."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="open-case-form"
            loading={create.isPending}
            disabled={title.trim().length < 3}
          >
            Open investigation
          </Button>
        </>
      }
    >
      <form
        id="open-case-form"
        className="space-y-4"
        noValidate
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setErrors({});
          create.mutate();
        }}
      >
        {create.isError && !errors.title && (
          <Callout tone="critical">{errorMessage(create.error)}</Callout>
        )}
        <Field label="Title" htmlFor="case-title" error={errors.title}>
          <Input
            id="case-title"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            invalid={!!errors.title}
          />
        </Field>
        <Field label="Priority" htmlFor="case-priority">
          <Select id="case-priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}

export default function TransactionPage({ params }: PageProps<"/transactions/[id]">) {
  const { id } = use(params);
  const { can } = useSession();
  const key = useOrgKey("transaction", id);
  const [caseOpen, setCaseOpen] = useState(false);
  const { data: tx, isPending, error, refetch } = useQuery({
    queryKey: key,
    queryFn: () => api<TxDetail>(`/transactions/${id}`),
    retry: (n, err) => !(err instanceof ApiError && [403, 404, 422].includes(err.status)) && n < 2,
  });

  if (isPending) {
    return (
      <>
        <BackLink />
        <Skeleton className="mb-6 h-24" />
        <div className="grid gap-6 lg:grid-cols-3">
          <Skeleton className="h-72 lg:col-span-2" />
          <Skeleton className="h-72" />
        </div>
      </>
    );
  }
  if (error) {
    const missing = error instanceof ApiError && (error.status === 404 || error.status === 422);
    return (
      <>
        <BackLink />
        <Callout
          tone={missing ? "warning" : "critical"}
          title={missing ? "Transaction not found" : "We couldn't load this transaction"}
          action={
            !missing && (
              <Button variant="secondary" size="sm" onClick={() => refetch()}>
                Try again
              </Button>
            )
          }
        >
          {missing
            ? "It may belong to another institution workspace, or the link is wrong."
            : errorMessage(error)}
        </Callout>
      </>
    );
  }

  const latest = tx.assessments.at(-1);
  const steps =
    tx.next_steps ?? suggestedSteps(tx.risk_level, tx.typology, tx.recommended_action);
  const typology = tx.typology_label ?? (tx.typology ? typologyLabel(tx.typology) : null);

  return (
    <>
      <PageHeader
        back={<BackLink />}
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="font-mono">{formatGhs(tx.amount)}</span>
            <RiskBadge level={tx.risk_level} score={tx.risk_score} className="text-sm" />
          </span>
        }
        description={
          <>
            {humanize(tx.direction)} · {txTypeLabel(tx.transaction_type)} via {channelLabel(tx.channel)}{" "}
            · {formatDateTime(tx.occurred_at)} ·{" "}
            <span className="font-mono">{tx.transaction_ref}</span>
          </>
        }
        actions={
          <>
            {can("cases:manage") && (
              <Button onClick={() => setCaseOpen(true)}>
                <Briefcase className="size-4" aria-hidden /> Open investigation
              </Button>
            )}
            <ButtonLink href={`/accounts/${tx.account.id}`} variant="secondary">
              <UserSearch className="size-4" aria-hidden /> Account profile
            </ButtonLink>
          </>
        }
      />

      {can("cases:manage") && (
        <OpenCaseDialog tx={tx} open={caseOpen} onClose={() => setCaseOpen(false)} />
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
              <KeyValue label="Recommended action">
                <ActionBadge action={tx.recommended_action} />
              </KeyValue>
              <KeyValue label="Confidence">
                <ConfidenceText confidence={latest?.confidence} />
              </KeyValue>
              <KeyValue label="Typology">{typology ?? "None detected"}</KeyValue>
              <KeyValue label="Score">
                <span className="font-mono">{tx.risk_score ?? "—"}</span>
                <span className="text-subtle"> / 100</span>
              </KeyValue>
              <KeyValue label="Status">
                <StatusBadge status={tx.status} />
              </KeyValue>
              <KeyValue label="Institution decision">
                <DecisionBadge decision={tx.institution_decision} />
              </KeyValue>
              <KeyValue label="Outcome">{tx.outcome ? humanize(tx.outcome) : "Not reported"}</KeyValue>
              <KeyValue label="Location">{tx.location_hint ?? "Not provided"}</KeyValue>
            </dl>
            {latest?.degraded && (
              <div className="mt-4">
                <Callout tone="warning" icon={<History className="size-4" />} title="Limited history">
                  This assessment ran with less history than usual (for example a new account,
                  or few past transactions to compare with), so its confidence is lower. Weigh it
                  alongside other evidence.
                </Callout>
              </div>
            )}
            {!latest && (
              <div className="mt-4">
                <Callout tone="neutral">This transaction has not been assessed yet.</Callout>
              </div>
            )}
            <Disclaimer className="mt-4" />
          </Card>

          <Card>
            <CardHeader
              title="Why this score"
              description="Each signal that contributed, strongest first, in plain language."
            />
            <SignalList signals={latest?.signals ?? []} />
          </Card>

          {steps.length > 0 && (
            <Card>
              <CardHeader title="Recommended next steps" />
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-fg">
                {steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            </Card>
          )}

          <Card padded={false}>
            <div className="p-5 pb-0">
              <CardHeader
                title={`Earlier activity on account ${tx.account.ref_hint}`}
                description="The 15 transactions before this one."
                action={
                  <Link
                    href={`/transactions?account=${tx.account.id}`}
                    className="text-sm font-medium whitespace-nowrap text-primary-text hover:underline"
                  >
                    See all
                  </Link>
                }
              />
            </div>
            <MiniTxTable rows={tx.account_history} empty="No earlier transactions on this account." />
          </Card>

          {tx.beneficiary && (
            <Card padded={false}>
              <div className="p-5 pb-0">
                <CardHeader
                  title={`Other payments to ${tx.beneficiary.ref_hint}`}
                  description="Recent transactions from any account to this beneficiary."
                />
              </div>
              <MiniTxTable
                rows={tx.beneficiary_history}
                show="account"
                empty="No other payments to this beneficiary."
              />
            </Card>
          )}

          <Card padded={false}>
            <div className="p-5 pb-0">
              <CardHeader
                title="Assessment versions"
                description="Every time this transaction was scored, with the model, ruleset and policy used."
              />
            </div>
            {tx.assessments.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted">No assessments recorded.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Assessed</Th>
                    <Th>Risk</Th>
                    <Th>Action</Th>
                    <Th>Model</Th>
                    <Th>Ruleset</Th>
                    <Th>Policy</Th>
                    <Th>Source</Th>
                  </tr>
                </thead>
                <tbody>
                  {[...tx.assessments].reverse().map((a) => (
                    <tr key={a.id}>
                      <Td className="whitespace-nowrap">
                        {formatDateTime(a.created_at)}
                        {a.latency_ms !== null && (
                          <span className="block text-xs text-subtle">{a.latency_ms} ms</span>
                        )}
                      </Td>
                      <Td>
                        <div className="flex items-center gap-1.5">
                          <RiskBadge level={a.risk_level} score={a.risk_score} />
                          {a.degraded && <Badge tone="warning">Limited history</Badge>}
                        </div>
                      </Td>
                      <Td>
                        <ActionBadge action={a.recommended_action} />
                      </Td>
                      <Td className="font-mono text-xs whitespace-nowrap">{a.model_version ?? "—"}</Td>
                      <Td className="font-mono text-xs whitespace-nowrap">{a.ruleset_version ?? "—"}</Td>
                      <Td className="font-mono text-xs whitespace-nowrap">
                        {a.policy_version !== null ? `v${a.policy_version}` : "—"}
                      </Td>
                      <Td className="whitespace-nowrap text-muted">{humanize(a.source)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Parties" />
            <dl className="space-y-3">
              <KeyValue label="Account">
                <Link
                  href={`/accounts/${tx.account.id}`}
                  className="font-mono text-primary-text hover:underline"
                >
                  {tx.account.ref_hint}
                </Link>
                <span className="text-muted"> · {humanize(tx.account.type)}</span>
              </KeyValue>
              <KeyValue label="Device">
                {tx.device_seen ? "Device fingerprint received" : "No device data"}
              </KeyValue>
            </dl>
          </Card>

          {tx.beneficiary && (
            <Card>
              <CardHeader title="Beneficiary risk" />
              <BeneficiaryRiskPanel id={tx.beneficiary.id} />
            </Card>
          )}

          <Card>
            <CardHeader title="Account events" description="In the 3 days before this transaction." />
            <EventTimeline
              events={tx.account_events}
              empty="No resets, SIM swaps or device changes in the 3 days before."
            />
          </Card>

          <Card>
            <CardHeader title="Linked alerts" />
            {tx.alerts.length === 0 ? (
              <p className="text-sm text-muted">No alert was raised for this transaction.</p>
            ) : (
              <ul className="space-y-2">
                {tx.alerts.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-2">
                    <Link
                      href={`/alerts/${a.id}`}
                      className="inline-flex items-center gap-1.5 font-mono text-sm text-primary-text hover:underline"
                    >
                      <CircleAlert className="size-3.5" aria-hidden />
                      {a.reference}
                    </Link>
                    <div className="flex gap-1.5">
                      <RiskBadge level={a.risk_level} />
                      <Badge tone={ALERT_STATUS[a.status]?.tone ?? "neutral"}>
                        {ALERT_STATUS[a.status]?.label ?? humanize(a.status)}
                      </Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Audit trail" description="Who viewed or acted on this transaction." />
            {tx.audit.length === 0 ? (
              <p className="text-sm text-muted">Nothing recorded yet.</p>
            ) : (
              <ul className="space-y-2.5">
                {tx.audit.map((r, i) => (
                  <li key={`${r.created_at}-${i}`} className="text-sm">
                    <span className="text-fg">{auditLabel(r.action)}</span>
                    <span className="text-muted"> by {r.actor ?? "System"}</span>
                    <span className="block text-xs text-subtle">{formatDateTime(r.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
