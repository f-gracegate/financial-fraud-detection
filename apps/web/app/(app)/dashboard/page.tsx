"use client";

import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BellRing,
  FolderSearch,
  Gauge,
  KeyRound,
  Plug,
  ShieldAlert,
} from "lucide-react";
import Link from "next/link";
import {
  CardSkeleton,
  ChannelVolumeBars,
  LoadError,
  MiniStat,
  MoneyRow,
  NoAccess,
  PeriodSelector,
  RiskBadge,
  StatGridSkeleton,
  TrendChart,
  TypologyBars,
  cedis,
  num,
  pct,
  ratio,
  useNewAlerts,
  useOverview,
  usePeriod,
  type Overview,
} from "@/components/dashboard-ui";
import { useSession } from "@/components/session";
import {
  ButtonLink,
  Callout,
  Card,
  CardHeader,
  EmptyState,
  PageHeader,
  Skeleton,
  StatCard,
} from "@/components/ui";
import { timeAgo } from "@/lib/format";
import { typologyLabel } from "@/lib/labels";

export default function DashboardPage() {
  const { can } = useSession();
  const allowed = can("analytics:read");
  const [days, setDays] = usePeriod();
  const overview = useOverview(days, allowed);

  if (!allowed) {
    return (
      <>
        <PageHeader title="Dashboard" />
        <NoAccess what="analytics" />
      </>
    );
  }

  const data = overview.data;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Fraud risk across your transactions. Scores and alerts are recommendations for your team to review, not final decisions."
        actions={<PeriodSelector value={days} onChange={setDays} />}
      />

      {overview.isError ? (
        <LoadError error={overview.error} onRetry={() => overview.refetch()} />
      ) : !data ? (
        <DashboardSkeleton />
      ) : (
        <div className="space-y-6">
          {data.integration.active_keys === 0 && (
            <Callout
              tone="info"
              icon={<Plug className="size-4" />}
              title="No transactions are being sent yet"
            >
              Create an integration key and send transactions from your core banking or mobile money
              system on the{" "}
              <Link href="/integrations" className="font-medium underline underline-offset-2">
                Integrations
              </Link>{" "}
              page. To explore first, generate synthetic data in the{" "}
              <Link href="/sandbox" className="font-medium underline underline-offset-2">
                Sandbox
              </Link>
              .
            </Callout>
          )}

          <KpiRow data={data} days={days} />
          <MoneyRow data={data} days={days} />

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader
                title="Daily activity"
                description={`Transactions assessed, flagged and scored high or critical over the last ${days} days.`}
              />
              <TrendChart points={data.trend} days={days} />
            </Card>
            <NeedsAttention />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader
                title="Flagged by typology"
                description="The main fraud pattern behind each flagged transaction."
              />
              <TypologyBars items={data.by_typology} />
            </Card>
            <Card>
              <CardHeader
                title="By channel"
                description="Transactions assessed per channel, with how many were flagged."
                action={
                  <Link href={`/analytics${days === 30 ? "" : `?days=${days}`}`} className="text-[13px] font-medium whitespace-nowrap text-primary hover:underline">
                    Flag rates
                  </Link>
                }
              />
              <ChannelVolumeBars items={data.by_channel} />
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <IntegrationHealth data={data} />
            <Card>
              <CardHeader
                title="Scoring speed"
                description="Time to score a real-time transaction."
                action={<Gauge className="size-4 text-subtle" aria-hidden />}
              />
              <div className="grid grid-cols-2 gap-4">
                <MiniStat label="Typical (p50)" value={latency(data.latency_p50_ms, data)} />
                <MiniStat label="Slowest 5% (p95)" value={latency(data.latency_p95_ms, data)} />
              </div>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

function latency(ms: number, data: Overview) {
  // The backend returns 0 when there were no real-time assessments in the window.
  if (data.assessed === 0 || (data.latency_p50_ms === 0 && data.latency_p95_ms === 0)) return "—";
  return `${num(ms)} ms`;
}

function KpiRow({ data, days }: { data: Overview; days: number }) {
  const flaggedRate = ratio(data.flagged, data.assessed);
  return (
    <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
      <StatCard
        label="Transactions assessed"
        value={num(data.assessed)}
        hint={`Last ${days} days`}
        icon={<Activity className="size-4" />}
        tone="primary"
      />
      <StatCard
        label="Flagged"
        value={num(data.flagged)}
        hint={flaggedRate === null ? "Risk score 40 or more" : `${pct(flaggedRate)} of assessed`}
        icon={<AlertTriangle className="size-4" />}
        tone="warning"
      />
      <StatCard
        label="High or critical risk"
        value={num(data.high_risk)}
        hint={`Last ${days} days`}
        icon={<ShieldAlert className="size-4" />}
        tone="critical"
      />
      <Link href="/alerts" className="block rounded-[var(--radius-card)] focus-visible:ring-4 focus-visible:ring-[var(--ring)] focus-visible:outline-none">
        <StatCard
          label="Open alerts"
          value={num(data.open_alerts)}
          hint="All time, not yet closed"
          icon={<BellRing className="size-4" />}
          tone="high"
        />
      </Link>
      <Link href="/investigations" className="block rounded-[var(--radius-card)] focus-visible:ring-4 focus-visible:ring-[var(--ring)] focus-visible:outline-none">
        <StatCard
          label="Open investigations"
          value={num(data.open_investigations)}
          hint="All time, not yet closed"
          icon={<FolderSearch className="size-4" />}
          tone="info"
        />
      </Link>
    </div>
  );
}

function NeedsAttention() {
  const { can } = useSession();
  const allowed = can("alerts:read");
  const alerts = useNewAlerts(allowed);

  return (
    <Card padded={false} className="flex flex-col">
      <div className="p-5 pb-0">
        <CardHeader
          title="Needs attention"
          description="New alerts nobody has picked up, highest risk first."
          action={
            allowed && (
              <Link href="/alerts" className="text-[13px] font-medium whitespace-nowrap text-primary hover:underline">
                All alerts
              </Link>
            )
          }
        />
      </div>
      {!allowed ? (
        <p className="px-5 pb-5 text-sm text-muted">Your role doesn&apos;t include viewing alerts.</p>
      ) : alerts.isError ? (
        <div className="px-5 pb-5">
          <Callout tone="critical" title="We couldn't load alerts">
            <button className="underline underline-offset-2" onClick={() => alerts.refetch()}>
              Try again
            </button>
          </Callout>
        </div>
      ) : !alerts.data ? (
        <ul className="space-y-3 px-5 pb-5">
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i} className="space-y-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </li>
          ))}
        </ul>
      ) : alerts.data.items.length === 0 ? (
        <EmptyState
          icon={<BellRing className="size-5" />}
          title="No new alerts"
          description="Every alert has been picked up. New ones will appear here."
        />
      ) : (
        <>
          <ul className="divide-y divide-border border-t border-border">
            {alerts.data.items.map((a) => (
              <li key={a.id}>
                <Link
                  href={`/alerts/${a.id}`}
                  className="flex items-start gap-3 px-5 py-3 transition-colors hover:bg-surface-2/60"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">
                      {a.title || a.typology_label || typologyLabel(a.typology)}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-subtle">
                      <span className="font-mono">{a.reference}</span>
                      {a.amount_at_risk > 0 && <> · {cedis(a.amount_at_risk)} at risk</>}
                      {" · "}
                      {timeAgo(a.created_at)}
                    </p>
                  </div>
                  <RiskBadge level={a.risk_level} score={a.risk_score} />
                </Link>
              </li>
            ))}
          </ul>
          {alerts.data.total > alerts.data.items.length && (
            <Link
              href="/alerts?status=new"
              className="mt-auto flex items-center justify-center gap-1.5 border-t border-border px-5 py-3 text-[13px] font-medium text-primary hover:bg-surface-2/60"
            >
              View all {num(alerts.data.total)} new alerts
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          )}
        </>
      )}
    </Card>
  );
}

