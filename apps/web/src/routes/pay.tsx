import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  FileUp,
  Loader2,
  Mail,
  Phone,
  ReceiptText,
} from "lucide-react";
import {
  ReceiptApiError,
  getReceiptSummary,
  uploadReceipt,
  type ReceiptLinkCode,
  type ReceiptSummary,
} from "@/lib/receipt-api";

/**
 * The student's "Upload Payment Receipt" page (payment-first admission flow),
 * reached from the payment-plan email with no login. Shows only THIS
 * application's plan and how to pay, then takes one receipt (PDF/JPG/PNG +
 * amount, date and reference). The link is single-use.
 */
export const Route = createFileRoute("/pay")({
  head: () => ({
    meta: [
      { title: "Upload your payment receipt — upCarrera" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: PayPage,
});

/** Kept for this tab only, so a refresh after the hash is cleared still works. */
const TOKEN_KEY = "upc-receipt-token";
const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = "application/pdf,image/png,image/jpeg";

type Phase =
  | { kind: "loading" }
  | { kind: "no-link" }
  | { kind: "dead"; code: ReceiptLinkCode | string | undefined; message: string }
  | { kind: "error" }
  | { kind: "ready"; summary: ReceiptSummary }
  | { kind: "done"; amount: number; reference: string };

const inr = (n: number | null | undefined) =>
  n == null ? "—" : `₹${new Intl.NumberFormat("en-IN").format(Math.round(n))}`;
const fmtDate = (iso: string | null) =>
  iso
    ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    : "—";
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function readToken(): string | null {
  const match = window.location.hash.match(/[#&]t=([A-Za-z0-9_-]{43})/);
  if (match) {
    try {
      sessionStorage.setItem(TOKEN_KEY, match[1]);
    } catch {
      /* private mode: the in-memory token still works for this load */
    }
    // Drop the token from the address bar (and history) straight away.
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    return match[1];
  }
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function PayPage() {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const token = useRef<string | null>(null);

  const load = () => {
    if (!token.current) {
      setPhase({ kind: "no-link" });
      return;
    }
    setPhase({ kind: "loading" });
    getReceiptSummary(token.current)
      .then((summary) => setPhase({ kind: "ready", summary }))
      .catch((e: unknown) => {
        if (e instanceof ReceiptApiError && (e.status === 404 || e.status === 410)) {
          setPhase({ kind: "dead", code: e.code, message: e.message });
        } else {
          setPhase({ kind: "error" });
        }
      });
  };

  useEffect(() => {
    token.current = readToken();
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (phase.kind === "loading") return <Centered><Loader2 className="mx-auto h-9 w-9 animate-spin text-muted-foreground/50" /><p className="mt-4 text-sm font-semibold text-foreground">Opening your payment details…</p></Centered>;
  if (phase.kind === "no-link") return <NoLink />;
  if (phase.kind === "dead") return <DeadLink code={phase.code} message={phase.message} />;
  if (phase.kind === "error") return <LoadError onRetry={load} />;
  if (phase.kind === "done") return <Done amount={phase.amount} reference={phase.reference} />;
  return (
    <ReceiptForm
      summary={phase.summary}
      onSubmit={async (input) => {
        const res = await uploadReceipt(token.current as string, input);
        try {
          sessionStorage.removeItem(TOKEN_KEY);
        } catch {
          /* ignore */
        }
        setPhase({ kind: "done", amount: res.amount, reference: res.reference });
      }}
      onDead={(code, message) => setPhase({ kind: "dead", code, message })}
    />
  );
}

/* ---------------- the form ---------------- */

function ReceiptForm({
  summary,
  onSubmit,
  onDead,
}: {
  summary: ReceiptSummary;
  onSubmit: (input: { amount: string; paid_on: string; txn_ref: string; file: File }) => Promise<void>;
  onDead: (code: string | undefined, message: string) => void;
}) {
  const plan = summary.plan;
  const [amount, setAmount] = useState(plan ? String(plan.amount_now) : "");
  const [paidOn, setPaidOn] = useState(todayIso());
  const [ref, setRef] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const pickFile = (f: File | null) => {
    setError(null);
    if (f && f.size > MAX_BYTES) {
      setError("The receipt must be 5MB or smaller.");
      setFile(null);
      return;
    }
    setFile(f);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!(Number(amount) > 0)) return setError("Enter the amount you paid.");
    if (!paidOn) return setError("Enter the payment date.");
    if (ref.trim().length < 3) return setError("Enter the payment reference number (UTR / transaction ID).");
    if (!file) return setError("Attach your payment receipt (PDF, JPG or PNG).");
    setBusy(true);
    try {
      await onSubmit({ amount, paid_on: paidOn, txn_ref: ref.trim(), file });
    } catch (err) {
      if (err instanceof ReceiptApiError && (err.status === 410 || (err.status === 404 && err.code === "LINK_INVALID"))) {
        onDead(err.code, err.message);
        return;
      }
      setError(err instanceof Error ? err.message : "We couldn't upload your receipt. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-muted/40 px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-xl space-y-5">
        <header className="text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">upCarrera admissions</p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {summary.first_name ? `Hi ${summary.first_name}, ` : ""}upload your payment receipt
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">Application {summary.application_id}</p>
        </header>

        <section className="rounded-2xl border border-border bg-surface p-5 shadow-card">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <Info label="University" value={summary.university} />
            <Info label="Programme" value={summary.course} />
            <Info label="Intake" value={summary.intake} />
          </dl>
        </section>

        {plan && (
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-card">
            <h2 className="text-sm font-bold text-foreground">Your payment plan</h2>
            {plan.plan_type === "loan" ? (
              <dl className="mt-3 space-y-1.5 text-sm">
                <Info label="Payment type" value="Loan from a third party" />
                <Info label="Lender" value={plan.lender_name} />
                {plan.loan_reference && <Info label="Loan reference" value={plan.loan_reference} />}
                {plan.loan_amount != null && <Info label="Loan amount" value={inr(plan.loan_amount)} />}
                {plan.loan_status && <Info label="Loan status" value={plan.loan_status} />}
              </dl>
            ) : (
              <table className="mt-3 w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="pb-2 font-semibold">Instalment</th>
                    <th className="pb-2 font-semibold">Due</th>
                    <th className="pb-2 text-right font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.items.map((i, idx) => (
                    <tr key={idx} className="border-b border-border/60 last:border-0">
                      <td className="py-2 text-foreground">{i.label}</td>
                      <td className="py-2 text-muted-foreground">{fmtDate(i.due_date)}</td>
                      <td className="py-2 text-right font-semibold tabular-nums text-foreground">{inr(i.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="mt-4 flex items-center justify-between rounded-xl bg-amber-50 px-4 py-3 dark:bg-amber-500/10">
              <span className="text-sm font-medium text-foreground">Amount to pay now</span>
              <span className="text-xl font-bold tabular-nums text-foreground">{inr(plan.amount_now)}</span>
            </div>
          </section>
        )}

        {(summary.upi_id || summary.qr_url) && (
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-card">
            <h2 className="text-sm font-bold text-foreground">How to pay</h2>
            <div className="mt-3 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
              {summary.qr_url && (
                <img
                  src={summary.qr_url}
                  alt="UPI QR code"
                  width={168}
                  height={168}
                  className="h-[168px] w-[168px] rounded-xl border border-border bg-white object-contain p-1"
                />
              )}
              {summary.upi_id && (
                <div>
                  <p className="text-xs text-muted-foreground">Pay by UPI to</p>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="font-mono text-base font-semibold text-foreground">{summary.upi_id}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(summary.upi_id ?? "");
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Copy className="h-3.5 w-3.5" /> {copied ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        <form onSubmit={submit} noValidate className="space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-card">
          <h2 className="flex items-center gap-2 text-sm font-bold text-foreground">
            <ReceiptText className="h-4 w-4 text-primary" /> Your payment receipt
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Amount paid (₹)" htmlFor="amount">
              <input id="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Payment date" htmlFor="paid_on">
              <input id="paid_on" type="date" max={todayIso()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <Field label="Reference number (UTR / transaction ID)" htmlFor="txn_ref">
            <input id="txn_ref" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="e.g. 4321 8765 1098" className={inputCls} autoComplete="off" />
          </Field>
          <Field label="Receipt (PDF, JPG or PNG, up to 5MB)" htmlFor="file">
            <label
              htmlFor="file"
              className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-border bg-muted/30 px-4 py-4 text-sm transition hover:border-primary/60 hover:bg-primary/5 focus-within:ring-2 focus-within:ring-ring"
            >
              <FileUp className="h-5 w-5 shrink-0 text-primary" />
              <span className="min-w-0 truncate text-foreground">{file ? file.name : "Choose a file"}</span>
              <input id="file" type="file" accept={ACCEPT} className="sr-only" onChange={(e) => pickFile(e.target.files?.[0] ?? null)} />
            </label>
          </Field>

          <div aria-live="polite">
            {error && (
              <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground shadow-card transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
            {busy ? "Uploading…" : "Upload receipt"}
          </button>
          <p className="text-center text-xs text-muted-foreground">
            This link is personal to you and works once. Our finance team verifies the payment after you upload.
          </p>
        </form>

        <CounsellorCard counsellor={summary.counsellor} />
      </div>
    </div>
  );
}

const inputCls =
  "w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-ring/40";

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="text-xs font-semibold text-foreground">{label}</label>
      {children}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="flex justify-between gap-4 sm:block">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium text-foreground sm:text-left">{value || "—"}</dd>
    </div>
  );
}

function CounsellorCard({ counsellor }: { counsellor: ReceiptSummary["counsellor"] }) {
  if (!counsellor.name && !counsellor.phone && !counsellor.email) return null;
  return (
    <section className="rounded-2xl border border-border bg-surface p-5 text-sm shadow-card">
      <p className="font-bold text-foreground">Questions? Your counsellor {counsellor.name ?? ""} can help.</p>
      <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1">
        {counsellor.phone && (
          <a href={`tel:${counsellor.phone}`} className="inline-flex items-center gap-1.5 font-semibold text-primary hover:underline">
            <Phone className="h-4 w-4" /> {counsellor.phone}
          </a>
        )}
        {counsellor.email && (
          <a href={`mailto:${counsellor.email}`} className="inline-flex items-center gap-1.5 font-semibold text-primary hover:underline">
            <Mail className="h-4 w-4" /> {counsellor.email}
          </a>
        )}
      </div>
    </section>
  );
}

/* ---------------- status screens ---------------- */

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 px-4">
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-card">{children}</div>
    </div>
  );
}

function Done({ amount, reference }: { amount: number; reference: string }) {
  return (
    <Centered>
      <div className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
        <CheckCircle2 className="h-9 w-9" />
      </div>
      <h1 className="mt-5 text-lg font-bold text-foreground">Receipt received</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Thank you. Our finance team is verifying your payment of {inr(amount)} (ref {reference}). We'll email you once it's confirmed.
      </p>
    </Centered>
  );
}

function NoLink() {
  return (
    <Centered>
      <div className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-primary/10 text-primary">
        <Mail className="h-8 w-8" />
      </div>
      <h1 className="mt-5 text-lg font-bold text-foreground">Open the link from your email</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Please tap the "Upload Payment Receipt" button in the payment email we sent you.
      </p>
    </Centered>
  );
}

function DeadLink({ code, message }: { code: string | undefined; message: string }) {
  const title =
    code === "LINK_USED"
      ? "Receipt already uploaded"
      : code === "LINK_REPLACED"
        ? "A newer link was sent"
        : code === "LINK_EXPIRED"
          ? "This link has expired"
          : code === "NOT_AWAITING"
            ? "No payment is due here"
            : "This link isn't valid";
  const done = code === "LINK_USED";
  return (
    <Centered>
      <div
        className={
          done
            ? "mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400"
            : "mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-amber-100 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400"
        }
      >
        {done ? <CheckCircle2 className="h-8 w-8" /> : <Clock className="h-8 w-8" />}
      </div>
      <h1 className="mt-5 text-lg font-bold text-foreground">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{message}</p>
    </Centered>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <Centered>
      <div className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-muted text-muted-foreground">
        <AlertTriangle className="h-8 w-8" />
      </div>
      <h1 className="mt-5 text-lg font-bold text-foreground">Something went wrong</h1>
      <p className="mt-2 text-sm text-muted-foreground">We couldn't load your payment details. Please try again.</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-5 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
      >
        Try again
      </button>
    </Centered>
  );
}
