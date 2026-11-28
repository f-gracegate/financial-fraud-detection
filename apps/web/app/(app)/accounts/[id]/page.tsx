"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Briefcase, CircleAlert, Eye, EyeOff, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { use, useState } from "react";
import {
  BeneficiaryRiskPanel,
  EventTimeline,
  KeyValue,
  MiniTxTable,
  NetworkGraph,
  RiskBadge,
  ageFrom,
  channelLabel,
  formatGhs,
  humanize,
  type AccountProfile,
  type Graph,
  type PageOf,
  type TxRow,
} from "@/components/activity-ui";
import { Dialog } from "@/components/dialog";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  PageHeader,
  Select,
  Skeleton,
  cn,
} from "@/components/ui";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatDate, formatDateTime, timeAgo } from "@/lib/format";
import { ALERT_STATUS, CASE_STATUS } from "@/lib/labels";
import { useUrlState } from "@/lib/use-url-state";

function BackLink() {
  return (
    <Link href="/accounts" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
      <ArrowLeft className="size-4" aria-hidden /> Accounts
    </Link>
  );
}

function WatchToggle({ id, watch }: { id: string; watch: boolean }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey();
  const toast = useToast();
  const set = useMutation({
    mutationFn: (next: boolean) =>
      api<{ watch: boolean }>(`/accounts/${id}/watch`, { method: "POST", body: { watch: next } }),
    onSuccess: (res) => {
      toast("success", res.watch ? "Account added to your watch list." : "Account no longer watched.");
      queryClient.invalidateQueries({ queryKey: [...orgKey, "account-profile", id] });
      queryClient.invalidateQueries({ queryKey: [...orgKey, "accounts"] });
    },
    onError: (err) => toast("error", errorMessage(err)),
  });
  return (
    <Button
      variant={watch ? "secondary" : "primary"}
      loading={set.isPending}
      onClick={() => set.mutate(!watch)}
      aria-pressed={watch}
    >
      {watch ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      {watch ? "Stop watching" : "Watch account"}
    </Button>
  );
}

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-2" role="presentation" title={label}>
      <div className="h-full rounded-full bg-primary" style={{ width: `${max ? (value / max) * 100 : 0}%` }} />
    </div>
  );
}

