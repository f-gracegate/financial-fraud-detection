"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Copy,
  KeyRound,
  Moon,
  Plus,
  RotateCw,
  Send,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Webhook as WebhookIcon,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { CopyField } from "@/components/copy-field";
import { Dialog } from "@/components/dialog";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  cn,
  EmptyState,
  Field,
  Input,
  Select,
  Skeleton,
  Table,
  Td,
  Textarea,
  Th,
} from "@/components/ui";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatDate, formatDateTime, timeAgo } from "@/lib/format";
import { WEBHOOK_EVENTS, type Tone } from "@/lib/labels";

// --- Types (mirror backend/app/api/v1/integrations.py) ---------------------------------------

export type IntegrationKey = {
  id: string;
  name: string;
  prefix: string;
  status: string;
  allowed_ips: string[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};

type CreatedKey = IntegrationKey & { secret: string; signing_secret: string };
type RotatedKey = IntegrationKey & { signing_secret: string };

export type Health = {
  state: "not_configured" | "quiet" | "errors" | "healthy";
  active_keys: number;
  last_event_at: string | null;
  events_last_48h: number;
  errors_24h: Record<string, number>;
  signed_requests_required: boolean;
};

export type IngestionErrorRow = {
  id: string;
  endpoint: string;
  code: string;
  message: string;
  reference: string | null;
  api_key_id: string | null;
  at: string;
};

export type Usage = {
  assessments_this_month: number;
  monthly_assessments: number | null;
  daily: { day: string; endpoint: string; quantity: number }[];
};

export type IntegrationWebhook = {
  id: string;
  url: string;
  description: string;
  events: string[];
  active: boolean;
  consecutive_failures: number;
  created_at: string;
  last_delivery: { status: string; response_status: number | null; error: string | null; at: string } | null;
  secret?: string;
};

// --- Helpers ---------------------------------------------------------------------------------

const n = (v: number) => v.toLocaleString("en-GB");

const noopSubscribe = () => () => {};
export function useOrigin() {
  return useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => "https://<your-console-host>",
  );
}

function isPlanError(error: unknown) {
  return error instanceof ApiError && error.status === 402;
}

function ErrorBlock({ error }: { error: unknown }) {
  if (!error) return null;
  const details = error instanceof ApiError ? error.details : undefined;
  return (
    <Callout tone={isPlanError(error) ? "warning" : "critical"} title={errorMessage(error)}>
      {details && details.length > 0 && (
        <ul className="list-inside list-disc">
          {details.map((d, i) => (
            <li key={i}>{d.message}</li>
          ))}
        </ul>
      )}
      {isPlanError(error) && (
        <Link href="/settings/subscription" className="font-medium underline">
          See plans
        </Link>
      )}
    </Callout>
  );
}

export function CodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-[var(--radius-control)] border border-border bg-surface-2">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <p className="text-xs font-medium tracking-wide text-subtle uppercase">{label}</p>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              /* clipboard unavailable */
            }
          }}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted hover:bg-surface hover:text-fg"
          aria-label={`Copy ${label}`}
        >
          {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12.5px] leading-relaxed text-fg">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function SecretWarning({ children }: { children?: ReactNode }) {
  return (
    <Callout tone="critical" icon={<TriangleAlert className="size-4" />} title="Store these now. You won't see them again.">
      We keep only a fingerprint of the key and an encrypted copy of the signing secret that nobody can view.
      Put both in your secrets manager before closing this window. Never put them in front-end or mobile app code,
      email or chat. {children}
    </Callout>
  );
}

