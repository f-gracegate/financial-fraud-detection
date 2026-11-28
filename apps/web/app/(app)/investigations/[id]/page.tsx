"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowUpCircle,
  BadgeCheck,
  CircleCheck,
  CircleDot,
  Download,
  FileUp,
  FolderPlus,
  MessageSquareText,
  Paperclip,
  Pencil,
  Phone,
  RefreshCw,
  ShieldAlert,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { use, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "@/components/dialog";
import {
  AlertStatusBadge,
  CaseStatusBadge,
  EVIDENCE_ACCEPT,
  EVIDENCE_MAX_BYTES,
  EVIDENCE_TYPES,
  Gate,
  InlineError,
  MemberSelect,
  NoAccess,
  PRIORITIES,
  PriorityBadge,
  RiskBadge,
  formatBytes,
  formatMoney,
  humanize,
  type Case,
  type CaseDetail,
  type CaseEvent,
} from "@/components/investigation-ui";
import { useToast } from "@/components/providers";
import { useOrgKey, useSession } from "@/components/session";
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  StatCard,
  Table,
  Td,
  Textarea,
  Th,
  cn,
} from "@/components/ui";
import { api, downloadFile, errorMessage } from "@/lib/api";
import { formatDateTime, timeAgo } from "@/lib/format";
import { CASE_OUTCOMES, CHANNELS, typologyLabel } from "@/lib/labels";

const outcomeLabel = (v: string | null) => CASE_OUTCOMES.find((o) => o.value === v)?.label ?? humanize(v);

const EVENT_ICON: Record<string, typeof CircleDot> = {
  created: FolderPlus,
  note: MessageSquareText,
  communication: Phone,
  status: RefreshCw,
  assigned: UserRound,
  escalated: ArrowUpCircle,
  evidence: Paperclip,
};

function useCaseInvalidate() {
  const queryClient = useQueryClient();
  const orgKey = useOrgKey();
  return () => {
    queryClient.invalidateQueries({ queryKey: [...orgKey, "cases"] });
    queryClient.invalidateQueries({ queryKey: [...orgKey, "alerts"] });
    queryClient.invalidateQueries({ queryKey: [...orgKey, "watchlist"] });
  };
}

/** Who may close this case, and why not. */
function closeBlocker(c: Case, perms: { manage: boolean; approve: boolean }, meId: string): string | null {
  if (c.status === "closed") return "This case is already closed.";
  if (!perms.manage) return "Your role can't close investigations (needs case management).";
  if (c.approval_required) {
    if (!perms.approve) return "An escalated case must be closed by a senior investigator (needs case approval).";
    if (c.assignee_id === meId) return "Someone other than the assigned investigator must approve this outcome.";
  }
  return null;
}

// --- Approval banner ---------------------------------------------------------------------------

function ApprovalState({ c, canApprove, isAssignee }: { c: CaseDetail; canApprove: boolean; isAssignee: boolean }) {
  if (c.status === "closed") {
    return (
      <Callout
        tone={c.outcome === "confirmed_fraud" ? "critical" : "neutral"}
        icon={<CircleCheck className="size-4" />}
        title={`Closed as ${outcomeLabel(c.outcome)}`}
      >
        {c.closed_at && <>Closed {formatDateTime(c.closed_at)}. </>}
        {c.approval_required &&
          (c.approved_by ? (
            <span className="inline-flex items-center gap-1 font-medium">
              <BadgeCheck className="size-4" aria-hidden /> Outcome approved by {c.approved_by}.
            </span>
          ) : (
            "Approval was required for this outcome."
          ))}
      </Callout>
    );
  }
  if (!c.approval_required) return null;
  return (
    <Callout tone="high" icon={<ShieldAlert className="size-4" />} title="Awaiting approval by a senior investigator">
      This case was escalated. It can only be closed by someone with approval rights who is not the assigned
      investigator{c.assignee ? ` (${c.assignee})` : ""}.{" "}
      {canApprove && !isAssignee
        ? "You can approve the outcome by closing the case."
        : isAssignee
          ? "As the assigned investigator, you can't approve your own case."
          : "Your role can't approve outcomes."}
    </Callout>
  );
}

