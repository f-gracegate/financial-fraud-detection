// Plain-language labels. People should never have to decode internal identifiers.

export const INDUSTRIES = [
  { value: "financial_services", label: "Financial services" },
  { value: "banking", label: "Banking" },
  { value: "mobile_money", label: "Mobile money" },
  { value: "fintech", label: "Fintech" },
  { value: "insurance", label: "Insurance" },
  { value: "ecommerce", label: "Ecommerce" },
  { value: "other", label: "Other" },
];

export const INSTITUTION_TYPES = [
  { value: "bank", label: "Commercial bank" },
  { value: "rural_bank", label: "Rural or community bank" },
  { value: "savings_and_loans", label: "Savings and loans" },
  { value: "microfinance", label: "Microfinance institution" },
  { value: "psp", label: "Payment service provider" },
  { value: "emi", label: "Electronic money issuer" },
  { value: "mobile_money", label: "Mobile money operator" },
  { value: "fintech_lender", label: "Digital lender" },
  { value: "ecommerce", label: "Ecommerce / marketplace" },
  { value: "insurance", label: "Insurance" },
  { value: "other", label: "Other" },
];

export const SIZES = ["1-10", "11-50", "51-200", "201-500", "500+"];

export type Tone = "neutral" | "info" | "success" | "warning" | "high" | "critical" | "primary";

// --- Risk ------------------------------------------------------------------------------------

export const RISK_LEVELS: Record<string, { label: string; tone: Tone }> = {
  critical: { label: "Critical", tone: "critical" },
  high: { label: "High", tone: "high" },
  medium: { label: "Medium", tone: "warning" },
  guarded: { label: "Guarded", tone: "info" },
  low: { label: "Low", tone: "success" },
};
export const riskTone = (l: string | null | undefined): Tone => (l && RISK_LEVELS[l]?.tone) || "neutral";
export const riskLabel = (l: string | null | undefined) => (l && RISK_LEVELS[l]?.label) || "Not assessed";

export const ACTIONS: Record<string, { label: string; tone: Tone }> = {
  allow: { label: "Allow", tone: "success" },
  review: { label: "Review", tone: "warning" },
  hold: { label: "Hold", tone: "critical" },
};

export const CONFIDENCE: Record<string, string> = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
};

export const SEVERITY_TONE: Record<string, Tone> = {
  critical: "critical",
  high: "high",
  medium: "warning",
  low: "info",
  info: "neutral",
};

export const TYPOLOGIES: Record<string, string> = {
  account_takeover: "Account takeover",
  mule: "Mule-account indicators",
  amount: "Unusual amount",
  velocity: "Velocity and frequency",
  beneficiary: "Beneficiary risk",
  momo: "Mobile money fraud",
  intel: "Confirmed fraud link",
  custom: "Institution rule",
};
export const typologyLabel = (t: string | null | undefined) =>
  (t && TYPOLOGIES[t]) || (t ? t.replaceAll("_", " ") : "—");

export const CHANNELS: Record<string, string> = {
  mobile_money: "Mobile money",
  bank_transfer: "Bank transfer",
  card: "Card",
  ussd: "USSD",
  internet_banking: "Internet banking",
  agent: "Agent",
  pos: "POS",
  other: "Other",
};

export const TRANSACTION_TYPES: Record<string, string> = {
  wallet_transfer: "Wallet transfer",
  cash_out: "Cash-out",
  cash_in: "Cash-in",
  bill_payment: "Bill payment",
  merchant_payment: "Merchant payment",
  bank_transfer: "Bank transfer",
  airtime: "Airtime",
  loan_disbursement: "Loan disbursement",
  reversal: "Reversal",
  other: "Other",
};

export const ALERT_STATUS: Record<string, { label: string; tone: Tone }> = {
  new: { label: "New", tone: "warning" },
  assigned: { label: "Assigned", tone: "info" },
  investigating: { label: "Investigating", tone: "info" },
  escalated: { label: "Escalated", tone: "high" },
  closed: { label: "Closed", tone: "neutral" },
};

