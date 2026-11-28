"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Bell, CircleCheck, FlaskConical, LayoutDashboard, Shuffle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { NoAccess } from "@/components/rules-ui";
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
  Skeleton,
} from "@/components/ui";
import { api, ApiError, errorMessage } from "@/lib/api";

type SandboxStatus = { enabled: boolean; synthetic_transactions: number; scenarios: string[] };
type GenerateResult = { transactions: number; events: number; accounts: number };

const SCENARIOS: Record<string, { label: string; help: string }> = {
  account_takeover: {
    label: "Account takeover",
    help: "Failed sign-ins and a password reset from a new device, then transfers to a newly added recipient.",
  },
  mule_ring: {
    label: "Money mule ring",
    help: "Several accounts pay a days-old wallet, which quickly cashes out through agents.",
  },
  structuring: {
    label: "Structuring",
    help: "Repeated payments just under the large-amount threshold.",
  },
  sim_swap_cashout: {
    label: "SIM swap cash-out",
    help: "A SIM swap and PIN reset shortly before an agent cash-out.",
  },
  new_beneficiary_spike: {
    label: "New recipient spike",
    help: "A large payment to a recipient added minutes earlier.",
  },
};

const scenarioLabel = (s: string) => SCENARIOS[s]?.label ?? s.replaceAll("_", " ");

