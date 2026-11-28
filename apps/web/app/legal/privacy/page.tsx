import type { Metadata } from "next";
import Link from "next/link";
import { PoweredBy, ProductMark } from "@/components/powered-by";

export const metadata: Metadata = { title: "Privacy Notice" };

export default function Page() {
  return (
    <div className="mx-auto max-w-2xl px-5 py-10">
      <Link href="/login">
        <ProductMark />
      </Link>
      <h1 className="mt-10 text-2xl font-semibold tracking-tight">Privacy Notice</h1>
      <p className="mt-1 text-sm text-muted">How we handle personal data under Ghana’s Data Protection Act, 2012 (Act 843).</p>
      <div className="mt-6 rounded-[var(--radius-control)] border border-warning/30 bg-warning-soft p-4 text-sm text-warning-text">
        Pilot version. This notice will be reviewed by a lawyer, and our registration with the Data
        Protection Commission and guidance from the Cyber Security Authority confirmed, before commercial launch.
      </div>
      <Section title="Who we are and our role">
        <p>
          Financial Fraud Detection is provided by GraceGate Technologies. For transaction, account and customer data
          an institution sends us, <strong>that institution is the data controller</strong> and we act as its{" "}
          <strong>data processor</strong> under a data-processing agreement. For the accounts of people who sign in to
          the console, we are the controller.
        </p>
      </Section>
      <Section title="What we process">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Console users: name, email, role, sign-in history and whether two-step sign-in is on.</li>
          <li>
            Transaction data from institutions: amount, channel, type, time, status and pseudonymous references for the
            account, beneficiary and device. Account and customer references are converted to keyed hashes per
            institution; only the last few characters are kept as a hint for analysts.
          </li>
          <li>
            Account events such as sign-ins, PIN or password resets, contact changes, new beneficiaries and, when sent by
            an authorised telecom partner or the institution, SIM-swap signals.
          </li>
          <li>
            Risk assessments, alerts, investigation notes and evidence that the institution&apos;s analysts add, and
            outcomes such as confirmed fraud or false positive.
          </li>
          <li>Notifications, a push token per analyst phone, and billing plan and amounts.</li>
        </ul>
      </Section>
      <Section title="Why, and who else is involved">
        <p>
          To detect and investigate fraud for the institution, keep the service secure, measure detection quality,
          bill and support customers. We don&apos;t sell data, use it for advertising, or pool one institution&apos;s
          customer data with another&apos;s. Each institution&apos;s data is kept separate. Other providers: our hosting
          provider, Paystack (payments), Google Firebase (phone notifications) and our email provider, each bound by
          contract.
        </p>
      </Section>
      <Section title="Automated assessment">
        <p>
          The platform scores transactions automatically and explains each score with plain-language reasons. Scores
          are recommendations. The institution&apos;s own systems and staff decide whether to allow, hold or reverse a
          payment, and customers can ask their institution for a human review. Inferred links between accounts are
          treated as leads, not proof.
        </p>
      </Section>
      <Section title="How long we keep it">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Transactions, assessments and account events: five years by default (an institution can choose 90 days to ten years within its plan), except records linked to an investigation, which are kept with the case.</li>
          <li>Investigations, evidence and the audit trail: while the institution is a customer, or as its retention policy requires.</li>
          <li>Notifications: 180 days. Data exports: 7 days. Closed workspaces: erased after a 30-day cooling-off period.</li>
        </ul>
      </Section>
      <Section title="Security">
        <p>
          Each institution&apos;s data is isolated at the database level. Data is encrypted in transit and sensitive
          values at rest. Integration requests must be signed and can&apos;t be replayed. Passwords are hashed with
          Argon2id. Viewing transactions and downloading evidence is recorded in an append-only audit trail.
        </p>
      </Section>
      <Section title="Your rights">
        <p>
          If you are a customer of an institution that uses this service, contact that institution first: it controls
          your data and decides on your transactions. We will help it respond. Console users can access or correct
          their details under <em>Settings</em>. You may complain to the Data Protection Commission of Ghana.
        </p>
      </Section>
      <p className="mt-8 text-[13px] text-muted">Contact: privacy@gracegate.example. Last updated 27 November 2026.</p>
      <div className="mt-12">
        <PoweredBy />
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-7 text-sm leading-relaxed">
      <h2 className="mb-2 text-base font-semibold text-fg">{title}</h2>
      {children}
    </section>
  );
}

