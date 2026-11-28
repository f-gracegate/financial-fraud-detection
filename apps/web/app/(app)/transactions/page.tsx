"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Activity, X } from "lucide-react";
import Link from "next/link";
import {
  ActionBadge,
  DebouncedInput,
  DecisionBadge,
  Disclaimer,
  RiskBadge,
  RiskLevelOptions,
  StatusBadge,
  channelLabel,
  formatGhs,
  txTypeLabel,
  type PageOf,
  type TxRow,
} from "@/components/activity-ui";
import { Pager } from "@/components/pager";
import { useOrgKey, useSession } from "@/components/session";
import {
  Button,
  Callout,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Td,
  Th,
  cn,
} from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { CHANNELS, TRANSACTION_TYPES } from "@/lib/labels";
import { useUrlState } from "@/lib/use-url-state";

const PAGE_SIZE = 50;
const FILTER_KEYS = ["q", "level", "channel", "type", "min", "max", "from", "to", "account", "flagged"];

export default function TransactionsPage() {
  const { can } = useSession();
  const url = useUrlState();
  const f = {
    q: url.get("q"),
    level: url.get("level"),
    channel: url.get("channel"),
    type: url.get("type"),
    min: url.get("min"),
    max: url.get("max"),
    from: url.get("from"),
    to: url.get("to"),
    account: url.get("account"),
    flagged: url.get("flagged") === "1",
  };
  const page = url.page;
  const key = useOrgKey("transactions", { ...f, page });
  const { data, isPending, error, refetch, isFetching } = useQuery({
    queryKey: key,
    queryFn: () =>
      api<PageOf<TxRow>>("/transactions", {
        query: {
          q: f.q,
          level: f.level,
          channel: f.channel,
          transaction_type: f.type,
          min_amount: f.min,
          max_amount: f.max,
          since: f.from ? `${f.from}T00:00:00` : undefined,
          until: f.to ? `${f.to}T23:59:59` : undefined,
          account_id: f.account,
          flagged: f.flagged || undefined,
          page,
          page_size: PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
    enabled: can("activity:read"),
  });
  const filtered = FILTER_KEYS.some((k) => url.get(k));

  if (!can("activity:read")) {
    return (
      <>
        <PageHeader title="Transactions" />
        <Card>
          <EmptyState
            icon={<Activity className="size-5" />}
            title="You don't have access to transactions"
            description="Ask an administrator for a role that includes transaction monitoring."
          />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Transactions"
        description="Every transaction your systems sent for assessment, newest first, with our risk recommendation."
        actions={<Disclaimer />}
      />

      <Card padded={false}>
        <div className="space-y-3 border-b border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <DebouncedInput
              value={f.q}
              onCommit={(v) => url.set({ q: v || null })}
              placeholder="Transaction reference"
              aria-label="Search by transaction reference"
              className="w-full sm:w-56"
            />
            <Select
              value={f.level}
              onChange={(e) => url.set({ level: e.target.value || null })}
              aria-label="Risk level"
              className="w-auto"
            >
              <option value="">Any risk level</option>
              <RiskLevelOptions />
            </Select>
            <Select
              value={f.channel}
              onChange={(e) => url.set({ channel: e.target.value || null })}
              aria-label="Channel"
              className="w-auto"
            >
              <option value="">All channels</option>
              {Object.entries(CHANNELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
            <Select
              value={f.type}
              onChange={(e) => url.set({ type: e.target.value || null })}
              aria-label="Transaction type"
              className="w-auto"
            >
              <option value="">All types</option>
              {Object.entries(TRANSACTION_TYPES).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
            <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-sm text-fg">
              <input
                type="checkbox"
                className="size-4 accent-[var(--primary)]"
                checked={f.flagged}
                onChange={(e) => url.set({ flagged: e.target.checked ? "1" : null })}
              />
              Flagged only
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted">GH₵</span>
              <DebouncedInput
                value={f.min}
                onCommit={(v) => url.set({ min: v || null })}
                placeholder="Min"
                inputMode="decimal"
                aria-label="Minimum amount in cedis"
                className="w-24"
              />
              <span className="text-xs text-subtle">to</span>
              <DebouncedInput
                value={f.max}
                onCommit={(v) => url.set({ max: v || null })}
                placeholder="Max"
                inputMode="decimal"
                aria-label="Maximum amount in cedis"
                className="w-24"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Input
                type="date"
                value={f.from}
                onChange={(e) => url.set({ from: e.target.value || null })}
                aria-label="From date"
                className="w-auto"
              />
              <span className="text-xs text-subtle">to</span>
              <Input
                type="date"
                value={f.to}
                onChange={(e) => url.set({ to: e.target.value || null })}
                aria-label="To date"
                className="w-auto"
              />
            </div>
            {f.account && (
              <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary-soft px-3 text-xs font-medium text-primary-text">
                One account only
                <button
                  type="button"
                  onClick={() => url.set({ account: null })}
                  aria-label="Show all accounts"
                  className="rounded-full hover:opacity-70"
                >
                  <X className="size-3.5" />
                </button>
              </span>
            )}
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => url.set(Object.fromEntries(FILTER_KEYS.map((k) => [k, null])))}
              >
                Clear filters
              </Button>
            )}
          </div>
        </div>

        {error ? (
          <div className="p-4">
            <Callout
              tone="critical"
              title="We couldn't load transactions"
              action={
                <Button variant="secondary" size="sm" onClick={() => refetch()}>
                  Try again
                </Button>
              }
            >
              {errorMessage(error)}
            </Callout>
          </div>
        ) : isPending ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-10" />
            ))}
          </div>
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={<Activity className="size-5" />}
            title={filtered ? "No transactions match these filters" : "No transactions yet"}
            description={
              filtered
                ? "Try a wider date range or fewer filters."
                : "Transactions appear here once your systems start sending them through the integration API."
            }
          />
        ) : (
          <div className={cn("transition-opacity", isFetching && "opacity-70")}>
            <Table>
              <thead>
                <tr>
                  <Th>Time</Th>
                  <Th>Account</Th>
                  <Th>Beneficiary</Th>
                  <Th className="text-right">Amount</Th>
                  <Th>Channel</Th>
                  <Th>Type</Th>
                  <Th>Risk</Th>
                  <Th>Recommended</Th>
                  <Th>Status</Th>
                  <Th>Institution decision</Th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((t) => (
                  <tr key={t.id} className="relative text-[13px] hover:bg-surface-2/50">
                    <Td className="py-2 whitespace-nowrap">
                      <Link
                        href={`/transactions/${t.id}`}
                        className="font-medium text-fg after:absolute after:inset-0 hover:text-primary-text"
                      >
                        {formatDateTime(t.occurred_at)}
                      </Link>
                      <span className="block font-mono text-[11px] text-subtle">{t.transaction_ref}</span>
                    </Td>
                    <Td className="py-2 font-mono whitespace-nowrap">{t.account.ref_hint}</Td>
                    <Td className="py-2 font-mono whitespace-nowrap text-muted">
                      {t.beneficiary?.ref_hint ?? "—"}
                    </Td>
                    <Td className="py-2 text-right font-mono font-medium whitespace-nowrap">
                      {formatGhs(t.amount)}
                    </Td>
                    <Td className="py-2 whitespace-nowrap text-muted">{channelLabel(t.channel)}</Td>
                    <Td className="py-2 whitespace-nowrap text-muted">
                      {txTypeLabel(t.transaction_type)}
                    </Td>
                    <Td className="py-2">
                      <RiskBadge level={t.risk_level} score={t.risk_score} />
                    </Td>
                    <Td className="py-2">
                      <ActionBadge action={t.recommended_action} />
                    </Td>
                    <Td className="py-2">
                      <StatusBadge status={t.status} />
                    </Td>
                    <Td className="py-2">
                      <DecisionBadge decision={t.institution_decision} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pager
              page={page}
              total={data.total}
              pageSize={PAGE_SIZE}
              noun={["transaction", "transactions"]}
              onPage={(p) => url.set({ page: String(p) })}
            />
          </div>
        )}
      </Card>
    </>
  );
}