function GenerateForm({ status }: { status: SandboxStatus }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey();
  const [customers, setCustomers] = useState("40");
  const [days, setDays] = useState("30");
  const [seed, setSeed] = useState("7");
  const [scenarios, setScenarios] = useState<string[]>(status.scenarios);
  const [localError, setLocalError] = useState<string | null>(null);

  const generate = useMutation({
    mutationFn: () =>
      api<GenerateResult>("/sandbox/generate", {
        method: "POST",
        body: { customers: Number(customers), days: Number(days), seed: Number(seed), scenarios },
      }),
    // New transactions, alerts and dashboards everywhere in this workspace.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgKey }),
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    const c = Number(customers);
    const d = Number(days);
    const s = Number(seed);
    if (!Number.isInteger(c) || c < 30 || c > 500) return setLocalError("Customers must be a whole number from 30 to 500.");
    if (!Number.isInteger(d) || d < 7 || d > 120) return setLocalError("Days must be a whole number from 7 to 120.");
    if (!Number.isInteger(s) || s < 0 || s > 1_000_000) return setLocalError("Seed must be a whole number from 0 to 1,000,000.");
    generate.mutate();
  }

  const disabled = !status.enabled || generate.isPending;
  const details = generate.error instanceof ApiError ? generate.error.details : undefined;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Generate synthetic activity"
          description="Creates customers with normal day-to-day behaviour, then injects the fraud scenarios you choose. Everything is scored by your live rules and policy."
        />
        <form onSubmit={onSubmit} noValidate className="space-y-5">
          {localError && <Callout tone="critical">{localError}</Callout>}
          {generate.isError && (
            <Callout tone="critical" title={errorMessage(generate.error)}>
              {details && details.length > 0 && (
                <ul className="list-inside list-disc">
                  {details.map((d, i) => (
                    <li key={i}>{d.message}</li>
                  ))}
                </ul>
              )}
            </Callout>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Customers" htmlFor="sb-customers" hint="30 to 500. Scenarios use the first 30.">
              <Input id="sb-customers" type="number" min={30} max={500} value={customers} onChange={(e) => setCustomers(e.target.value)} disabled={disabled} />
            </Field>
            <Field label="Days of history" htmlFor="sb-days" hint="7 to 120, ending now.">
              <Input id="sb-days" type="number" min={7} max={120} value={days} onChange={(e) => setDays(e.target.value)} disabled={disabled} />
            </Field>
            <Field label="Seed" htmlFor="sb-seed" hint="The same seed gives the same data.">
              <div className="flex gap-2">
                <Input id="sb-seed" type="number" min={0} max={1000000} value={seed} onChange={(e) => setSeed(e.target.value)} disabled={disabled} />
                <Button
                  variant="secondary"
                  onClick={() => setSeed(String(Math.floor(Math.random() * 1_000_000)))}
                  disabled={disabled}
                  aria-label="Random seed"
                  title="Random seed"
                  className="px-3"
                >
                  <Shuffle className="size-4" aria-hidden />
                </Button>
              </div>
            </Field>
          </div>
          <fieldset>
            <div className="mb-2 flex items-center justify-between gap-2">
              <legend className="text-sm font-medium text-fg">Fraud scenarios</legend>
              <button
                type="button"
                className="text-[13px] text-primary-text hover:underline disabled:opacity-50"
                disabled={disabled}
                onClick={() => setScenarios(scenarios.length === status.scenarios.length ? [] : status.scenarios)}
              >
                {scenarios.length === status.scenarios.length ? "Clear all" : "Select all"}
              </button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {status.scenarios.map((s) => (
                <label
                  key={s}
                  className="flex items-start gap-3 rounded-[var(--radius-control)] border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary-soft/40"
                >
                  <input
                    type="checkbox"
                    checked={scenarios.includes(s)}
                    disabled={disabled}
                    onChange={(e) => setScenarios((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))}
                    className="mt-0.5 size-4 accent-[var(--primary)]"
                  />
                  <span>
                    <span className="block text-sm font-medium text-fg">{scenarioLabel(s)}</span>
                    {SCENARIOS[s] && <span className="block text-[13px] text-muted">{SCENARIOS[s].help}</span>}
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-subtle">
              With no scenarios selected you get normal activity only, which is useful for checking false-positive rates.
            </p>
          </fieldset>
          <div className="flex flex-wrap items-center justify-end gap-3">
            {generate.isPending && <p className="text-[13px] text-muted">Generating and scoring. This can take a minute…</p>}
            <Button type="submit" loading={generate.isPending} disabled={!status.enabled}>
              <FlaskConical className="size-4" aria-hidden /> Generate data
            </Button>
          </div>
        </form>
      </Card>

      {generate.data && (
        <Card className="space-y-4">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-text">
              <CircleCheck className="size-5" />
            </span>
            <div>
              <p className="font-medium text-fg">Synthetic data created</p>
              <p className="text-sm text-muted">
                Every record uses a <code className="font-mono">SYN-</code> reference so it can&apos;t be mistaken for a
                real customer.
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-3">
            {(
              [
                ["Accounts", generate.data.accounts],
                ["Transactions", generate.data.transactions],
                ["Account events", generate.data.events],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-[var(--radius-control)] border border-border p-3">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="mt-1 font-heading text-xl font-semibold text-fg tabular-nums">
                  {(value ?? 0).toLocaleString("en-GB")}
                </dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            <ButtonLink href="/alerts">
              <Bell className="size-4" aria-hidden /> Review alerts
            </ButtonLink>
            <ButtonLink href="/dashboard" variant="secondary">
              <LayoutDashboard className="size-4" aria-hidden /> Open dashboard
            </ButtonLink>
          </div>
        </Card>
      )}
    </div>
  );
}

export default function SandboxPage() {
  const { can } = useSession();
  const allowed = can("sandbox:manage");
  const status = useQuery({
    queryKey: useOrgKey("sandbox"),
    queryFn: () => api<SandboxStatus>("/sandbox"),
    enabled: allowed,
  });

  if (!allowed) return <NoAccess what="the pilot sandbox" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pilot sandbox"
        description="Fill this workspace with realistic synthetic transactions to rehearse alert handling, tune rules and demo the platform before connecting live systems."
        actions={
          status.data && (
            <Badge tone={status.data.synthetic_transactions ? "info" : "neutral"}>
              {status.data.synthetic_transactions.toLocaleString("en-GB")} synthetic transactions
            </Badge>
          )
        }
      />

      <Callout tone="info" icon={<FlaskConical className="size-4" />} title="Synthetic data only">
        Generated accounts, devices and transactions all use <code className="font-mono">SYN-</code> references (for
        example SYN-ACC-0001) so they are easy to spot and filter. Synthetic data is turned off in production
        environments.
      </Callout>

      {status.isPending ? (
        <Skeleton className="h-96" />
      ) : status.isError ? (
        <Callout
          tone="critical"
          title="We couldn't load the sandbox."
          action={
            <Button size="sm" variant="secondary" onClick={() => status.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(status.error)}
        </Callout>
      ) : (
        <>
          {!status.data.enabled && (
            <Callout tone="warning" icon={<Ban className="size-4" />} title="Synthetic data is turned off in this environment">
              This is a production environment, so the generator is disabled to keep real and test data apart. Use a
              staging or pilot workspace to rehearse with synthetic data.
            </Callout>
          )}
          <GenerateForm status={status.data} />
        </>
      )}
    </div>
  );
}
