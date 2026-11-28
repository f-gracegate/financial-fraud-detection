"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Briefcase, Plus, ShieldBan } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import { Dialog } from "@/components/dialog";
import {
  CaseStatusBadge,
  CreateCaseDialog,
  ENTITY_TYPES,
  Gate,
  InlineError,
  NoAccess,
  PRIORITIES,
  PriorityBadge,
  formatMoney,
  type Case,
  type WatchEntry,
} from "@/components/investigation-ui";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Td,
  Textarea,
  Th,
  cn,
} from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { formatDate, formatDateTime, timeAgo } from "@/lib/format";
import { typologyLabel } from "@/lib/labels";
import { useUrlState } from "@/lib/use-url-state";

const STATUS_TABS = [
  { value: "open", label: "Active" },
  { value: "investigating", label: "Investigating" },
  { value: "escalated", label: "Awaiting approval" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function Tabs({
  items,
  value,
  onChange,
  label,
}: {
  items: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <div className="-mx-1 flex gap-1 overflow-x-auto px-1" role="tablist" aria-label={label}>
      {items.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={t.value === value}
          onClick={() => onChange(t.value)}
          className={cn(
            "h-9 shrink-0 rounded-[var(--radius-control)] px-3 text-sm font-medium transition-colors",
            t.value === value ? "bg-primary-soft text-primary-text" : "text-muted hover:bg-surface-2 hover:text-fg",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

// --- Cases ---------------------------------------------------------------------------------

function CasesView() {
  const { can } = useSession();
  const url = useUrlState();
  const status = STATUS_TABS.some((t) => t.value === url.get("status")) ? url.get("status") : "open";
  const mine = url.get("mine") === "1";
  const priority = url.get("priority");
  const [creating, setCreating] = useState(false);
  const canCreate = can("cases:manage");

  const query = useQuery({
    queryKey: useOrgKey("cases", "list", status, mine),
    queryFn: () => api<Case[]>("/cases", { query: { status, mine: mine || undefined } }),
  });

  const rows = useMemo(() => {
    const all = query.data ?? [];
    const filtered = priority ? all.filter((c) => c.priority === priority) : all;
    return filtered;
  }, [query.data, priority]);

  const totalAtRisk = rows.reduce((sum, c) => sum + c.value_at_risk, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          items={STATUS_TABS}
          value={status}
          label="Case status"
          onChange={(v) => url.set({ status: v === "open" ? null : v })}
        />
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex h-10 items-center gap-2 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-sm text-fg">
            <input
              type="checkbox"
              checked={mine}
              onChange={(e) => url.set({ mine: e.target.checked ? "1" : null })}
              className="accent-[var(--color-primary)]"
            />
            Assigned to me
          </label>
          <Select
            aria-label="Priority"
            value={priority}
            onChange={(e) => url.set({ priority: e.target.value || null })}
            className="w-auto min-w-36"
          >
            <option value="">All priorities</option>
            {PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
          <Gate reason={canCreate ? null : "Your role can't open investigations (needs case management)."}>
            <Button onClick={() => setCreating(true)} disabled={!canCreate}>
              <Plus className="size-4" aria-hidden />
              New case
            </Button>
          </Gate>
        </div>
      </div>

      <Card padded={false}>
        {query.isPending ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : query.isError ? (
          <EmptyState
            title="We couldn't load investigations"
            description={errorMessage(query.error)}
            action={
              <Button variant="secondary" onClick={() => query.refetch()}>
                Try again
              </Button>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<Briefcase className="size-5" />}
            title="No investigations here"
            description={
              mine || priority
                ? "Nothing matches these filters."
                : "Open an investigation from an alert, or start a new case."
            }
          />
        ) : (
          <>
            <Table>
              <thead>
                <tr>
                  <Th>Case</Th>
                  <Th>Priority</Th>
                  <Th>Status</Th>
                  <Th className="text-right">Value at risk</Th>
                  <Th className="hidden md:table-cell">Investigator</Th>
                  <Th className="hidden lg:table-cell">Updated</Th>
                </tr>
              </thead>
              <tbody>
                {[...rows]
                  .sort((a, b) =>
                    status === "closed" || status === "all"
                      ? 0
                      : (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9),
                  )
                  .map((c) => (
                    <tr key={c.id} className="hover:bg-surface-2/50">
                      <Td>
                        <Link href={`/investigations/${c.id}`} className="group block min-w-0 max-w-md">
                          <span className="font-mono text-[13px] font-medium text-primary-text group-hover:underline">
                            {c.case_number}
                          </span>
                          <span className="block truncate text-sm text-fg">{c.title}</span>
                          {c.typology && (
                            <span className="block text-xs text-muted">
                              {c.typology_label ?? typologyLabel(c.typology)}
                            </span>
                          )}
                        </Link>
                      </Td>
                      <Td>
                        <PriorityBadge priority={c.priority} />
                      </Td>
                      <Td>
                        <CaseStatusBadge status={c.status} />
                      </Td>
                      <Td className="text-right tabular-nums text-fg">{formatMoney(c.value_at_risk)}</Td>
                      <Td className="hidden text-muted md:table-cell">{c.assignee ?? "Unassigned"}</Td>
                      <Td className="hidden text-muted lg:table-cell">
                        <time dateTime={c.updated_at} title={formatDateTime(c.updated_at)}>
                          {timeAgo(c.updated_at)}
                        </time>
                      </Td>
                    </tr>
                  ))}
              </tbody>
            </Table>
            <div className="flex flex-wrap justify-between gap-2 px-4 py-3 text-sm text-muted">
              <span>
                {rows.length} {rows.length === 1 ? "case" : "cases"}
                {query.data && query.data.length >= 500 ? " (showing the 500 most recent)" : ""}
              </span>
              <span>
                Total value at risk <span className="font-medium tabular-nums text-fg">{formatMoney(totalAtRisk)}</span>
              </span>
            </div>
          </>
        )}
      </Card>

      {creating && (
        <CreateCaseDialog
          open
          onClose={() => setCreating(false)}
          context="Tip: opening a case from an alert links its transactions automatically."
        />
      )}
    </div>
  );
}

// --- Watchlist -----------------------------------------------------------------------------

function ToggleDialog({ entry, onClose }: { entry: WatchEntry; onClose: () => void }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const orgKey = useOrgKey();
  const [reason, setReason] = useState("");
  const activating = !entry.active;
  const ok = reason.trim().length >= 5;

  const update = useMutation({
    mutationFn: () =>
      api<{ id: string; active: boolean }>(`/watchlist/${entry.id}`, {
        method: "PATCH",
        body: { active: activating, reason: reason.trim() },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...orgKey, "watchlist"] });
      toast("success", activating ? "Watchlist entry reactivated." : "Watchlist entry deactivated.");
      onClose();
    },
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={activating ? "Reactivate watchlist entry" : "Deactivate watchlist entry"}
      description={
        activating
          ? `Payments involving ${entry.hint} will be scored as a confirmed fraud link again.`
          : `Payments involving ${entry.hint} will no longer be scored as a confirmed fraud link. The change is audited.`
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="watch-toggle"
            variant={activating ? "primary" : "danger"}
            loading={update.isPending}
            disabled={!ok}
          >
            {activating ? "Reactivate" : "Deactivate"}
          </Button>
        </>
      }
    >
      <form
        id="watch-toggle"
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (ok) update.mutate();
        }}
      >
        <Field label="Reason" htmlFor="watch-reason" hint="At least 5 characters. Recorded in the audit log.">
          <Textarea
            id="watch-reason"
            value={reason}
            maxLength={500}
            rows={3}
            onChange={(e) => setReason(e.target.value)}
            placeholder={activating ? "Why should this be watched again?" : "e.g. Beneficiary verified as legitimate merchant."}
          />
        </Field>
        <InlineError error={update.error} />
      </form>
    </Dialog>
  );
}

function WatchlistView() {
  const { can } = useSession();
  const canRead = can("alerts:read");
  const canManage = can("watchlist:manage");
  const canCases = can("cases:read");
  const [show, setShow] = useState<"active" | "all">("active");
  const [editing, setEditing] = useState<WatchEntry | null>(null);

  const query = useQuery({
    queryKey: useOrgKey("watchlist"),
    queryFn: () => api<WatchEntry[]>("/watchlist"),
    enabled: canRead,
  });
  // The watchlist API names the case in its reason text; map case numbers to links.
  const cases = useQuery({
    queryKey: useOrgKey("cases", "list", "all", false),
    queryFn: () => api<Case[]>("/cases", { query: { status: "all" } }),
    enabled: canRead && canCases,
  });
  const byNumber = useMemo(
    () => new Map((cases.data ?? []).map((c) => [c.case_number, c] as const)),
    [cases.data],
  );
  const byId = useMemo(() => new Map((cases.data ?? []).map((c) => [c.id, c] as const)), [cases.data]);

  if (!canRead) return <NoAccess what="the watchlist (needs alert access)" />;

  const entries = (query.data ?? []).filter((w) => show === "all" || w.active);
  const linkedCase = (w: WatchEntry) => {
    if (w.case_id) return { id: w.case_id, number: byId.get(w.case_id)?.case_number ?? "View case" };
    const m = /FC-\d+/.exec(w.reason);
    if (!m) return null;
    const c = byNumber.get(m[0]);
    return { id: c?.id ?? null, number: m[0] };
  };
  const manageReason = canManage ? null : "Your role can't change the watchlist (needs watchlist management).";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted">
          Beneficiaries, accounts and devices linked to confirmed fraud. Payments to them score higher. Closing a case
          as confirmed fraud adds receiving beneficiaries here.
        </p>
        <Tabs
          items={[
            { value: "active", label: "Active" },
            { value: "all", label: "All" },
          ]}
          value={show}
          label="Watchlist filter"
          onChange={(v) => setShow(v as "active" | "all")}
        />
      </div>

      <Card padded={false}>
        {query.isPending ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : query.isError ? (
          <EmptyState
            title="We couldn't load the watchlist"
            description={errorMessage(query.error)}
            action={
              <Button variant="secondary" onClick={() => query.refetch()}>
                Try again
              </Button>
            }
          />
        ) : entries.length === 0 ? (
          <EmptyState
            icon={<ShieldBan className="size-5" />}
            title={show === "active" ? "No active watchlist entries" : "The watchlist is empty"}
            description="Entries appear when an investigation is closed as confirmed fraud."
          />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Entity</Th>
                <Th>Reason</Th>
                <Th className="hidden md:table-cell">Case</Th>
                <Th className="hidden lg:table-cell">Added</Th>
                <Th>Status</Th>
                <Th className="text-right">
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {entries.map((w) => {
                const lc = linkedCase(w);
                return (
                  <tr key={w.id} className={cn(!w.active && "opacity-70")}>
                    <Td>
                      <span className="block text-xs text-muted">{ENTITY_TYPES[w.entity_type] ?? w.entity_type}</span>
                      <span className="font-mono text-[13px] text-fg">{w.hint}</span>
                    </Td>
                    <Td className="max-w-sm text-[13px] text-fg">{w.reason}</Td>
                    <Td className="hidden md:table-cell">
                      {lc ? (
                        lc.id ? (
                          <Link href={`/investigations/${lc.id}`} className="font-mono text-[13px] text-primary-text hover:underline">
                            {lc.number}
                          </Link>
                        ) : (
                          <span className="font-mono text-[13px] text-muted">{lc.number}</span>
                        )
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </Td>
                    <Td className="hidden text-[13px] text-muted lg:table-cell">
                      {formatDate(w.created_at)}
                      {w.added_by && <span className="block text-xs">by {w.added_by}</span>}
                    </Td>
                    <Td>{w.active ? <Badge tone="critical" dot>Active</Badge> : <Badge>Inactive</Badge>}</Td>
                    <Td className="text-right">
                      <Gate reason={manageReason}>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!!manageReason}
                          onClick={() => setEditing(w)}
                        >
                          {w.active ? "Deactivate" : "Reactivate"}
                        </Button>
                      </Gate>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      {editing && <ToggleDialog entry={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

// --- Page ----------------------------------------------------------------------------------

export default function InvestigationsPage() {
  const { can } = useSession();
  const url = useUrlState();
  const canCases = can("cases:read");
  const canWatch = can("alerts:read");
  const view = url.get("view") === "watchlist" || !canCases ? "watchlist" : "cases";

  if (!canCases && !canWatch) return <NoAccess what="investigations" />;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Investigations"
        description="Cases group related alerts and transactions so an investigator can record evidence, losses and the final outcome."
      />
      <div className="flex gap-6 border-b border-border" role="tablist" aria-label="Section">
        {[
          { value: "cases", label: "Cases", show: canCases },
          { value: "watchlist", label: "Watchlist", show: canWatch },
        ]
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={view === t.value}
              onClick={() => url.set({ view: t.value === "cases" ? null : t.value, status: null, mine: null, priority: null })}
              className={cn(
                "-mb-px border-b-2 px-1 pb-2.5 text-sm font-medium transition-colors",
                view === t.value ? "border-primary text-fg" : "border-transparent text-muted hover:text-fg",
              )}
            >
              {t.label}
            </button>
          ))}
      </div>
      {view === "cases" ? <CasesView /> : <WatchlistView />}
    </div>
  );
}
