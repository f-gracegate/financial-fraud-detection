import type { Metadata } from "next";
import Link from "next/link";
import { PoweredBy, ProductMark } from "@/components/powered-by";

export const metadata: Metadata = { title: "Terms of Service" };

export default function Page() {
  return (
    <div className="mx-auto max-w-2xl px-5 py-10">
      <Link href="/login">
        <ProductMark />
      </Link>
      <h1 className="mt-10 text-2xl font-semibold tracking-tight">Terms of Service</h1>
      <p className="mt-1 text-sm text-muted">The rules for using the platform.</p>
      <div className="mt-6 rounded-[var(--radius-control)] border border-warning/30 bg-warning-soft p-4 text-sm text-warning-text">
        Pilot version. The full terms and data-processing agreement will be published after legal
        review and before commercial launch.
      </div>
      <ul className="mt-6 list-disc space-y-3 pl-5 text-sm leading-relaxed">
        <li>The platform gives fraud-risk recommendations (allow, review or hold), not decisions. Your institution decides whether to approve, hold or reverse a transaction, and remains responsible for its customers, its regulatory obligations and any customer communication.</li>
        <li>Scores reflect the data you send and the rules you configure at the time. Fraud may still pass with a low score, and legitimate activity may be flagged. Calibrate the risk policy during a pilot before enabling automatic holds.</li>
        <li>Send only the data needed for fraud detection, use pseudonymous customer references where possible, and make sure you have a lawful basis (including under the Data Protection Act, 2012 (Act 843)) to share it with us.</li>
        <li>Telecom signals such as SIM-swap events may only be sent if they come from an authorised source under a valid agreement.</li>
        <li>Inferred relationships between accounts (shared devices or beneficiaries) are investigative leads, not proof. Don&apos;t take adverse action against a customer on an inferred link alone.</li>
        <li>Keep integration keys and signing secrets in a secrets manager, restrict them by IP where you can, and require multi-factor authentication for administrators.</li>
        <li>Rule and risk-policy changes need approval by a second person. You are responsible for who you give approval rights to.</li>
        <li>Plans are prepaid monthly or yearly in Ghana cedis. If a plan lapses your data is kept and assessments continue for the contracted period, but you can&apos;t add people, keys or webhooks until you renew.</li>
        <li>You can export your data and close your workspace from Settings → Data and privacy. Records linked to open investigations and billing records are kept as the law requires.</li>
      </ul>
      <div className="mt-12">
        <PoweredBy />
      </div>
    </div>
  );
}
