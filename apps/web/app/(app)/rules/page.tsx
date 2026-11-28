"use client";

import { useQuery } from "@tanstack/react-query";
import { GitCommitHorizontal } from "lucide-react";
import {
  BuiltinsPanel,
  CustomPanel,
  HistoryPanel,
  NoAccess,
  PendingPanel,
  PolicyPanel,
  Tabs,
  type RulesResponse,
} from "@/components/rules-ui";
import { useOrgKey, useSession } from "@/components/session";
import { Badge, Button, Callout, PageHeader, Skeleton } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useUrlState } from "@/lib/use-url-state";

const TAB_VALUES = ["builtin", "custom", "pending", "history", "policy"] as const;
type Tab = (typeof TAB_VALUES)[number];

export default function RulesPage() {
  const { can } = useSession();
  const allowed = can("rules:read");
  const url = useUrlState();
  const raw = url.get("tab");
  const tab: Tab = (TAB_VALUES as readonly string[]).includes(raw) ? (raw as Tab) : "builtin";

  const rules = useQuery({
    queryKey: useOrgKey("rules"),
    queryFn: () => api<RulesResponse>("/rules"),
    enabled: allowed,
  });

  if (!allowed) return <NoAccess what="viewing detection rules" />;

  const data = rules.data;
  const customCount = data?.custom.filter((r) => r.status !== "retired" && r.status !== "rejected").length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Rules & risk policy"
        description="Tune the built-in fraud typologies, write custom rules and set how scores turn into recommendations. Every change is versioned and approved by a second person."
        actions={
          data && (
            <div className="flex items-center gap-2 text-[13px] text-muted">
              <GitCommitHorizontal className="size-4" aria-hidden />
              <span>Active ruleset</span>
              <Badge tone="primary" className="font-mono">
                {data.ruleset_version}
              </Badge>
            </div>
          )
        }
      />

      <Tabs
        label="Rules sections"
        value={tab}
        onChange={(v) => url.set({ tab: v === "builtin" ? null : v })}
        tabs={[
          { value: "builtin", label: "Built-in typologies", count: data?.builtins.length },
          { value: "custom", label: "Custom rules", count: customCount },
          { value: "pending", label: "Pending approval", count: data?.pending.length },
          { value: "history", label: "History" },
          { value: "policy", label: "Risk policy" },
        ]}
      />

      {tab === "policy" ? (
        <PolicyPanel />
      ) : rules.isPending ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-48" />
          ))}
        </div>
      ) : rules.isError ? (
        <Callout
          tone="critical"
          title="We couldn't load the rules."
          action={
            <Button size="sm" variant="secondary" onClick={() => rules.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(rules.error)}
        </Callout>
      ) : tab === "custom" ? (
        <CustomPanel data={rules.data} />
      ) : tab === "pending" ? (
        <PendingPanel data={rules.data} />
      ) : tab === "history" ? (
        <HistoryPanel data={rules.data} />
      ) : (
        <BuiltinsPanel data={rules.data} />
      )}
    </div>
  );
}
