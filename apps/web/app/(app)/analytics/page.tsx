"use client";

import { Clock, Info, Target, ThumbsDown } from "lucide-react";
import {
  CardSkeleton,
  ChannelRateBars,
  DispositionBreakdown,
  LoadError,
  MoneyRow,
  NoAccess,
  PeriodSelector,
  StatGridSkeleton,
  num,
  pct,
  usePerformance,
  useOverview,
  usePeriod,
  type Performance,
  type TypologyPerformance,
} from "@/components/dashboard-ui";
import { useSession } from "@/components/session";
import {
  Callout,
  Card,
  CardHeader,
  EmptyState,
  PageHeader,
  StatCard,
  Table,
  Td,
  Th,
  cn,
} from "@/components/ui";
import { typologyLabel } from "@/lib/labels";

export default function AnalyticsPage() {
  const { can } = useSession();
  const allowed = can("analytics:read");
  const [days, setDays] = usePeriod();
  const overview = useOverview(days, allowed);
  const performance = usePerformance(days, allowed);

  if (!allowed) {
    return (
      <>
        <PageHeader title="Analytics" />
        <NoAccess what="analytics" />
      </>
    );
  }

  const ov = overview.data;
  const perf = performance.data;

  return (
    <>
      <PageHeader
        title="Analytics"
        description="How well detection is working, measured against the outcomes your team has recorded."
        actions={<PeriodSelector value={days} onChange={setDays} />}
      />

      <div className="space-y-6">
        {/* Headline quality figures */}
        {overview.isError ? (
          <LoadError error={overview.error} onRetry={() => overview.refetch()} />
        ) : !ov || !perf ? (
          performance.isError ? null : (
            <StatGridSkeleton count={3} className="sm:grid-cols-3" />
          )
        ) : (
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard
              label="False-positive rate"
              value={pct(ov.false_positive_rate)}
              hint={
                ov.false_positive_rate === null
                  ? "No alerts closed as fraud or false positive yet"
                  : "Of alerts closed as confirmed fraud or false positive"
              }
              icon={<ThumbsDown className="size-4" />}
              tone="warning"
            />
            <StatCard
              label="Median time to close an alert"
              value={perf.alerts_closed === 0 ? "—" : hours(perf.median_hours_to_close)}
              hint={`${num(perf.alerts_closed)} alert${perf.alerts_closed === 1 ? "" : "s"} closed in the last ${days} days`}
              icon={<Clock className="size-4" />}
              tone="info"
            />
            <StatCard
              label="Overall precision"
              value={pct(overallPrecision(perf))}
              hint="Share of flagged, labelled transactions that were fraud"
              icon={<Target className="size-4" />}
              tone="primary"
            />
          </div>
        )}

        {/* Detection performance */}
        {performance.isError ? (
          <LoadError error={performance.error} onRetry={() => performance.refetch()} />
        ) : !perf ? (
          <CardSkeleton className="h-56" />
        ) : (
          <PerformanceCard perf={perf} days={days} />
        )}

        {ov && (
          <>
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader
                  title="How alerts were closed"
                  description={`Dispositions recorded on alerts closed in the last ${days} days.`}
                />
                <DispositionBreakdown dispositions={ov.dispositions} />
              </Card>
              <Card>
                <CardHeader
                  title="Flag rate by channel"
                  description="Share of each channel's transactions with a risk score of 40 or more."
                />
                <ChannelRateBars items={ov.by_channel} />
              </Card>
            </div>
            <MoneyRow data={ov} days={days} />
          </>
        )}
        {!ov && !overview.isError && (
          <div className="grid gap-6 lg:grid-cols-2">
            <CardSkeleton className="h-36" />
            <CardSkeleton className="h-36" />
          </div>
        )}
      </div>
    </>
  );
}

function hours(h: number) {
  if (h < 1) return "Under 1 hour";
  if (h < 48) return `${num(h)} hour${h === 1 ? "" : "s"}`;
  return `${(h / 24).toFixed(1)} days`;
}

function overallPrecision(perf: Performance): number | null {
  const tp = perf.by_typology.reduce((s, r) => s + r.true_positives, 0);
  const fp = perf.by_typology.reduce((s, r) => s + r.false_positives, 0);
  return tp + fp > 0 ? tp / (tp + fp) : null;
}

function rateTone(r: number | null) {
  if (r === null) return "text-subtle";
  if (r >= 0.8) return "text-success-text";
  if (r >= 0.5) return "text-warning-text";
  return "text-critical-text";
}

function RateCell({ value }: { value: number | null }) {
  return (
    <div className="flex items-center justify-end gap-2">
      <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-surface-2 sm:block" aria-hidden>
        {value !== null && (
          <div className="h-full rounded-full bg-current opacity-70" style={{ width: `${value * 100}%` }} />
        )}
      </div>
      <span className={cn("w-14 text-right font-medium tabular-nums", rateTone(value))}>{pct(value)}</span>
    </div>
  );
}

function PerformanceCard({ perf, days }: { perf: Performance; days: number }) {
  const rows = [...perf.by_typology].sort(
    (a, b) => b.true_positives + b.false_positives + b.missed - (a.true_positives + a.false_positives + a.missed),
  );
  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader
          title="Detection performance by typology"
          description={`Transactions from the last ${days} days that have a recorded outcome.`}
        />
        <Callout tone="info" icon={<Info className="size-4" />}>
          {perf.note}
        </Callout>
      </div>
      {rows.length === 0 ? (
        <EmptyState
          icon={<Target className="size-5" />}
          title="No labelled outcomes yet"
          description="Precision and recall appear once your team records outcomes (confirmed fraud or legitimate) on transactions."
        />
      ) : (
        <div className="mt-4">
          <Table>
            <thead>
              <tr>
                <Th>Typology</Th>
                <Th className="text-right">Precision</Th>
                <Th className="text-right">Recall</Th>
                <Th className="text-right">Caught fraud</Th>
                <Th className="text-right">False alarms</Th>
                <Th className="text-right">Missed fraud</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <PerformanceRow key={r.typology} row={r} />
              ))}
            </tbody>
          </Table>
          <dl className="grid gap-x-6 gap-y-1 p-5 text-xs text-subtle sm:grid-cols-2">
            <div>
              <dt className="inline font-medium text-muted">Precision: </dt>
              <dd className="inline">of the transactions flagged, how many were confirmed fraud.</dd>
            </div>
            <div>
              <dt className="inline font-medium text-muted">Recall: </dt>
              <dd className="inline">of the confirmed fraud, how much was flagged.</dd>
            </div>
          </dl>
        </div>
      )}
    </Card>
  );
}

function PerformanceRow({ row }: { row: TypologyPerformance }) {
  return (
    <tr>
      <Td className="min-w-40 font-medium text-fg">
        {row.typology === "none" ? "No typology" : row.label || typologyLabel(row.typology)}
      </Td>
      <Td className="text-right">
        <RateCell value={row.precision} />
      </Td>
      <Td className="text-right">
        <RateCell value={row.recall} />
      </Td>
      <Td className="text-right tabular-nums">{num(row.true_positives)}</Td>
      <Td className="text-right tabular-nums">{num(row.false_positives)}</Td>
      <Td className={cn("text-right tabular-nums", row.missed > 0 && "text-critical-text")}>{num(row.missed)}</Td>
    </tr>
  );
}
