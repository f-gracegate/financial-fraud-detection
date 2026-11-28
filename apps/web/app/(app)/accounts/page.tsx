"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Eye, UserSearch } from "lucide-react";
import Link from "next/link";
import {
  DebouncedInput,
  RiskBadge,
  RiskLevelOptions,
  humanize,
  type AccountRow,
  type PageOf,
} from "@/components/activity-ui";
import { Pager } from "@/components/pager";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Td,
  Th,
  cn,
} from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { formatDate, timeAgo } from "@/lib/format";
import { useUrlState } from "@/lib/use-url-state";

const PAGE_SIZE = 50;

export default function AccountsPage() {
  const { can } = useSession();
  const url = useUrlState();
  const q = url.get("q");
  const level = url.get("level");
  const watch = url.get("watch");
  const page = url.page;
  const key = useOrgKey("accounts", { q, level, watch, page });
  const { data, isPending, error, refetch, isFetching } = useQuery({
    queryKey: key,
    queryFn: () =>
      api<PageOf<AccountRow>>("/accounts", {
        query: {
          q,
          risk_level: level,
          watch: watch === "1" ? true : undefined,
          page,
          page_size: PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
    enabled: can("activity:read"),
  });
  const filtered = !!(q || level || watch);

  if (!can("activity:read")) {
    return (
      <>
        <PageHeader title="Accounts" />
        <Card>
          <EmptyState
            icon={<UserSearch className="size-5" />}
            title="You don't have access to accounts"
            description="Ask an administrator for a role that includes transaction monitoring."
          />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Accounts"
        description="Customer accounts seen in your transactions, highest risk first. References are pseudonymised; only the last digits are shown."
      />
      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <DebouncedInput
            value={q}
            onCommit={(v) => url.set({ q: v || null })}
            placeholder="Last digits, e.g. 3456"
            aria-label="Search by the last digits of the account reference"
            maxLength={20}
            className="w-full sm:w-56"
          />
          <Select
            value={level}
            onChange={(e) => url.set({ level: e.target.value || null })}
            aria-label="Risk level"
            className="w-auto"
          >
            <option value="">Any risk level</option>
            <RiskLevelOptions />
          </Select>
          <Select
            value={watch}
            onChange={(e) => url.set({ watch: e.target.value || null })}
            aria-label="Watch status"
            className="w-auto"
          >
            <option value="">All accounts</option>
            <option value="1">Watched only</option>
          </Select>
          {filtered && (
            <Button variant="ghost" size="sm" onClick={() => url.set({ q: null, level: null, watch: null })}>
              Clear filters
            </Button>
          )}
        </div>

        {error ? (
          <div className="p-4">
            <Callout
              tone="critical"
              title="We couldn't load accounts"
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
            icon={<UserSearch className="size-5" />}
            title={filtered ? "No accounts match these filters" : "No accounts yet"}
            description={
              filtered
                ? "Try fewer filters."
                : "Accounts appear once transactions start arriving from your systems."
            }
          />
        ) : (
          <div className={cn("transition-opacity", isFetching && "opacity-70")}>
            <Table>
              <thead>
                <tr>
                  <Th>Account</Th>
                  <Th>Type</Th>
                  <Th>Risk</Th>
                  <Th>Watch</Th>
                  <Th>Last activity</Th>
                  <Th>Opened</Th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((a) => (
                  <tr key={a.id} className="relative hover:bg-surface-2/50">
                    <Td className="whitespace-nowrap">
                      <Link
                        href={`/accounts/${a.id}`}
                        className="font-mono font-medium text-fg after:absolute after:inset-0 hover:text-primary-text"
                      >
                        {a.ref_hint}
                      </Link>
                    </Td>
                    <Td className="whitespace-nowrap text-muted">{humanize(a.account_type)}</Td>
                    <Td>
                      <RiskBadge level={a.risk_level} />
                    </Td>
                    <Td>
                      {a.watch ? (
                        <Badge tone="primary">
                          <Eye className="size-3" aria-hidden /> Watched
                        </Badge>
                      ) : (
                        <span className="text-subtle">—</span>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap text-muted">{timeAgo(a.last_activity_at)}</Td>
                    <Td className="whitespace-nowrap text-muted">{formatDate(a.opened_at)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pager
              page={page}
              total={data.total}
              pageSize={PAGE_SIZE}
              noun={["account", "accounts"]}
              onPage={(p) => url.set({ page: String(p) })}
            />
          </div>
        )}
      </Card>
    </>
  );
}