export const DISPOSITIONS = [
  { value: "confirmed_fraud", label: "Confirmed fraud" },
  { value: "false_positive", label: "False positive" },
  { value: "legitimate_unusual", label: "Legitimate but unusual" },
  { value: "insufficient_evidence", label: "Insufficient evidence" },
  { value: "duplicate", label: "Duplicate" },
];

export const CASE_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "warning" },
  investigating: { label: "Investigating", tone: "info" },
  escalated: { label: "Awaiting approval", tone: "high" },
  closed: { label: "Closed", tone: "neutral" },
};

export const CASE_OUTCOMES = [
  { value: "confirmed_fraud", label: "Confirmed fraud" },
  { value: "false_positive", label: "False positive" },
  { value: "legitimate", label: "Legitimate" },
  { value: "inconclusive", label: "Inconclusive" },
];

export const SEVERITIES = [
  { value: "critical", label: "Critical" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

export const WEBHOOK_EVENTS: { value: string; label: string }[] = [
  { value: "assessment.high_risk", label: "High or critical assessment" },
  { value: "alert.created", label: "Alert raised" },
  { value: "alert.updated", label: "Alert updated" },
  { value: "case.created", label: "Investigation opened" },
  { value: "case.closed", label: "Investigation closed" },
];

// --- Audit -----------------------------------------------------------------------------------

export const AUDIT_ACTIONS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.login_failed": "Failed sign-in attempt",
  "auth.mfa_failed": "Failed MFA code",
  "auth.logout": "Signed out",
  "auth.refresh_reuse_detected": "Session ended: token reuse detected",
  "user.registered": "Account created",
  "user.seeded": "Administrator account created",
  "user.password_changed": "Password changed",
  "user.password_reset_requested": "Password reset requested",
  "user.password_reset": "Password reset",
  "user.mfa_enabled": "MFA turned on",
  "user.mfa_disabled": "MFA turned off",
  "user.data_exported": "Personal data exported",
  "user.account_deleted": "Account deleted",
  "organisation.created": "Organisation created",
  "organisation.updated": "Organisation settings changed",
  "member.invited": "Member invited",
  "member.invitation_revoked": "Invitation revoked",
  "member.joined": "Member joined",
  "member.updated": "Member updated",
  "member.removed": "Member removed",
  "department.created": "Department created",
  "department.deleted": "Department deleted",
  "case.created": "Investigation opened",
  "case.updated": "Investigation updated",
  "case.escalated": "Investigation escalated",
  "case.closed": "Investigation closed",
  "case.evidence_added": "Evidence added",
  "case.evidence_downloaded": "Evidence downloaded",
  "alert.updated": "Alert updated",
  "alert.merged": "Alerts merged",
  "transaction.viewed": "Transaction viewed",
  "account.watch_changed": "Account watch changed",
  "watchlist.updated": "Watchlist updated",
  "rule.drafted": "Rule change drafted",
  "rule.submitted": "Rule change submitted",
  "rule.approved": "Rule change approved",
  "rule.rejected": "Rule change rejected",
  "rule.retired": "Rule retired",
  "policy.changed": "Risk policy changed",
  "sandbox.generated": "Synthetic data generated",
  "api_key.created": "Integration key created",
  "api_key.updated": "Integration key updated",
  "api_key.signing_rotated": "Signing secret rotated",
  "api_key.revoked": "Integration key revoked",
  "webhook.created": "Webhook added",
  "webhook.deleted": "Webhook removed",
  "billing.checkout_started": "Checkout started",
  "billing.payment_succeeded": "Payment received",
  "user.push_device_registered": "Phone registered for notifications",
  "user.push_device_removed": "Phone removed from notifications",
};

export const auditLabel = (a: string) => AUDIT_ACTIONS[a] ?? a;