// --- Dialogs -----------------------------------------------------------------------------------

function EditDialog({ c, onClose }: { c: CaseDetail; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useCaseInvalidate();
  const [title, setTitle] = useState(c.title);
  const [summary, setSummary] = useState(c.summary);
  const [priority, setPriority] = useState(c.priority);
  const ok = title.trim().length >= 3;

  const save = useMutation({
    mutationFn: () =>
      api<Case>(`/cases/${c.id}`, {
        method: "PATCH",
        body: { title: title.trim(), summary: summary.trim(), priority },
      }),
    onSuccess: () => {
      invalidate();
      toast("success", "Case details saved.");
      onClose();
    },
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title="Edit case details"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="edit-case" loading={save.isPending} disabled={!ok}>
            Save
          </Button>
        </>
      }
    >
      <form
        id="edit-case"
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (ok) save.mutate();
        }}
      >
        <Field label="Title" htmlFor="edit-title">
          <Input id="edit-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Summary" htmlFor="edit-summary" optional>
          <Textarea id="edit-summary" value={summary} rows={5} maxLength={10000} onChange={(e) => setSummary(e.target.value)} />
        </Field>
        <Field label="Priority" htmlFor="edit-priority">
          <Select id="edit-priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
            {PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
        <InlineError error={save.error} />
      </form>
    </Dialog>
  );
}