function parseIps(text: string) {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function keyState(k: IntegrationKey): { label: string; tone: Tone } {
  if (k.status === "revoked" || k.revoked_at) return { label: "Revoked", tone: "neutral" };
  if (k.expires_at && new Date(k.expires_at).getTime() < Date.now()) return { label: "Expired", tone: "warning" };
  return { label: "Active", tone: "success" };
}

// --- Health ----------------------------------------------------------------------------------

const HEALTH: Record<Health["state"], { label: string; tone: Tone; icon: ReactNode; help: string }> = {
  healthy: {
    label: "Healthy",
    tone: "success",
    icon: <CircleCheck className="size-5" />,
    help: "Events are arriving and errors are within normal limits.",
  },
  quiet: {
    label: "Quiet",
    tone: "warning",
    icon: <Moon className="size-5" />,
    help: "No signed requests in the last hour. Check your connector if you expect traffic.",
  },
  errors: {
    label: "Errors",
    tone: "critical",
    icon: <CircleAlert className="size-5" />,
    help: "A high share of requests were rejected in the last 24 hours. See ingestion errors below.",
  },
  not_configured: {
    label: "Not configured",
    tone: "neutral",
    icon: <CircleDashed className="size-5" />,
    help: "Create an integration key and connect your payment system to start sending transactions.",
  },
};

const TONE_BG: Record<Tone, string> = {
  neutral: "bg-surface-2 text-muted",
  info: "bg-info-soft text-info-text",
  primary: "bg-primary-soft text-primary-text",
  success: "bg-success-soft text-success-text",
  warning: "bg-warning-soft text-warning-text",
  high: "bg-high-soft text-high-text",
  critical: "bg-critical-soft text-critical-text",
};

export function HealthCard() {
  const health = useQuery({
    queryKey: useOrgKey("integrations", "health"),
    queryFn: () => api<Health>("/integrations/health"),
    refetchInterval: 60_000,
  });

  if (health.isPending) return <Skeleton className="h-36" />;
  if (health.isError)
    return (
      <Card>
        <CardHeader title="Integration health" />
        <Callout tone="critical">{errorMessage(health.error)}</Callout>
      </Card>
    );
  const h = health.data;
  const s = HEALTH[h.state] ?? HEALTH.not_configured;
  const errors = Object.entries(h.errors_24h).sort((a, b) => b[1] - a[1]);
  const errorTotal = errors.reduce((sum, [, c]) => sum + c, 0);

  return (
    <Card>
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", TONE_BG[s.tone])}>
            {s.icon}
          </span>
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-muted">Integration health</p>
            <p className="font-heading text-xl font-semibold text-fg">{s.label}</p>
            <p className="mt-0.5 text-sm text-muted">{s.help}</p>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:w-[34rem]">
          <Stat label="Active keys" value={n(h.active_keys)} />
          <Stat label="Last event" value={h.last_event_at ? timeAgo(h.last_event_at) : "Never"} />
          <Stat label="Accepted (2 days)" value={n(h.events_last_48h)} />
          <Stat label="Rejected (24h)" value={n(errorTotal)} tone={errorTotal ? "critical" : undefined} />
        </dl>
      </div>
      {errors.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
          {errors.map(([code, count]) => (
            <Badge key={code} tone="critical" className="font-mono">
              {code} ×{n(count)}
            </Badge>
          ))}
        </div>
      )}
      {h.signed_requests_required && (
        <p className="mt-4 flex items-center gap-1.5 text-xs text-subtle">
          <ShieldCheck className="size-3.5" aria-hidden /> Signed requests are required in this environment.
        </p>
      )}
    </Card>
  );
}

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: "critical" }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={cn("mt-0.5 text-base font-semibold tabular-nums", tone === "critical" ? "text-critical-text" : "text-fg")}>
        {value}
      </dd>
    </div>
  );
}

// --- Keys ------------------------------------------------------------------------------------

const EXPIRY = [
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "730", label: "2 years" },
  { value: "", label: "Never" },
];

function CreateKeyDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey("integrations");
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("365");
  const [ips, setIps] = useState("");
  const [created, setCreated] = useState<CreatedKey | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const create = useMutation({
    mutationFn: () =>
      api<CreatedKey>("/integrations/keys", {
        method: "POST",
        body: { name: name.trim(), expires_in_days: expiry ? Number(expiry) : null, allowed_ips: parseIps(ips) },
      }),
    onSuccess: (k) => {
      setCreated(k);
      queryClient.invalidateQueries({ queryKey: orgKey });
    },
  });

  return (
    <Dialog
      open
      onClose={created && !confirmed ? () => undefined : onClose}
      wide
      title={created ? "Your new integration key" : "Create an integration key"}
      description={
        created
          ? `“${created.name}” is ready. Your systems need both values: the key identifies you and the signing secret signs every request.`
          : "Each payment system or environment should have its own key, so you can revoke one without affecting the others."
      }
      footer={
        created ? (
          <Button onClick={onClose} disabled={!confirmed}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form="create-key-form" loading={create.isPending} disabled={name.trim().length < 2}>
              Create key
            </Button>
          </>
        )
      }
    >
      {created ? (
        <div className="space-y-4">
          <SecretWarning />
          <CopyField label="API key (Authorization: Bearer)" value={created.secret} />
          <CopyField label="Signing secret (HMAC-SHA256)" value={created.signing_secret} />
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--primary)]"
            />
            I&apos;ve stored the key and the signing secret somewhere safe.
          </label>
        </div>
      ) : (
        <form
          id="create-key-form"
          className="space-y-4"
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          {create.isError && <ErrorBlock error={create.error} />}
          <Field label="Name" htmlFor="key-name" hint="e.g. “Core banking – production” or “MoMo switch – UAT”.">
            <Input id="key-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </Field>
          <Field label="Expires after" htmlFor="key-expiry">
            <Select id="key-expiry" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
              {EXPIRY.map((x) => (
                <option key={x.label} value={x.value}>
                  {x.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Allowed IP addresses"
            htmlFor="key-ips"
            optional
            hint="One IP or CIDR range per line, e.g. 41.66.200.0/24. Leave empty to allow any address (not recommended in production)."
          >
            <Textarea id="key-ips" value={ips} onChange={(e) => setIps(e.target.value)} className="font-mono text-[13px]" />
          </Field>
        </form>
      )}
    </Dialog>
  );
}

function IpDialog({ k, onClose }: { k: IntegrationKey; onClose: () => void }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey("integrations");
  const toast = useToast();
  const [ips, setIps] = useState(k.allowed_ips.join("\n"));
  const save = useMutation({
    mutationFn: () =>
      api<IntegrationKey>(`/integrations/keys/${k.id}`, { method: "PATCH", body: { allowed_ips: parseIps(ips) } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orgKey });
      toast("success", "IP allow-list updated.");
      onClose();
    },
  });
  const count = parseIps(ips).length;
  return (
    <Dialog
      open
      onClose={onClose}
      title="IP allow-list"
      description={`Requests using “${k.name}” are only accepted from these addresses.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && <ErrorBlock error={save.error} />}
        <Field
          label="Addresses and CIDR ranges"
          htmlFor="ip-list"
          hint="One per line (IPv4 or IPv6), up to 50. A single address is stored as /32."
        >
          <Textarea id="ip-list" value={ips} onChange={(e) => setIps(e.target.value)} className="min-h-32 font-mono text-[13px]" />
        </Field>
        {count === 0 && (
          <Callout tone="warning" icon={<TriangleAlert className="size-4" />}>
            With an empty list this key is accepted from any address.
          </Callout>
        )}
      </div>
    </Dialog>
  );
}

function RotateDialog({ k, onClose }: { k: IntegrationKey; onClose: () => void }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey("integrations");
  const [confirmed, setConfirmed] = useState(false);
  const rotate = useMutation({
    mutationFn: () => api<RotatedKey>(`/integrations/keys/${k.id}/rotate-signing-secret`, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgKey }),
  });
  const done = rotate.data;
  return (
    <Dialog
      open
      onClose={done && !confirmed ? () => undefined : onClose}
      title={done ? "New signing secret" : "Rotate signing secret?"}
      description={
        done
          ? `The old secret for “${k.name}” stopped working just now. Deploy this one to your systems.`
          : `The current secret for “${k.name}” stops working immediately. Requests signed with it will be rejected until you deploy the new one. The API key itself doesn't change.`
      }
      footer={
        done ? (
          <Button onClick={onClose} disabled={!confirmed}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="danger" loading={rotate.isPending} onClick={() => rotate.mutate()}>
              Rotate now
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div className="space-y-4">
          <SecretWarning />
          <CopyField label="Signing secret" value={done.signing_secret} />
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--primary)]"
            />
            I&apos;ve stored the new signing secret.
          </label>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="font-mono text-sm text-muted">{k.prefix}…</p>
          {rotate.isError && <ErrorBlock error={rotate.error} />}
        </div>
      )}
    </Dialog>
  );
}

