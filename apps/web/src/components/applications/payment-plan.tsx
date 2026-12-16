// The counsellor's payment plan (spec stage 2): the builder behind "Generate
// Payment Plan" (Lead) and "Edit & Resend Plan" (Payment Pending), plus the
// read-only card on the Payment tab. Save & Send emails the student the plan
// with the UPI ID / QR and an Upload Payment Receipt link.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Banknote, CalendarDays, Landmark, Loader2, Plus, Send, Trash2, Wallet } from "lucide-react";
import { ApiError } from "@/lib/api";
import {
  applicationKeys,
  getPaymentPlan,
  savePaymentPlan,
  type PaymentPlan,
  type PlanType,
  type SavePaymentPlanInput,
} from "@/lib/api/applications";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface Row {
  key: number;
  label: string;
  kind: "registration" | "instalment";
  amount: string;
  due_date: string;
}

const inr = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? "—" : `₹${new Intl.NumberFormat("en-IN").format(Math.round(n))}`;
const fmtDate = (iso: string | null) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

let rowSeq = 0;
const newRow = (over: Partial<Row> = {}): Row => ({
  key: ++rowSeq,
  label: "",
  kind: "instalment",
  amount: "",
  due_date: "",
  ...over,
});

const inputCls =
  "h-9 w-full rounded-lg border border-border bg-background px-2.5 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-ring/40";

export function usePaymentPlan(appId: number, enabled = true) {
  return useQuery({
    queryKey: applicationKeys.paymentPlan(appId),
    queryFn: () => getPaymentPlan(appId),
    enabled,
  });
}

/* ------------------------------------------------------------------ *
 * The builder dialog
 * ------------------------------------------------------------------ */