function EscalateDialog({ c, onClose }: { c: CaseDetail; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useCaseInvalidate();
  const [reason, setReason] = useState("");
  const [to, setTo] = useState("");
  const ok = reason.trim().length >= 5;

  const escalate = useMutation({
    mutationFn: () =>
      api<Case>(`/cases/${c.id}/escalate`, {
        method: "POST",
        body: { reason: reason.trim(), to_user_id: to || null },
      }),
    onSuccess: () => {
      invalidate();
      toast("success", "Case escalated for senior approval.");
      onClose();
    },
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Escalate ${c.case_number}`}
      description="A senior investigator who is not the assignee will need to approve the closing outcome."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="escalate-case" loading={escalate.isPending} disabled={!ok}>
            <ArrowUpCircle className="size-4" aria-hidden />
            Escalate
          </Button>
        </>
      }
    >
      <form
        id="escalate-case"
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (ok) escalate.mutate();
        }}
      >
        <Field label="Reason" htmlFor="escalate-reason" hint="At least 5 characters.">
          <Textarea
            id="escalate-reason"
            value={reason}
            rows={3}
            maxLength={2000}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Losses above GH₵50,000; needs sign-off before reporting."
          />
        </Field>
        <Field label="Send to" htmlFor="escalate-to" hint="Leave as everyone to notify all senior investigators.">
          <MemberSelect
            id="escalate-to"
            value={to}
            onChange={setTo}
            permission="cases:approve"
            emptyLabel="Every senior investigator"
          />
        </Field>
        <InlineError error={escalate.error} />
      </form>
    </Dialog>
  );
}

function CloseDialog({ c, onClose }: { c: CaseDetail; onClose: () => void }) {
  const toast = useToast();
  const invalidate = useCaseInvalidate();
  const [outcome, setOutcome] = useState("");
  const [summary, setSummary] = useState("");
  const [confirmed, setConfirmed] = useState("0");
  const [prevented, setPrevented] = useState("0");
  const [watchlist, setWatchlist] = useState(true);

  const num = (v: string) => (v.trim() === "" ? 0 : Number(v));
  const lossOk = (v: string) => Number.isFinite(num(v)) && num(v) >= 0;
  const valid = !!outcome && summary.trim().length >= 10 && lossOk(confirmed) && lossOk(prevented);

  const close = useMutation({
    mutationFn: () =>
      api<Case>(`/cases/${c.id}/close`, {
        method: "POST",
        body: {
          outcome,
          summary: summary.trim(),
          confirmed_loss: num(confirmed),
          prevented_loss: num(prevented),
          add_to_watchlist: outcome === "confirmed_fraud" && watchlist,
        },
      }),
    onSuccess: () => {
      invalidate();
      toast("success", `${c.case_number} closed as ${outcomeLabel(outcome).toLowerCase()}.`);
      onClose();
    },
  });

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={c.approval_required ? `Approve and close ${c.case_number}` : `Close ${c.case_number}`}
      description={
        c.approval_required
          ? "You are approving this outcome as a senior investigator. Your name is recorded as the approver."
          : "Record the outcome and losses. Linked alerts are closed with a matching disposition."
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="close-case" loading={close.isPending} disabled={!valid}>
            {c.approval_required ? "Approve and close" : "Close case"}
          </Button>
        </>
      }
    >
      <form
        id="close-case"
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (valid) close.mutate();
        }}
      >
        <Field label="Outcome" htmlFor="close-outcome">
          <Select id="close-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">Choose an outcome</option>
            {CASE_OUTCOMES.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Closing summary"
          htmlFor="close-summary"
          hint={`At least 10 characters (${summary.trim().length}/10).`}
        >
          <Textarea
            id="close-summary"
            value={summary}
            rows={4}
            maxLength={10000}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="What happened, what you found and what was done."
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Confirmed loss (GH₵)"
            htmlFor="close-confirmed"
            hint="Money that actually left and was not recovered."
            error={lossOk(confirmed) ? undefined : "Enter zero or a positive amount."}
          >
            <Input
              id="close-confirmed"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={confirmed}
              onChange={(e) => setConfirmed(e.target.value)}
              invalid={!lossOk(confirmed)}
            />
          </Field>
          <Field
            label="Prevented loss (GH₵)"
            htmlFor="close-prevented"
            hint="Money stopped, held or recovered."
            error={lossOk(prevented) ? undefined : "Enter zero or a positive amount."}
          >
            <Input
              id="close-prevented"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={prevented}
              onChange={(e) => setPrevented(e.target.value)}
              invalid={!lossOk(prevented)}
            />
          </Field>
        </div>
        <p className="text-xs text-subtle">Value at risk on this case: {formatMoney(c.value_at_risk)}.</p>
        {outcome === "confirmed_fraud" && (
          <label className="flex items-start gap-2.5 text-sm text-fg">
            <input
              type="checkbox"
              checked={watchlist}
              onChange={(e) => setWatchlist(e.target.checked)}
              className="mt-0.5 accent-[var(--color-primary)]"
            />
            <span>
              Add receiving beneficiaries to the watchlist
              <span className="block text-xs text-muted">
                Future payments to them score higher. This never freezes accounts or reverses payments.
              </span>
            </span>
          </label>
        )}
        <InlineError error={close.error} />
      </form>
    </Dialog>
  );
}

// --- Side cards --------------------------------------------------------------------------------

function ManageCard({ c }: { c: CaseDetail }) {
  const { can, me } = useSession();
  const toast = useToast();
  const invalidate = useCaseInvalidate();
  const canManage = can("cases:manage");
  const canApprove = can("cases:approve");
  const closed = c.status === "closed";
  const [dialog, setDialog] = useState<"escalate" | "close" | null>(null);

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<Case>(`/cases/${c.id}`, { method: "PATCH", body }),
    onSuccess: (updated, body) => {
      invalidate();
      toast(
        "success",
        "assignee_id" in body
          ? updated.assignee
            ? `Reassigned to ${updated.assignee}.`
            : "Case unassigned."
          : "Status updated.",
      );
    },
  });

  const manageReason = closed
    ? "Closed cases can't be changed."
    : !canManage
      ? "Your role can't change investigations (needs case management)."
      : null;
  const escalateReason =
    manageReason ?? (c.status === "escalated" ? "This case is already awaiting approval." : null);
  const closeReason = closeBlocker(c, { manage: canManage, approve: canApprove }, me.user.id);
  const statusEditable = c.status === "open" || c.status === "investigating";

  return (
    <Card>
      <CardHeader title="Case management" />
      <div className="space-y-4">
        <Field label="Investigator" htmlFor="case-assignee">
          <Gate reason={manageReason} className="w-full">
            <MemberSelect
              id="case-assignee"
              value={c.assignee_id ?? ""}
              currentName={c.assignee}
              permission="cases:manage"
              disabled={!!manageReason || patch.isPending}
              onChange={(v) => patch.mutate({ assignee_id: v || null })}
            />
          </Gate>
        </Field>
        {statusEditable && (
          <Field label="Status" htmlFor="case-status">
            <Gate reason={manageReason} className="w-full">
              <Select
                id="case-status"
                value={c.status}
                disabled={!!manageReason || patch.isPending}
                onChange={(e) => patch.mutate({ status: e.target.value })}
              >
                <option value="open">Open</option>
                <option value="investigating">Investigating</option>
              </Select>
            </Gate>
          </Field>
        )}
        <InlineError error={patch.error} />

        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <Gate reason={escalateReason} className="w-full">
            <Button variant="secondary" className="w-full" disabled={!!escalateReason} onClick={() => setDialog("escalate")}>
              <ArrowUpCircle className="size-4" aria-hidden />
              Escalate for approval
            </Button>
          </Gate>
          <Gate reason={closeReason} className="w-full">
            <Button className="w-full" disabled={!!closeReason} onClick={() => setDialog("close")}>
              <CircleCheck className="size-4" aria-hidden />
              {c.approval_required ? "Approve and close" : "Close case"}
            </Button>
          </Gate>
          {closeReason && !closed && <p className="text-xs text-muted">{closeReason}</p>}
        </div>
      </div>

      {dialog === "escalate" && <EscalateDialog c={c} onClose={() => setDialog(null)} />}
      {dialog === "close" && <CloseDialog c={c} onClose={() => setDialog(null)} />}
    </Card>
  );
}

function DetailsCard({ c }: { c: CaseDetail }) {
  const rows: [string, ReactNode][] = [
    ["Investigator", c.assignee ?? "Unassigned"],
    ["Opened by", c.created_by ?? "—"],
    ["Opened", formatDateTime(c.created_at)],
    ["Last updated", timeAgo(c.updated_at)],
    ["Approval", c.approval_required ? (c.approved_by ? `Approved by ${c.approved_by}` : "Required") : "Not required"],
  ];
  return (
    <Card>
      <CardHeader title="Details" />
      <dl className="space-y-2 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-muted">{k}</dt>
            <dd className="text-right text-fg">{v}</dd>
          </div>
        ))}
      </dl>
      {c.accounts.length > 0 && (
        <div className="mt-4 border-t border-border pt-4">
          <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Accounts</h3>
          <ul className="space-y-2">
            {c.accounts.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2">
                <Link href={`/accounts/${a.id}`} className="font-mono text-[13px] text-primary-text hover:underline">
                  {a.ref_hint}
                </Link>
                <RiskBadge level={a.risk_level} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

// --- Evidence ----------------------------------------------------------------------------------

function EvidenceCard({ c }: { c: CaseDetail }) {
  const { can } = useSession();
  const toast = useToast();
  const invalidate = useCaseInvalidate();
  const input = useRef<HTMLInputElement>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const canUpload = can("cases:manage");

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return api<{ id: string; filename: string; sha256: string }>(`/cases/${c.id}/evidence`, {
        method: "POST",
        form,
      });
    },
    onSuccess: (ev) => {
      invalidate();
      toast("success", `${ev.filename} attached.`);
    },
  });

  const onPick = (file: File | undefined) => {
    setLocalError(null);
    upload.reset();
    if (!file) return;
    if (file.type && !EVIDENCE_TYPES.includes(file.type)) {
      setLocalError("Attach a PDF, image, CSV, spreadsheet, text or email file.");
      return;
    }
    if (file.size > EVIDENCE_MAX_BYTES) {
      setLocalError("Files can be up to 10 MB.");
      return;
    }
    upload.mutate(file);
  };

  const download = async (id: string, name: string) => {
    setDownloadError(null);
    setDownloading(id);
    try {
      await downloadFile(`/cases/${c.id}/evidence/${id}`, name);
    } catch (err) {
      setDownloadError(err);
    } finally {
      setDownloading(null);
    }
  };

  return (
    <Card padded={false}>
      <div className="p-5 pb-3">
        <CardHeader
          title="Evidence"
          description="Files are fingerprinted with SHA-256 on upload so their integrity can be proven later."
          action={
            <Gate reason={canUpload ? null : "Your role can't add evidence (needs case management)."}>
              <Button
                size="sm"
                variant="secondary"
                disabled={!canUpload}
                loading={upload.isPending}
                onClick={() => input.current?.click()}
              >
                <FileUp className="size-4" aria-hidden />
                Upload
              </Button>
            </Gate>
          }
        />
        <input
          ref={input}
          type="file"
          className="hidden"
          accept={EVIDENCE_ACCEPT}
          onChange={(e) => {
            onPick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <div className="space-y-2">
          {localError && (
            <p className="rounded-[var(--radius-control)] bg-critical-soft px-3 py-2 text-[13px] text-critical-text" role="alert">
              {localError}
            </p>
          )}
          <InlineError error={upload.error} />
          <InlineError error={downloadError} />
        </div>
      </div>
      {c.evidence.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-muted">
          No evidence yet. PDF, PNG, JPEG, CSV, XLSX, plain text and .eml files up to 10 MB.
        </p>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {c.evidence.map((e) => (
            <li key={e.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-fg">{e.filename}</p>
                <p className="text-xs text-muted">
                  {formatBytes(e.size_bytes)} · {e.uploaded_by ?? "Unknown"} · {formatDateTime(e.created_at)}
                </p>
                <p className="mt-1 font-mono text-[11px] break-all text-subtle" title="SHA-256 fingerprint">
                  SHA-256 {e.sha256}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                loading={downloading === e.id}
                onClick={() => download(e.id, e.filename)}
                aria-label={`Download ${e.filename}`}
              >
                <Download className="size-4" aria-hidden />
                Download
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// --- Timeline ----------------------------------------------------------------------------------

function NoteForm({ caseId }: { caseId: string }) {
  const invalidate = useCaseInvalidate();
  const [message, setMessage] = useState("");
  const [kind, setKind] = useState<"note" | "communication">("note");

  const add = useMutation({
    mutationFn: () => api(`/cases/${caseId}/notes`, { method: "POST", body: { message: message.trim(), kind } }),
    onSuccess: () => {
      setMessage("");
      invalidate();
    },
  });

  return (
    <form
      className="space-y-3 border-t border-border pt-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (message.trim()) add.mutate();
      }}
    >
      <Field label="Add to the timeline" htmlFor="case-note" hint="Visible to everyone who can see this case.">
        <Textarea
          id="case-note"
          value={message}
          rows={3}
          maxLength={10000}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="What did you find? Who did you contact? What's next?"
        />
      </Field>
      <InlineError error={add.error} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Select
          aria-label="Entry type"
          value={kind}
          onChange={(e) => setKind(e.target.value as "note" | "communication")}
          className="h-8 w-auto text-[13px]"
        >
          <option value="note">Note</option>
          <option value="communication">Customer or bank contact</option>
        </Select>
        <Button type="submit" size="sm" loading={add.isPending} disabled={!message.trim()}>
          Add entry
        </Button>
      </div>
    </form>
  );
}

function Timeline({ events }: { events: CaseEvent[] }) {
  if (!events.length) return <p className="text-sm text-muted">No activity yet.</p>;
  return (
    <ol className="relative space-y-5">
      {events.map((e, i) => {
        const Icon = EVENT_ICON[e.kind] ?? CircleDot;
        const boxed = e.kind === "note" || e.kind === "communication";
        return (
          <li key={e.id} className="relative flex gap-3">
            {i < events.length - 1 && (
              <span className="absolute top-8 bottom-[-20px] left-[15px] w-px bg-border" aria-hidden />
            )}
            <span
              className={cn(
                "flex size-8 shrink-0 items-center justify-center rounded-full",
                e.kind === "escalated"
                  ? "bg-high-soft text-high-text"
                  : boxed
                    ? "bg-primary-soft text-primary-text"
                    : "bg-surface-2 text-muted",
              )}
            >
              <Icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1 pt-1">
              <p className="text-xs text-subtle">
                <span className="font-medium text-muted">{e.actor ?? "System"}</span>
                {e.kind === "communication" && " · contact"} ·{" "}
                <time dateTime={e.created_at} title={formatDateTime(e.created_at)}>
                  {timeAgo(e.created_at)}
                </time>
              </p>
              {boxed ? (
                <p className="mt-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 py-2 text-sm whitespace-pre-wrap break-words text-fg">
                  {e.message}
                </p>
              ) : (
                <p className="mt-0.5 text-sm break-words text-fg">{e.message}</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// --- Page --------------------------------------------------------------------------------------

export default function CaseWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can, me } = useSession();
  const allowed = can("cases:read");
  const canManage = can("cases:manage");
  const [editing, setEditing] = useState(false);

  const { data: c, isPending, isError, error, refetch } = useQuery({
    queryKey: useOrgKey("cases", "detail", id),
    queryFn: () => api<CaseDetail>(`/cases/${id}`),
    enabled: allowed,
  });

  if (!allowed) return <NoAccess what="investigation cases" />;

  const back = (
    <Link href="/investigations" className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg">
      <ArrowLeft className="size-4" aria-hidden /> All investigations
    </Link>
  );

  if (isPending) {
    return (
      <div className="space-y-6">
        {back}
        <Skeleton className="h-16" />
        <div className="grid gap-4 sm:grid-cols-3">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
        <div className="grid gap-6 lg:grid-cols-3">
          <Skeleton className="h-96 lg:col-span-2" />
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }
  if (isError || !c) {
    return (
      <div>
        {back}
        <Card>
          <EmptyState
            title="We couldn't load this investigation"
            description={errorMessage(error)}
            action={
              <Button variant="secondary" onClick={() => refetch()}>
                Try again
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  const closed = c.status === "closed";
  const editReason = closed
    ? "Closed cases can't be changed."
    : !canManage
      ? "Your role can't change investigations (needs case management)."
      : null;

  return (
    <div className="space-y-6">
      <PageHeader
        back={back}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono text-base font-medium text-subtle">{c.case_number}</span>
            <span className="min-w-0 break-words">{c.title}</span>
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <CaseStatusBadge status={c.status} />
            <PriorityBadge priority={c.priority} />
            {c.typology && <Badge>{c.typology_label ?? typologyLabel(c.typology)}</Badge>}
            <span className="text-xs text-subtle">
              Opened {formatDateTime(c.created_at)}
              {c.created_by ? ` by ${c.created_by}` : ""}
            </span>
          </span>
        }
        actions={
          <Gate reason={editReason}>
            <Button variant="secondary" size="sm" disabled={!!editReason} onClick={() => setEditing(true)}>
              <Pencil className="size-4" aria-hidden />
              Edit details
            </Button>
          </Gate>
        }
      />

      <ApprovalState c={c} canApprove={can("cases:approve")} isAssignee={c.assignee_id === me.user.id} />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Value at risk" value={formatMoney(c.value_at_risk)} hint="Total of linked transactions" tone="warning" />
        <StatCard
          label="Confirmed loss"
          value={closed ? formatMoney(c.confirmed_loss) : "—"}
          hint={closed ? "Lost and not recovered" : "Recorded when the case is closed"}
          tone="critical"
        />
        <StatCard
          label="Prevented loss"
          value={closed ? formatMoney(c.prevented_loss) : "—"}
          hint={closed ? "Stopped, held or recovered" : "Recorded when the case is closed"}
          tone="success"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Summary" />
            {c.summary ? (
              <p className="text-sm whitespace-pre-wrap break-words text-fg">{c.summary}</p>
            ) : (
              <p className="text-sm text-muted">No summary yet.</p>
            )}
          </Card>

          <Card padded={false}>
            <div className="p-5 pb-3">
              <CardHeader title={`Linked alerts (${c.alerts.length})`} />
            </div>
            {c.alerts.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted">No alerts are linked to this case.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Alert</Th>
                    <Th>Risk</Th>
                    <Th className="text-right">Value</Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {c.alerts.map((a) => (
                    <tr key={a.id} className="hover:bg-surface-2/50">
                      <Td>
                        <Link href={`/alerts/${a.id}`} className="font-mono text-[13px] font-medium text-primary-text hover:underline">
                          {a.reference}
                        </Link>
                        <span className="block text-xs text-muted">
                          {a.typology_label ?? typologyLabel(a.typology)} · {a.account.ref_hint}
                        </span>
                      </Td>
                      <Td>
                        <RiskBadge level={a.risk_level} score={a.risk_score} />
                      </Td>
                      <Td className="text-right tabular-nums">{formatMoney(a.amount_at_risk)}</Td>
                      <Td>
                        <AlertStatusBadge status={a.status} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <Card padded={false}>
            <div className="p-5 pb-3">
              <CardHeader title={`Transactions (${c.transactions.length})`} />
            </div>
            {c.transactions.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted">No transactions are linked to this case.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Transaction</Th>
                    <Th className="hidden sm:table-cell">Risk</Th>
                    <Th className="hidden md:table-cell">Beneficiary</Th>
                    <Th className="text-right">Amount</Th>
                    <Th className="hidden lg:table-cell">Outcome</Th>
                  </tr>
                </thead>
                <tbody>
                  {c.transactions.map((t) => (
                    <tr key={t.id} className="hover:bg-surface-2/50">
                      <Td>
                        <Link href={`/transactions/${t.id}`} className="font-mono text-[13px] font-medium text-primary-text hover:underline">
                          {t.transaction_ref}
                        </Link>
                        <span className="block text-xs text-muted">
                          {formatDateTime(t.occurred_at)} · {CHANNELS[t.channel] ?? humanize(t.channel)}
                        </span>
                      </Td>
                      <Td className="hidden sm:table-cell">
                        <RiskBadge level={t.risk_level} score={t.risk_score} />
                      </Td>
                      <Td className="hidden font-mono text-[13px] md:table-cell">
                        {t.beneficiary ? t.beneficiary.ref_hint : "—"}
                      </Td>
                      <Td className="text-right tabular-nums">{formatMoney(t.amount, t.currency)}</Td>
                      <Td className="hidden lg:table-cell">
                        {t.outcome ? (
                          <Badge tone={t.outcome === "confirmed_fraud" ? "critical" : "neutral"}>{humanize(t.outcome)}</Badge>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <EvidenceCard c={c} />

          <Card>
            <CardHeader title="Timeline" description="Notes, contacts and every change to this case." />
            <Timeline events={c.timeline} />
            {canManage ? (
              <div className="mt-5">
                <NoteForm caseId={c.id} />
              </div>
            ) : (
              <p className="mt-5 border-t border-border pt-4 text-xs text-muted">
                Your role can&apos;t add notes (needs case management).
              </p>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <ManageCard c={c} />
          <DetailsCard c={c} />
        </div>
      </div>

      {editing && <EditDialog c={c} onClose={() => setEditing(false)} />}
    </div>
  );
}
