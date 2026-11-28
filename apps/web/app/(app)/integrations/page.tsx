"use client";

import {
  ErrorsCard,
  GuideCard,
  HealthCard,
  KeysCard,
  UsageCard,
  WebhooksCard,
} from "@/components/integrations-ui";
import { NoAccess } from "@/components/rules-ui";
import { useSession } from "@/components/session";
import { PageHeader } from "@/components/ui";

export default function IntegrationsPage() {
  const { can } = useSession();
  if (!can("integrations:read")) return <NoAccess what="viewing integrations" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Integrations"
        description="Connect your core banking, card and mobile money systems. They send transactions and account events; we return a risk assessment in real time."
      />
      <HealthCard />
      <KeysCard />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <GuideCard />
        <UsageCard />
      </div>
      <WebhooksCard />
      <ErrorsCard />
    </div>
  );
}