function RevokeDialog({ k, onClose }: { k: IntegrationKey; onClose: () => void }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey("integrations");
  const toast = useToast();
  const revoke = useMutation({
    mutationFn: () => api<IntegrationKey>(`/integrations/keys/${k.id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orgKey });
      toast("success", `“${k.name}” revoked.`);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Revoke this key?"
      description={`Any system using “${k.name}” will stop being assessed straight away. This can't be undone.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate()}>
            Revoke key
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="font-mono text-sm text-muted">{k.prefix}…</p>
        {revoke.isError && <ErrorBlock error={revoke.error} />}
      </div>
    </Dialog>
  );
}

type KeyAction = { kind: "ips" | "rotate" | "revoke"; key: IntegrationKey };

export function KeysCard() {
  const { can } = useSession();
  const manage = can("integrations:manage");
  const [creating, setCreating] = useState(false);
  const [action, setAction] = useState<KeyAction | null>(null);
  const keys = useQuery({
    queryKey: useOrgKey("integrations", "keys"),
    queryFn: () => api<IntegrationKey[]>("/integrations/keys"),
  });

  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader
          title="Integration keys"
          description="Your payment systems authenticate with a key and sign each request with its signing secret."
          action={
            manage && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="size-4" aria-hidden /> Create key
              </Button>
            )
          }
        />
      </div>
      {keys.isPending ? (
        <div className="space-y-2 p-5 pt-0">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : keys.isError ? (
        <div className="p-5 pt-0">
          <ErrorBlock error={keys.error} />
        </div>
      ) : !keys.data.length ? (
        <EmptyState
          icon={<KeyRound className="size-5" />}
          title="No integration keys yet"
          description="Create a key for each system that will send transactions for assessment."
        />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Key</Th>
              <Th>Status</Th>
              <Th>IP allow-list</Th>
              <Th>Last used</Th>
              <Th>Expires</Th>
              {manage && (
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              )}
            </tr>
          </thead>
          <tbody>
            {keys.data.map((k) => {
              const state = keyState(k);
              const active = state.label === "Active";
              return (
                <tr key={k.id} className={active ? undefined : "opacity-60"}>
                  <Td>
                    <p className="font-medium text-fg">{k.name}</p>
                    <p className="font-mono text-xs text-subtle">{k.prefix}…</p>
                  </Td>
                  <Td>
                    <Badge tone={state.tone}>{state.label}</Badge>
                  </Td>
                  <Td className="text-[13px]">
                    {k.allowed_ips.length ? (
                      <span className="font-mono text-xs text-fg" title={k.allowed_ips.join(", ")}>
                        {k.allowed_ips[0]}
                        {k.allowed_ips.length > 1 && <span className="text-subtle"> +{k.allowed_ips.length - 1}</span>}
                      </span>
                    ) : (
                      <span className="text-warning-text">Any address</span>
                    )}
                  </Td>
                  <Td className="text-[13px] whitespace-nowrap text-muted">{timeAgo(k.last_used_at)}</Td>
                  <Td className="text-[13px] whitespace-nowrap text-muted">{k.expires_at ? formatDate(k.expires_at) : "Never"}</Td>
                  {manage && (
                    <Td className="text-right whitespace-nowrap">
                      {state.label !== "Revoked" && (
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setAction({ kind: "ips", key: k })}>
                            IPs
                          </Button>
                          {active && (
                            <Button size="sm" variant="ghost" onClick={() => setAction({ kind: "rotate", key: k })}>
                              <RotateCw className="size-3.5" aria-hidden /> Rotate secret
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-critical-text"
                            onClick={() => setAction({ kind: "revoke", key: k })}
                          >
                            Revoke
                          </Button>
                        </div>
                      )}
                    </Td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      {creating && <CreateKeyDialog onClose={() => setCreating(false)} />}
      {action?.kind === "ips" && <IpDialog k={action.key} onClose={() => setAction(null)} />}
      {action?.kind === "rotate" && <RotateDialog k={action.key} onClose={() => setAction(null)} />}
      {action?.kind === "revoke" && <RevokeDialog k={action.key} onClose={() => setAction(null)} />}
    </Card>
  );
}

// --- Webhooks --------------------------------------------------------------------------------

const eventLabel = (e: string) => WEBHOOK_EVENTS.find((x) => x.value === e)?.label ?? e;

function AddWebhookDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey("integrations", "webhooks");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>(["assessment.high_risk", "alert.created"]);
  const [created, setCreated] = useState<IntegrationWebhook | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const create = useMutation({
    mutationFn: () =>
      api<IntegrationWebhook>("/integrations/webhooks", {
        method: "POST",
        body: { url: url.trim(), description: description.trim(), events },
      }),
    onSuccess: (w) => {
      setCreated(w);
      queryClient.invalidateQueries({ queryKey: orgKey });
    },
  });

  return (
    <Dialog
      open
      onClose={created && !confirmed ? () => undefined : onClose}
      title={created ? "Webhook added" : "Add a webhook"}
      description={
        created
          ? "Use this secret to verify that deliveries really come from us."
          : "We POST a signed JSON event to your HTTPS endpoint when something happens."
      }
      footer={
        created ? (
          <Button onClick={onClose} disabled={!confirmed}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="webhook-form"
              loading={create.isPending}
              disabled={!url.trim() || events.length === 0}
            >
              Add webhook
            </Button>
          </>
        )
      }
    >
      {created?.secret ? (
        <div className="space-y-4">
          <Callout tone="critical" icon={<TriangleAlert className="size-4" />} title="Store this secret now. You won't see it again.">
            Keep it in your secrets manager. If it leaks, delete this webhook and add a new one.
          </Callout>
          <CopyField label="Webhook signing secret" value={created.secret} />
          <label className="flex items-start gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--primary)]"
            />
            I&apos;ve stored the webhook secret.
          </label>
        </div>
      ) : (
        <form
          id="webhook-form"
          className="space-y-4"
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          {create.isError && <ErrorBlock error={create.error} />}
          <Field label="Endpoint URL" htmlFor="wh-url" hint="Must be a public HTTPS address.">
            <Input
              id="wh-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://fraud-ops.example.com.gh/hooks/ffd"
            />
          </Field>
          <Field label="Description" htmlFor="wh-desc" optional>
            <Input id="wh-desc" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-fg">Events</legend>
            <div className="space-y-2">
              {WEBHOOK_EVENTS.map((ev) => (
                <label key={ev.value} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={events.includes(ev.value)}
                    onChange={(e) =>
                      setEvents((cur) => (e.target.checked ? [...cur, ev.value] : cur.filter((x) => x !== ev.value)))
                    }
                    className="mt-0.5 size-4 accent-[var(--primary)]"
                  />
                  <span>
                    <span className="text-fg">{ev.label}</span>{" "}
                    <span className="font-mono text-xs text-subtle">{ev.value}</span>
                  </span>
                </label>
              ))}
            </div>
            {events.length === 0 && <p className="mt-2 text-[13px] text-critical-text">Choose at least one event.</p>}
          </fieldset>
        </form>
      )}
    </Dialog>
  );
}

function DeleteWebhookDialog({ w, onClose }: { w: IntegrationWebhook; onClose: () => void }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey("integrations", "webhooks");
  const toast = useToast();
  const del = useMutation({
    mutationFn: () => api<{ deleted: boolean }>(`/integrations/webhooks/${w.id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orgKey });
      toast("success", "Webhook removed.");
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Remove this webhook?"
      description="We'll stop sending events to it straight away. Its delivery history is deleted too."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>
            Remove webhook
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="font-mono text-sm break-all text-muted">{w.url}</p>
        {del.isError && <ErrorBlock error={del.error} />}
      </div>
    </Dialog>
  );
}

function WebhookRow({ w, manage, onDelete }: { w: IntegrationWebhook; manage: boolean; onDelete: () => void }) {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey("integrations", "webhooks");
  const toast = useToast();
  const test = useMutation({
    mutationFn: () =>
      api<{ delivered: boolean; response_status: number | null; error: string | null }>(
        `/integrations/webhooks/${w.id}/test`,
        { method: "POST" },
      ),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: orgKey });
      if (r.delivered) toast("success", `Test delivered (HTTP ${r.response_status ?? "OK"}).`);
      else toast("error", `Test failed: ${r.error ?? `HTTP ${r.response_status ?? "no response"}`}`);
    },
    onError: (e) => toast("error", errorMessage(e)),
  });
  const last = w.last_delivery;
  const healthy = w.active && w.consecutive_failures === 0;

  return (
    <tr>
      <Td>
        <p className="max-w-xs truncate font-mono text-[13px] text-fg" title={w.url}>
          {w.url}
        </p>
        {w.description && <p className="text-xs text-subtle">{w.description}</p>}
      </Td>
      <Td>
        <div className="flex max-w-xs flex-wrap gap-1">
          {w.events.map((e) => (
            <Badge key={e} tone="info" className="text-[11px]">
              {eventLabel(e)}
            </Badge>
          ))}
        </div>
      </Td>
      <Td className="text-[13px]">
        {!w.active ? (
          <Badge tone="neutral">Paused</Badge>
        ) : healthy ? (
          <Badge tone="success">Active</Badge>
        ) : (
          <Badge tone="warning">{w.consecutive_failures} failures</Badge>
        )}
        {last && (
          <p className="mt-1 text-xs whitespace-nowrap text-subtle" title={last.error ?? undefined}>
            Last: {last.status}
            {last.response_status ? ` (${last.response_status})` : ""} · {timeAgo(last.at)}
          </p>
        )}
      </Td>
      {manage && (
        <Td className="text-right whitespace-nowrap">
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" loading={test.isPending} onClick={() => test.mutate()}>
              {!test.isPending && <Send className="size-3.5" aria-hidden />} Test
            </Button>
            <Button size="sm" variant="ghost" className="text-critical-text" onClick={onDelete} aria-label="Remove webhook">
              <Trash2 className="size-3.5" aria-hidden />
            </Button>
          </div>
        </Td>
      )}
    </tr>
  );
}

export function WebhooksCard() {
  const { can } = useSession();
  const manage = can("integrations:manage");
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<IntegrationWebhook | null>(null);
  const hooks = useQuery({
    queryKey: useOrgKey("integrations", "webhooks"),
    queryFn: () => api<IntegrationWebhook[]>("/integrations/webhooks"),
  });

  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader
          title="Webhooks"
          description="Push high-risk assessments, alerts and investigation updates into your own case tools."
          action={
            manage && (
              <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
                <Plus className="size-4" aria-hidden /> Add webhook
              </Button>
            )
          }
        />
      </div>
      {hooks.isPending ? (
        <div className="space-y-2 p-5 pt-0">
          <Skeleton className="h-10" />
        </div>
      ) : hooks.isError ? (
        <div className="p-5 pt-0">
          <ErrorBlock error={hooks.error} />
        </div>
      ) : !hooks.data.length ? (
        <EmptyState
          icon={<WebhookIcon className="size-5" />}
          title="No webhooks"
          description="Add an endpoint to receive events as they happen instead of polling."
        />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Endpoint</Th>
              <Th>Events</Th>
              <Th>Status</Th>
              {manage && (
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              )}
            </tr>
          </thead>
          <tbody>
            {hooks.data.map((w) => (
              <WebhookRow key={w.id} w={w} manage={manage} onDelete={() => setDeleting(w)} />
            ))}
          </tbody>
        </Table>
      )}
      <p className="border-t border-border px-5 py-3 text-xs text-subtle">
        Each delivery carries <code className="font-mono">X-FFD-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>, an
        HMAC-SHA256 of <code className="font-mono">&quot;t.raw body&quot;</code> with the webhook secret, plus{" "}
        <code className="font-mono">X-FFD-Event</code> and <code className="font-mono">X-FFD-Delivery</code>.
      </p>
      {adding && <AddWebhookDialog onClose={() => setAdding(false)} />}
      {deleting && <DeleteWebhookDialog w={deleting} onClose={() => setDeleting(null)} />}
    </Card>
  );
}

// --- Errors and usage ------------------------------------------------------------------------

export function ErrorsCard() {
  const errors = useQuery({
    queryKey: useOrgKey("integrations", "errors"),
    queryFn: () => api<IngestionErrorRow[]>("/integrations/errors", { query: { limit: 100 } }),
  });
  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader title="Ingestion errors" description="Requests we rejected, newest first (up to 100)." />
      </div>
      {errors.isPending ? (
        <div className="space-y-2 p-5 pt-0">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : errors.isError ? (
        <div className="p-5 pt-0">
          <ErrorBlock error={errors.error} />
        </div>
      ) : !errors.data.length ? (
        <EmptyState
          icon={<CircleCheck className="size-5" />}
          title="No ingestion errors"
          description="Rejected requests (bad payloads, unknown references and so on) will be listed here."
        />
      ) : (
        <div className="max-h-[28rem] overflow-y-auto">
          <Table>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Endpoint</Th>
                <Th>Error</Th>
                <Th>Reference</Th>
              </tr>
            </thead>
            <tbody>
              {errors.data.map((e) => (
                <tr key={e.id}>
                  <Td className="text-[13px] whitespace-nowrap text-muted">{formatDateTime(e.at)}</Td>
                  <Td className="font-mono text-xs whitespace-nowrap">{e.endpoint}</Td>
                  <Td>
                    <Badge tone="critical" className="font-mono">
                      {e.code}
                    </Badge>
                    <p className="mt-1 max-w-md text-[13px] text-muted">{e.message}</p>
                  </Td>
                  <Td className="font-mono text-xs break-all text-muted">{e.reference ?? "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </Card>
  );
}

export function UsageCard() {
  const usage = useQuery({
    queryKey: useOrgKey("integrations", "usage"),
    queryFn: () => api<Usage>("/integrations/usage", { query: { days: 30 } }),
  });

  const perDay = useMemo(() => {
    const map = new Map<string, { total: number; endpoints: Record<string, number> }>();
    for (const row of usage.data?.daily ?? []) {
      const entry = map.get(row.day) ?? { total: 0, endpoints: {} };
      entry.total += row.quantity;
      entry.endpoints[row.endpoint] = (entry.endpoints[row.endpoint] ?? 0) + row.quantity;
      map.set(row.day, entry);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [usage.data]);

  if (usage.isPending) return <Skeleton className="h-64" />;
  if (usage.isError)
    return (
      <Card>
        <CardHeader title="Usage" />
        <ErrorBlock error={usage.error} />
      </Card>
    );

  const u = usage.data;
  const limit = u.monthly_assessments;
  const pct = limit ? Math.min(100, Math.round((u.assessments_this_month / limit) * 100)) : 0;
  const max = Math.max(1, ...perDay.map(([, e]) => e.total));
  const total = perDay.reduce((s, [, e]) => s + e.total, 0);

  return (
    <Card padded={false}>
      <div className="space-y-4 p-5">
        <CardHeader title="Usage" description={`${n(total)} metered API calls in the last 30 days.`} />
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[13px] text-muted">Assessments this month</p>
            <p className="text-sm text-fg tabular-nums">
              <span className="font-semibold">{n(u.assessments_this_month)}</span>
              <span className="text-muted"> / {limit === null ? "Unlimited" : n(limit)}</span>
            </p>
          </div>
          {limit !== null && (
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2"
              role="progressbar"
              aria-label="Monthly assessments used"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <div
                className={cn("h-full rounded-full", pct >= 90 ? "bg-critical" : pct >= 75 ? "bg-warning" : "bg-primary")}
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </div>
      </div>
      {perDay.length ? (
        <div className="max-h-[22rem] overflow-y-auto">
          <Table>
            <thead>
              <tr>
                <Th>Day</Th>
                <Th>Endpoints</Th>
                <Th className="text-right">Calls</Th>
              </tr>
            </thead>
            <tbody>
              {perDay.map(([day, entry]) => (
                <tr key={day}>
                  <Td className="text-[13px] whitespace-nowrap text-fg">{formatDate(day)}</Td>
                  <Td>
                    <div className="mb-1 h-1.5 rounded-full bg-surface-2">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${(entry.total / max) * 100}%` }} />
                    </div>
                    <div className="text-xs text-muted">
                      {Object.entries(entry.endpoints)
                        .sort((a, b) => b[1] - a[1])
                        .map(([ep, q]) => (
                          <span key={ep} className="mr-3 inline-block font-mono">
                            {ep} <span className="text-subtle">×{n(q)}</span>
                          </span>
                        ))}
                    </div>
                  </Td>
                  <Td className="text-right text-sm font-medium tabular-nums">{n(entry.total)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <p className="border-t border-border px-5 py-4 text-sm text-muted">No API calls in the last 30 days.</p>
      )}
    </Card>
  );
}

// --- Integration guide -----------------------------------------------------------------------

const ENDPOINTS: { method: string; path: string; what: string }[] = [
  { method: "POST", path: "/api/v1/transactions/assess", what: "Real-time risk assessment before you complete a payment." },
  { method: "POST", path: "/api/v1/transactions/events", what: "Batch or after-the-fact transactions and status updates (up to 1,000)." },
  { method: "POST", path: "/api/v1/accounts/events", what: "Logins, PIN or password resets, SIM swaps, contact changes, new devices." },
  { method: "POST", path: "/api/v1/beneficiaries/events", what: "Recipients added or changed." },
  { method: "POST", path: "/api/v1/transactions/{transaction_ref}/feedback", what: "Your final decision, status and fraud outcome." },
  { method: "GET", path: "/api/v1/integration/ping", what: "Check your key, signature and IP allow-list." },
];

const GUIDE_TABS = ["curl", "python", "node"] as const;

export function GuideCard() {
  const origin = useOrigin();
  const [lang, setLang] = useState<(typeof GUIDE_TABS)[number]>("curl");

  const body = `{"transaction_ref":"TX-20261127-0001","account_ref":"ACC-10023","beneficiary_ref":"0244000000","amount":"1250.00","currency":"GHS","channel":"mobile_money","transaction_type":"wallet_transfer","timestamp":"2026-11-27T18:00:00Z"}`;

  const curl = `BODY='${body}'
TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" \\
  | openssl dgst -sha256 -hmac "$FFD_SIGNING_SECRET" -hex | sed 's/^.* //')

curl -X POST "${origin}/api/v1/transactions/assess" \\
  -H "Authorization: Bearer $FFD_API_KEY" \\
  -H "X-FFD-Timestamp: $TS" \\
  -H "X-FFD-Signature: $SIG" \\
  -H "Content-Type: application/json" \\
  --data "$BODY"`;

  const python = `import hashlib, hmac, json, os, time
import requests

def assess(payload: dict) -> dict:
    body = json.dumps(payload, separators=(",", ":")).encode()
    ts = str(int(time.time()))
    sig = hmac.new(
        os.environ["FFD_SIGNING_SECRET"].encode(),
        ts.encode() + b"." + body,
        hashlib.sha256,
    ).hexdigest()
    resp = requests.post(
        "${origin}/api/v1/transactions/assess",
        data=body,  # send exactly the bytes you signed
        headers={
            "Authorization": "Bearer " + os.environ["FFD_API_KEY"],
            "X-FFD-Timestamp": ts,
            "X-FFD-Signature": sig,
            "Content-Type": "application/json",
        },
        timeout=2,
    )
    resp.raise_for_status()
    return resp.json()`;

  const node = `import crypto from "node:crypto";

export async function assess(payload) {
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto
    .createHmac("sha256", process.env.FFD_SIGNING_SECRET)
    .update(ts + "." + body)
    .digest("hex");
  const res = await fetch("${origin}/api/v1/transactions/assess", {
    method: "POST",
    body, // send exactly the string you signed
    headers: {
      Authorization: "Bearer " + process.env.FFD_API_KEY,
      "X-FFD-Timestamp": ts,
      "X-FFD-Signature": sig,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) throw new Error("Assessment failed: " + res.status);
  return res.json();
}`;

  const code = { curl, python, node }[lang];

  return (
    <Card className="space-y-5">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Activity className="size-4 text-muted" aria-hidden /> Integration guide
          </span>
        }
        description="Everything your engineers need to connect a core banking system, card switch or mobile money platform."
      />

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-fg">Endpoints</h3>
        <ul className="divide-y divide-border rounded-[var(--radius-control)] border border-border">
          {ENDPOINTS.map((e) => (
            <li key={e.path} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-baseline sm:gap-3">
              <span className="flex min-w-0 items-baseline gap-2">
                <Badge tone={e.method === "GET" ? "success" : "primary"} className="font-mono">
                  {e.method}
                </Badge>
                <code className="font-mono text-[13px] break-all text-fg">{e.path}</code>
              </span>
              <span className="text-[13px] text-muted sm:ml-auto sm:text-right">{e.what}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-fg">Signing every request</h3>
        <ol className="list-inside list-decimal space-y-1 text-[13px] text-muted">
          <li>
            Send your key as <code className="font-mono text-fg">Authorization: Bearer ffk_…</code>
          </li>
          <li>
            Put the current Unix time in seconds in <code className="font-mono text-fg">X-FFD-Timestamp</code>.
          </li>
          <li>
            Compute a hex HMAC-SHA256 of <code className="font-mono text-fg">&quot;{"{timestamp}"}.{"{raw body}"}&quot;</code>{" "}
            using the signing secret (<code className="font-mono text-fg">ffs_…</code>). For GET requests the body is empty.
          </li>
          <li>
            Send it as <code className="font-mono text-fg">X-FFD-Signature</code>. Timestamps more than 300 seconds
            from our clock are rejected, and each signature can be used once, so retries need a fresh timestamp and
            signature.
          </li>
        </ol>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-fg">Example</h3>
          <div role="tablist" aria-label="Example language" className="flex gap-1 rounded-[var(--radius-control)] bg-surface-2 p-0.5">
            {GUIDE_TABS.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={lang === t}
                onClick={() => setLang(t)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium",
                  lang === t ? "bg-surface text-fg shadow-sm" : "text-muted hover:text-fg",
                )}
              >
                {t === "curl" ? "curl" : t === "python" ? "Python" : "Node.js"}
              </button>
            ))}
          </div>
        </div>
        <CodeBlock code={code} label={lang === "curl" ? "Shell" : lang === "python" ? "Python" : "Node.js"} />
      </section>

      <div className="grid gap-3 md:grid-cols-2">
        <Callout tone="info" title="Idempotent on transaction_ref">
          Sending the same <code className="font-mono">transaction_ref</code> again returns the original assessment
          instead of scoring twice, so it is safe to retry after a timeout.
        </Callout>
        <Callout tone="warning" title="The response is a recommendation">
          <code className="font-mono">recommended_action</code> (allow, review or hold) is advice. Your own payment
          system makes the final decision; report it back with the feedback endpoint so the models learn.
        </Callout>
      </div>
    </Card>
  );
}