export function PaymentPlanDialog({
  appId,
  open,
  onOpenChange,
  existing,
  onSaved,
}: {
  appId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existing: PaymentPlan | null | undefined;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const [type, setType] = useState<PlanType>("instalment");
  const [rows, setRows] = useState<Row[]>([]);
  const [amountNow, setAmountNow] = useState("");
  const [amountNowTouched, setAmountNowTouched] = useState(false);
  const [loan, setLoan] = useState({ lender_name: "", loan_reference: "", loan_amount: "", loan_status: "", loan_notes: "" });
  const [error, setError] = useState<string | null>(null);

  // (Re)seed from the saved plan each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
    if (existing) {
      setType(existing.plan_type);
      setRows(
        existing.items.length
          ? existing.items.map((i) =>
              newRow({ label: i.label, kind: i.kind, amount: String(i.amount), due_date: i.due_date ?? "" }),
            )
          : [newRow({ label: "Registration fee", kind: "registration" })],
      );
      setAmountNow(String(existing.amount_now));
      setAmountNowTouched(true);
      setLoan({
        lender_name: existing.lender_name ?? "",
        loan_reference: existing.loan_reference ?? "",
        loan_amount: existing.loan_amount != null ? String(existing.loan_amount) : "",
        loan_status: existing.loan_status ?? "",
        loan_notes: existing.loan_notes ?? "",
      });
    } else {
      setType("instalment");
      setRows([newRow({ label: "Registration fee", kind: "registration" }), newRow({ label: "Instalment 1" })]);
      setAmountNow("");
      setAmountNowTouched(false);
      setLoan({ lender_name: "", loan_reference: "", loan_amount: "", loan_status: "", loan_notes: "" });
    }
  }, [open, existing]);

  const total = useMemo(() => rows.reduce((s, r) => s + (Number(r.amount) || 0), 0), [rows]);
  const registrationSum = useMemo(
    () => rows.filter((r) => r.kind === "registration").reduce((s, r) => s + (Number(r.amount) || 0), 0),
    [rows],
  );
  // Until the counsellor types it, "pay now" follows the registration-fee line(s).
  const effectiveNow = amountNowTouched ? amountNow : registrationSum ? String(registrationSum) : "";

  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const mutation = useMutation({
    mutationFn: (input: SavePaymentPlanInput) => savePaymentPlan(appId, input),
    onSuccess: (res) => {
      if (res.email_status === "sent") toast.success("Payment plan sent to the student.");
      else if (res.email_status === "no_email")
        toast.warning("Plan saved, but this application has no email address — share it with the student directly.");
      else
        toast.warning(
          `Plan saved, but the email was not sent${res.email_error ? ` (${res.email_error})` : ""}. Use Edit & Resend Plan to try again.`,
        );
      qc.invalidateQueries({ queryKey: applicationKeys.paymentPlan(appId) });
      onSaved();
      onOpenChange(false);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "Could not save the payment plan."),
  });

  const submit = () => {
    setError(null);
    const now = Number(effectiveNow);
    if (!(now > 0)) return setError("Enter the amount the student pays now (the registration fee).");
    if (type === "instalment") {
      const filled = rows.filter((r) => r.label.trim() || r.amount);
      if (!filled.length) return setError("Add at least one line (including the registration fee).");
      for (const r of filled) {
        if (!r.label.trim()) return setError("Every line needs a name.");
        if (!(Number(r.amount) > 0)) return setError(`Enter an amount for "${r.label.trim()}".`);
      }
      mutation.mutate({
        plan_type: "instalment",
        amount_now: now,
        items: filled.map((r) => ({
          label: r.label.trim(),
          kind: r.kind,
          amount: Number(r.amount),
          ...(r.due_date ? { due_date: r.due_date } : {}),
        })),
      });
    } else {
      if (!loan.lender_name.trim()) return setError("Enter the lender's name.");
      mutation.mutate({
        plan_type: "loan",
        amount_now: now,
        loan: {
          lender_name: loan.lender_name.trim(),
          ...(loan.loan_reference.trim() ? { loan_reference: loan.loan_reference.trim() } : {}),
          ...(Number(loan.loan_amount) > 0 ? { loan_amount: Number(loan.loan_amount) } : {}),
          ...(loan.loan_status.trim() ? { loan_status: loan.loan_status.trim() } : {}),
          ...(loan.loan_notes.trim() ? { loan_notes: loan.loan_notes.trim() } : {}),
        },
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{existing ? "Edit & resend payment plan" : "Generate payment plan"}</DialogTitle>
          <DialogDescription>
            Save &amp; Send emails the student this plan with upCarrera's UPI ID and QR code, and a link to upload
            their payment receipt.
          </DialogDescription>
        </DialogHeader>

        <fieldset className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <legend className="sr-only">Payment type</legend>
          {(
            [
              { v: "instalment", label: "Instalment plan", hint: "Registration fee + instalments", icon: Wallet },
              { v: "loan", label: "Loan from a third party", hint: "Lender and loan details", icon: Landmark },
            ] as const
          ).map((o) => (
            <button
              key={o.v}
              type="button"
              onClick={() => setType(o.v)}
              aria-pressed={type === o.v}
              className={cn(
                "flex items-start gap-3 rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                type === o.v ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-muted/50",
              )}
            >
              <o.icon className={cn("mt-0.5 h-5 w-5 shrink-0", type === o.v ? "text-primary" : "text-muted-foreground")} />
              <span>
                <span className="block text-sm font-semibold text-foreground">{o.label}</span>
                <span className="block text-xs text-muted-foreground">{o.hint}</span>
              </span>
            </button>
          ))}
        </fieldset>

        {type === "instalment" ? (
          <div className="space-y-2">
            <div className="hidden grid-cols-[1fr_9rem_8rem_9rem_2rem] gap-2 px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:grid">
              <span>Line</span>
              <span>Type</span>
              <span>Amount (₹)</span>
              <span>Due date</span>
              <span />
            </div>
            {rows.map((r, idx) => (
              <div key={r.key} className="grid grid-cols-2 gap-2 rounded-lg border border-border/70 p-2 sm:grid-cols-[1fr_9rem_8rem_9rem_2rem] sm:border-0 sm:p-0">
                <input aria-label={`Line ${idx + 1} name`} className={cn(inputCls, "col-span-2 sm:col-span-1")} value={r.label} placeholder="e.g. Instalment 1" onChange={(e) => update(r.key, { label: e.target.value })} />
                <select aria-label={`Line ${idx + 1} type`} className={inputCls} value={r.kind} onChange={(e) => update(r.key, { kind: e.target.value as Row["kind"] })}>
                  <option value="registration">Registration fee</option>
                  <option value="instalment">Instalment</option>
                </select>
                <input aria-label={`Line ${idx + 1} amount`} inputMode="decimal" className={inputCls} value={r.amount} placeholder="0" onChange={(e) => update(r.key, { amount: e.target.value.replace(/[^\d.]/g, "") })} />
                <input aria-label={`Line ${idx + 1} due date`} type="date" className={inputCls} value={r.due_date} onChange={(e) => update(r.key, { due_date: e.target.value })} />
                <button
                  type="button"
                  aria-label={`Remove line ${idx + 1}`}
                  onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  disabled={rows.length === 1}
                  className="grid h-9 w-9 place-items-center rounded-lg text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:opacity-30"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            <div className="flex items-center justify-between pt-1">
              <Button type="button" variant="outline" size="sm" onClick={() => setRows((rs) => [...rs, newRow({ label: `Instalment ${rs.filter((x) => x.kind === "instalment").length + 1}` })])}>
                <Plus className="mr-1 h-4 w-4" /> Add instalment
              </Button>
              <span className="text-sm text-muted-foreground">
                Total <span className="font-semibold tabular-nums text-foreground">{inr(total)}</span>
              </span>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <LabeledInput label="Lender name *" value={loan.lender_name} onChange={(v) => setLoan({ ...loan, lender_name: v })} placeholder="e.g. Propelld" />
            <LabeledInput label="Loan reference" value={loan.loan_reference} onChange={(v) => setLoan({ ...loan, loan_reference: v })} />
            <LabeledInput label="Loan amount (₹)" value={loan.loan_amount} onChange={(v) => setLoan({ ...loan, loan_amount: v.replace(/[^\d.]/g, "") })} inputMode="decimal" />
            <LabeledInput label="Loan status" value={loan.loan_status} onChange={(v) => setLoan({ ...loan, loan_status: v })} placeholder="e.g. Applied / Approved / Disbursed" />
            <label className="space-y-1 sm:col-span-2">
              <span className="text-xs font-semibold text-foreground">Notes</span>
              <textarea className={cn(inputCls, "h-20 py-2")} value={loan.loan_notes} onChange={(e) => setLoan({ ...loan, loan_notes: e.target.value })} />
            </label>
          </div>
        )}

        <div className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 dark:bg-amber-500/10 sm:flex-row sm:items-center sm:justify-between">
          <label htmlFor="amount-now" className="text-sm font-semibold text-foreground">
            Amount to pay now <span className="font-normal text-muted-foreground">(registration fee)</span>
          </label>
          <input
            id="amount-now"
            inputMode="decimal"
            className={cn(inputCls, "sm:w-40")}
            value={effectiveNow}
            onChange={(e) => {
              setAmountNowTouched(true);
              setAmountNow(e.target.value.replace(/[^\d.]/g, ""));
            }}
          />
        </div>

        <div aria-live="polite">{error && <p className="text-sm font-medium text-destructive">{error}</p>}</div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={mutation.isPending}>
            {mutation.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
            Save &amp; Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LabeledInput({
  label,
  value,
  onChange,
  placeholder,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  inputMode?: "decimal";
}) {
  return (
    <label className="space-y-1">
      <span className="text-xs font-semibold text-foreground">{label}</span>
      <input className={inputCls} value={value} placeholder={placeholder} inputMode={inputMode} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/* ------------------------------------------------------------------ *
 * The read-only card on the Payment tab
 * ------------------------------------------------------------------ */

export function PaymentPlanCard({ plan }: { plan: PaymentPlan | null | undefined }) {
  if (!plan) return null;
  return (
    <section className="rounded-xl border border-border bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
          <Banknote className="h-4 w-4 text-primary" /> Payment plan
          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
            {plan.plan_type === "loan" ? "Third-party loan" : "Instalments"}
          </span>
        </h3>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CalendarDays className="h-3.5 w-3.5" />
          {plan.sent_at
            ? `Sent ${new Date(plan.sent_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}${plan.send_count > 1 ? ` · ${plan.send_count}×` : ""}`
            : "Not emailed yet"}
        </p>
      </div>
      {plan.plan_type === "loan" ? (
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
          <Item label="Lender" value={plan.lender_name} />
          <Item label="Reference" value={plan.loan_reference} />
          <Item label="Loan amount" value={inr(plan.loan_amount)} />
          <Item label="Status" value={plan.loan_status} />
        </dl>
      ) : (
        <table className="mt-3 w-full text-sm">
          <tbody>
            {plan.items.map((i) => (
              <tr key={i.seq} className="border-b border-border/60 last:border-0">
                <td className="py-1.5 text-foreground">
                  {i.label}
                  {i.kind === "registration" && <span className="ml-2 text-[11px] text-muted-foreground">registration</span>}
                </td>
                <td className="py-1.5 text-muted-foreground">{fmtDate(i.due_date)}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums text-foreground">{inr(i.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-3 flex justify-between rounded-lg bg-amber-50 px-3 py-2 text-sm dark:bg-amber-500/10">
        <span className="text-foreground">Amount to pay now</span>
        <span className="font-bold tabular-nums text-foreground">{inr(plan.amount_now)}</span>
      </p>
    </section>
  );
}

function Item({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium text-foreground">{value || "—"}</dd>
    </div>
  );
}