function Overview({ id, profile }: { id: string; profile: AccountProfile }) {
  const b = profile.behaviour;
  const [benId, setBenId] = useState<string | null>(null);
  const recentKey = useOrgKey("transactions", { account: id, page: 1, size: 10 });
  const recent = useQuery({
    queryKey: recentKey,
    queryFn: () =>
      api<PageOf<TxRow>>("/transactions", { query: { account_id: id, page: 1, page_size: 10 } }),
  });
  const maxChannel = Math.max(1, ...b.channels.map((c) => c.count));
  const hours = Array.from({ length: 24 }, (_, h) => b.hours.find((x) => x.hour === h)?.count ?? 0);
  const maxHour = Math.max(1, ...hours);
  const peak = hours.indexOf(maxHour);

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card>
          <CardHeader title="Typical behaviour" description="Outgoing payments over the last 90 days." />
          {b.outgoing_90d === 0 ? (
            <p className="text-sm text-muted">No outgoing payments in the last 90 days.</p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <KeyValue label="Typical amount (median)">
                  <span className="font-mono">{formatGhs(b.median_amount)}</span>
                </KeyValue>
                <KeyValue label="Average amount">
                  <span className="font-mono">{formatGhs(b.average_amount)}</span>
                </KeyValue>
                <KeyValue label="Largest amount">
                  <span className="font-mono">{formatGhs(b.largest_amount)}</span>
                </KeyValue>
                <KeyValue label="Payments">
                  <span className="font-mono">{b.outgoing_90d}</span>
                </KeyValue>
                <KeyValue label="Per active day">
                  <span className="font-mono">{b.per_active_day}</span>
                </KeyValue>
                <KeyValue label="Devices used">
                  <span className="font-mono">{b.devices_used}</span>
                </KeyValue>
              </dl>
              <div className="mt-6 grid gap-6 sm:grid-cols-2">
                <div>
                  <p className="mb-2 text-xs font-medium text-muted">Channels</p>
                  <ul className="space-y-2">
                    {b.channels.map((c) => (
                      <li key={c.channel} className="text-sm">
                        <div className="mb-1 flex justify-between gap-2">
                          <span className="text-fg">{channelLabel(c.channel)}</span>
                          <span className="font-mono text-muted">{c.count}</span>
                        </div>
                        <Bar value={c.count} max={maxChannel} label={`${c.count} payments`} />
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="mb-2 text-xs font-medium text-muted">
                    Time of day <span className="font-normal text-subtle">(busiest around {String(peak).padStart(2, "0")}:00)</span>
                  </p>
                  <div
                    className="flex h-20 items-end gap-px"
                    role="img"
                    aria-label={`Payments by hour of day. Busiest around ${peak}:00.`}
                  >
                    {hours.map((n, h) => (
                      <div
                        key={h}
                        className={cn("flex-1 rounded-t-sm", n ? "bg-primary" : "bg-surface-2")}
                        style={{ height: `${Math.max(4, (n / maxHour) * 100)}%` }}
                        title={`${String(h).padStart(2, "0")}:00 · ${n}`}
                      />
                    ))}
                  </div>
                  <div className="mt-1 flex justify-between text-[10px] text-subtle">
                    <span>00</span>
                    <span>06</span>
                    <span>12</span>
                    <span>18</span>
                    <span>23</span>
                  </div>
                </div>
              </div>
            </>
          )}
        </Card>

        <Card padded={false}>
          <div className="p-5 pb-0">
            <CardHeader
              title="Recent activity"
              action={
                <Link
                  href={`/transactions?account=${id}`}
                  className="text-sm font-medium whitespace-nowrap text-primary-text hover:underline"
                >
                  See all
                </Link>
              }
            />
          </div>
          {recent.isPending ? (
            <div className="px-5 pb-5">
              <Skeleton className="h-32" />
            </div>
          ) : recent.error ? (
            <div className="px-5 pb-5">
              <Callout tone="critical">{errorMessage(recent.error)}</Callout>
            </div>
          ) : (
            <MiniTxTable rows={recent.data.items} empty="No transactions yet." />
          )}
        </Card>

        <Card padded={false}>
          <div className="p-5 pb-0">
            <CardHeader title="Common beneficiaries" description="Who this account pays most, last 90 days." />
          </div>
          {b.common_beneficiaries.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-muted">No regular beneficiaries.</p>
          ) : (
            <ul className="divide-y divide-border border-t border-border">
              {b.common_beneficiaries.map((ben, i) => (
                <li key={ben.id ?? i} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                  <div>
                    <span className="font-mono text-fg">{ben.ref_hint ?? "—"}</span>
                    <span className="text-muted"> · {humanize(ben.kind)}</span>
                    <span className="block text-xs text-subtle">
                      {ben.count} payment{ben.count === 1 ? "" : "s"}, {formatGhs(ben.total)}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    {ben.account_id && (
                      <Link
                        href={`/accounts/${ben.account_id}`}
                        className="text-sm font-medium text-primary-text hover:underline"
                      >
                        Profile
                      </Link>
                    )}
                    {ben.id && (
                      <Button variant="ghost" size="sm" onClick={() => setBenId(ben.id!)}>
                        Beneficiary risk
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="space-y-6">
        <Card>
          <CardHeader title="Account events" description="Resets, SIM swaps, device changes and more." />
          <EventTimeline events={profile.events} />
        </Card>

        <Card>
          <CardHeader title="Alerts" />
          {profile.alerts.length === 0 ? (
            <p className="text-sm text-muted">No alerts for this account.</p>
          ) : (
            <ul className="space-y-3">
              {profile.alerts.map((a) => (
                <li key={a.id} className="text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Link
                      href={`/alerts/${a.id}`}
                      className="inline-flex items-center gap-1.5 font-mono text-primary-text hover:underline"
                    >
                      <CircleAlert className="size-3.5" aria-hidden />
                      {a.reference}
                    </Link>
                    <Badge tone={ALERT_STATUS[a.status]?.tone ?? "neutral"}>
                      {ALERT_STATUS[a.status]?.label ?? humanize(a.status)}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-muted">{a.title}</p>
                  <p className="text-xs text-subtle">
                    <RiskBadge level={a.risk_level} className="mr-1.5 align-middle" />
                    {formatDateTime(a.created_at)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {profile.cases.length > 0 && (
          <Card>
            <CardHeader title="Investigations" />
            <ul className="space-y-2">
              {profile.cases.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                  <Link
                    href={`/investigations/${c.id}`}
                    className="inline-flex items-center gap-1.5 font-mono text-primary-text hover:underline"
                  >
                    <Briefcase className="size-3.5" aria-hidden />
                    {c.case_number}
                  </Link>
                  <Badge tone={CASE_STATUS[c.status]?.tone ?? "neutral"}>
                    {CASE_STATUS[c.status]?.label ?? humanize(c.status)}
                  </Badge>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      <Dialog open={!!benId} onClose={() => setBenId(null)} title="Beneficiary risk">
        {benId && <BeneficiaryRiskPanel id={benId} />}
      </Dialog>
    </div>
  );
}

function Relationships({ id }: { id: string }) {
  const url = useUrlState();
  const days = url.get("days") || "30";
  const depth = url.get("depth") || "2";
  const key = useOrgKey("account-relationships", id, { days, depth });
  const { data, isPending, error, refetch } = useQuery({
    queryKey: key,
    queryFn: () => api<Graph>(`/accounts/${id}/relationships`, { query: { days, depth } }),
  });
  return (
    <Card>
      <CardHeader
        title="Relationships"
        description="Who this account paid, who paid it, and accounts that share a device or beneficiary with it."
        action={
          <div className="flex gap-2">
            <Select
              value={days}
              onChange={(e) => url.set({ days: e.target.value }, true)}
              aria-label="Period"
              className="h-8 w-auto text-[13px]"
            >
              <option value="7">7 days</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="180">180 days</option>
            </Select>
            <Select
              value={depth}
              onChange={(e) => url.set({ depth: e.target.value }, true)}
              aria-label="Hops"
              className="h-8 w-auto text-[13px]"
            >
              <option value="1">1 hop</option>
              <option value="2">2 hops</option>
              <option value="3">3 hops</option>
            </Select>
          </div>
        }
      />
      {isPending ? (
        <Skeleton className="h-96" />
      ) : error ? (
        <Callout
          tone="critical"
          title="We couldn't load the relationship graph"
          action={
            <Button variant="secondary" size="sm" onClick={() => refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(error)}
        </Callout>
      ) : (
        <NetworkGraph graph={data} focusId={id} />
      )}
    </Card>
  );
}

export default function AccountPage({ params }: PageProps<"/accounts/[id]">) {
  const { id } = use(params);
  const { can } = useSession();
  const url = useUrlState();
  const tab = url.get("tab") === "network" ? "network" : "overview";
  const key = useOrgKey("account-profile", id);
  const { data, isPending, error, refetch } = useQuery({
    queryKey: key,
    queryFn: () => api<AccountProfile>(`/accounts/${id}/profile`),
    retry: (n, err) => !(err instanceof ApiError && [403, 404, 422].includes(err.status)) && n < 2,
  });

  if (isPending) {
    return (
      <>
        <BackLink />
        <Skeleton className="mb-6 h-24" />
        <Skeleton className="h-80" />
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
          title={missing ? "Account not found" : "We couldn't load this account"}
          action={
            !missing && (
              <Button variant="secondary" size="sm" onClick={() => refetch()}>
                Try again
              </Button>
            )
          }
        >
          {missing ? "It may belong to another institution workspace, or the link is wrong." : errorMessage(error)}
        </Callout>
      </>
    );
  }

  const a = data.account;
  const opened = a.opened_at ?? a.first_seen_at;
  const tabs = [
    { value: "overview", label: "Risk profile" },
    { value: "network", label: "Relationships" },
  ] as const;

  return (
    <>
      <PageHeader
        back={<BackLink />}
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span>
              Account <span className="font-mono">{a.ref_hint}</span>
            </span>
            <RiskBadge level={a.risk_level} className="text-sm" />
            {a.watch && (
              <Badge tone="primary">
                <Eye className="size-3" aria-hidden /> Watched
              </Badge>
            )}
          </span>
        }
        description={
          <>
            {humanize(a.account_type)} · {a.opened_at ? "opened" : "first seen"} {formatDate(opened)} (
            {ageFrom(opened)}) · last activity {timeAgo(a.last_activity_at)}
          </>
        }
        actions={can("watchlist:manage") && <WatchToggle id={a.id} watch={a.watch} />}
      />

      {a.confirmed_fraud_link && (
        <div className="mb-6">
          <Callout tone="critical" icon={<ShieldAlert className="size-4" />} title="On your fraud watchlist">
            This account is linked to a confirmed fraud case. Transactions involving it score higher.
          </Callout>
        </div>
      )}

      <div role="tablist" aria-label="Account views" className="mb-6 flex gap-1 border-b border-border">
        {tabs.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={tab === t.value}
            onClick={() => url.set({ tab: t.value === "overview" ? null : t.value }, true)}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              tab === t.value
                ? "border-primary text-fg"
                : "border-transparent text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel">
        {tab === "overview" ? <Overview id={id} profile={data} /> : <Relationships id={id} />}
      </div>
    </>
  );
}