function IntegrationHealth({ data }: { data: Overview }) {
  const { active_keys, last_event_at, errors_24h } = data.integration;
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="Integration health"
        description="Whether transactions are reaching the scoring engine."
        action={
          <ButtonLink href="/integrations" variant="secondary" size="sm">
            <KeyRound className="size-3.5" aria-hidden />
            Integrations
          </ButtonLink>
        }
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <MiniStat
          label="Active keys"
          value={num(active_keys)}
          tone={active_keys === 0 ? "warning" : undefined}
          hint={active_keys === 0 ? "No key yet" : undefined}
        />
        <MiniStat
          label="Last event received"
          value={last_event_at ? timeAgo(last_event_at) : "—"}
          hint={last_event_at ? undefined : "Nothing received yet"}
        />
        <MiniStat
          label="Errors, last 24 hours"
          value={num(errors_24h)}
          tone={errors_24h > 0 ? "critical" : "success"}
          hint={errors_24h > 0 ? "Check the Integrations page" : "No rejected events"}
        />
      </div>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading dashboard">
      <StatGridSkeleton count={5} className="grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5" />
      <StatGridSkeleton count={4} className="sm:grid-cols-2 xl:grid-cols-4" />
      <div className="grid gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <CardSkeleton className="h-60" />
        </div>
        <CardSkeleton />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <CardSkeleton className="h-36" />
        <CardSkeleton className="h-36" />
      </div>
    </div>
  );
}
