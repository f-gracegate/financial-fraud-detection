"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellOff, Merge, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import {
  AlertStatusBadge,
  Gate,
  InlineError,
  NoAccess,
  RiskBadge,
  formatMoney,
  type Alert,
} from "@/components/investigation-ui";
import { Pager } from "@/components/pager";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Button,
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
import { formatDateTime, timeAgo } from "@/lib/format";
import { RISK_LEVELS, TYPOLOGIES, typologyLabel } from "@/lib/labels";
import type { Page } from "@/lib/types";
import { useUrlState } from "@/lib/use-url-state";

const PAGE_SIZE = 50;

const TABS = [
  { value: "open", label: "All open", query: { status: "open" } },
  { value: "new", label: "New", query: { status: "new" } },
  { value: "mine", label: "Mine", query: { status: "open", mine: true } },
  { value: "escalated", label: "Escalated", query: { status: "escalated" } },
  { value: "closed", label: "Closed", query: { status: "closed" } },
] as const;

function MergeDialog({ alerts, onClose, onDone }: { alerts: Alert[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const orgKey = useOrgKey();
  const [target, setTarget] = useState(
    () => [...alerts].sort((a, b) => b.risk_score - a.risk_score)[0]?.id ?? "",
  );
  const keep = alerts.find((a) => a.id === target);

  const merge = useMutation({
    mutationFn: () =>
      api<Alert>(`/alerts/${target}/merge`, {
        method: "POST",
        body: { alert_ids: alerts.filter((a) => a.id !== target).map((a) => a.id) },
      }),
    onSuccess: (a) => {
      queryClient.invalidateQueries({ queryKey: [...orgKey, "alerts"] });
      toast("success", `Merged ${alerts.length - 1} alert(s) into ${a.reference}.`);
      onDone();
    },
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Merge ${alerts.length} alerts`}
      description="The alerts you don't keep are closed as duplicates. Their transactions and value at risk move to the one you keep."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => merge.mutate()} loading={merge.isPending} disabled={!target}>
            <Merge className="size-4" aria-hidden />
            Merge into {keep?.reference}
          </Button>
        </>
      }
    >
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium text-fg">Keep this alert</legend>
        {alerts.map((a) => (
          <label
            key={a.id}
            className={cn(
              "flex cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border p-3 text-sm",
              a.id === target ? "border-primary bg-primary-soft/40" : "border-border",
            )}
          >
            <input
              type="radio"
              name="merge-target"
              checked={a.id === target}
              onChange={() => setTarget(a.id)}
              className="accent-[var(--color-primary)]"
            />
            <span className="font-mono text-[13px] text-fg">{a.reference}</span>
            <RiskBadge level={a.risk_level} score={a.risk_score} />
            <span className="ml-auto text-muted">{a.transactions} tx</span>
          </label>
        ))}
      </fieldset>
      <div className="mt-4">
        <InlineError error={merge.error} />
      </div>
    </Dialog>
  );
}

export default function AlertsPage() {
  const { can } = useSession();
  const allowed = can("alerts:read");
  const canManage = can("alerts:manage");
  const url = useUrlState();
  const tab = TABS.find((t) => t.value === url.get("tab")) ?? TABS[0];
  const level = url.get("level");
  const typology = url.get("typology");
  const [selected, setSelected] = useState<Record<string, Alert>>({});
  const [merging, setMerging] = useState(false);

  const query = useQuery({
    queryKey: useOrgKey("alerts", "list", tab.value, level, typology, url.page),
    queryFn: () =>
      api<Page<Alert>>("/alerts", {
        query: { ...tab.query, level, typology, page: url.page, page_size: PAGE_SIZE },
      }),
    enabled: allowed,
    placeholderData: (prev) => prev,
  });

  if (!allowed) return <NoAccess what="fraud alerts" />;

  const items = query.data?.items ?? [];
  const chosen = Object.values(selected);
  const selectable = (a: Alert) => a.status !== "closed";
  const pageSelectable = items.filter(selectable);
  const allChecked = pageSelectable.length > 0 && pageSelectable.every((a) => selected[a.id]);

  const toggle = (a: Alert) =>
    setSelected((s) => {
      const next = { ...s };
      if (next[a.id]) delete next[a.id];
      else next[a.id] = a;
      return next;
    });
  const toggleAll = () =>
    setSelected((s) => {
      const next = { ...s };
      if (allChecked) pageSelectable.forEach((a) => delete next[a.id]);
      else pageSelectable.forEach((a) => (next[a.id] = a));
      return next;
    });

  const mergeReason = !canManage
    ? "Your role can't merge alerts (needs alert management)."
    : chosen.length < 2
      ? "Select two or more open alerts to merge."
      : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Alerts"
        description="Transactions the risk engine flagged for review, highest risk first. Each alert explains why it fired."
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="-mx-1 flex gap-1 overflow-x-auto px-1" role="tablist" aria-label="Alert views">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={t.value === tab.value}
              onClick={() => {
                setSelected({});
                url.set({ tab: t.value === "open" ? null : t.value });
              }}
              className={cn(
                "h-9 shrink-0 rounded-[var(--radius-control)] px-3 text-sm font-medium transition-colors",
                t.value === tab.value ? "bg-primary-soft text-primary-text" : "text-muted hover:bg-surface-2 hover:text-fg",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Select
            aria-label="Risk level"
            value={level}
            onChange={(e) => url.set({ level: e.target.value || null })}
            className="w-auto min-w-36"
          >
            <option value="">All risk levels</option>
            {Object.entries(RISK_LEVELS).map(([v, r]) => (
              <option key={v} value={v}>
                {r.label}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Typology"
            value={typology}
            onChange={(e) => url.set({ typology: e.target.value || null })}
            className="w-auto min-w-44"
          >
            <option value="">All typologies</option>
            {Object.entries(TYPOLOGIES).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {canManage && chosen.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-border bg-surface-2 px-4 py-2.5 text-sm">
          <span className="font-medium text-fg">{chosen.length} selected</span>
          <Gate reason={mergeReason}>
            <Button size="sm" onClick={() => setMerging(true)} disabled={!!mergeReason}>
              <Merge className="size-4" aria-hidden />
              Merge
            </Button>
          </Gate>
          <Button size="sm" variant="ghost" onClick={() => setSelected({})}>
            <X className="size-4" aria-hidden />
            Clear
          </Button>
        </div>
      )}

      <Card padded={false}>
        {query.isPending ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : query.isError ? (
          <EmptyState
            title="We couldn't load alerts"
            description={errorMessage(query.error)}
            action={
              <Button variant="secondary" onClick={() => query.refetch()}>
                Try again
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<BellOff className="size-5" />}
            title={tab.value === "closed" ? "No closed alerts" : "No alerts here"}
            description={
              level || typology
                ? "Nothing matches these filters. Try clearing them."
                : tab.value === "mine"
                  ? "No open alerts are assigned to you."
                  : "When the risk engine flags a transaction, it shows up here."
            }
            action={
              (level || typology) && (
                <Button variant="secondary" onClick={() => url.set({ level: null, typology: null })}>
                  Clear filters
                </Button>
              )
            }
          />
        ) : (
          <>
            <Table>
              <thead>
                <tr>
                  {canManage && (
                    <Th className="w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all open alerts on this page"
                        checked={allChecked}
                        onChange={toggleAll}
                        disabled={pageSelectable.length === 0}
                        className="accent-[var(--color-primary)]"
                      />
                    </Th>
                  )}
                  <Th>Alert</Th>
                  <Th>Risk</Th>
                  <Th className="hidden md:table-cell">Account</Th>
                  <Th className="text-right">Value</Th>
                  <Th className="hidden lg:table-cell">Age</Th>
                  <Th className="hidden md:table-cell">Assignee</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id} className={cn("hover:bg-surface-2/50", selected[a.id] && "bg-primary-soft/30")}>
                    {canManage && (
                      <Td>
                        <Gate reason={selectable(a) ? null : "Closed alerts can't be merged."}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${a.reference}`}
                            checked={!!selected[a.id]}
                            onChange={() => toggle(a)}
                            disabled={!selectable(a)}
                            className="accent-[var(--color-primary)]"
                          />
                        </Gate>
                      </Td>
                    )}
                    <Td>
                      <Link href={`/alerts/${a.id}`} className="group block min-w-0">
                        <span className="font-mono text-[13px] font-medium text-primary-text group-hover:underline">
                          {a.reference}
                        </span>
                        <span className="block text-xs text-muted">
                          {a.typology_label ?? typologyLabel(a.typology)} · {a.transactions} transaction
                          {a.transactions === 1 ? "" : "s"}
                        </span>
                      </Link>
                    </Td>
                    <Td>
                      <RiskBadge level={a.risk_level} score={a.risk_score} />
                    </Td>
                    <Td className="hidden font-mono text-[13px] text-fg md:table-cell">{a.account.ref_hint}</Td>
                    <Td className="text-right tabular-nums text-fg">{formatMoney(a.amount_at_risk)}</Td>
                    <Td className="hidden text-muted lg:table-cell">
                      <time dateTime={a.created_at} title={formatDateTime(a.created_at)}>
                        {timeAgo(a.created_at)}
                      </time>
                    </Td>
                    <Td className="hidden text-muted md:table-cell">{a.assignee ?? "Unassigned"}</Td>
                    <Td>
                      <AlertStatusBadge status={a.status} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pager
              page={url.page}
              total={query.data?.total ?? 0}
              pageSize={PAGE_SIZE}
              noun={["alert", "alerts"]}
              onPage={(p) => url.set({ page: String(p) }, true)}
            />
          </>
        )}
      </Card>

      {merging && chosen.length >= 2 && (
        <MergeDialog
          alerts={chosen}
          onClose={() => setMerging(false)}
          onDone={() => {
            setMerging(false);
            setSelected({});
          }}
        />
      )}
    </div>
  );
}
