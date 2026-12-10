// Finance editing for the student profile (Sharon, Business Strategy: "Finance tab
// editable for accounts access").
//
// Accounts staff record and manage the fee ledger here. The backend already has
// the gated endpoints (crm:finance.manage): add/update a student_payments
// installment and set a special (course) fee. This file is the UI for them.
//   • POST  /fee-management/students/:userId/installments   (add)
//   • PATCH /fee-management/installments/:paymentId          (edit / record payment)
//   • POST  /fee-management/students/:userId/special-fee     (set course fee)
// The server caps cumulative paid at the course total and enforces the permission;
// the edit controls are shown only to accounts/admin roles (canManageFinance).

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { apiPatch, apiPost, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ApiInstallment } from "./profile-types";
import { errorText } from "./profile-ui";

/** Roles whose users may edit finance (matches the sidebar's Finance visibility;
 *  the server still enforces crm:finance.manage). */
export function canManageFinance(roleKey: string | null | undefined): boolean {
  return roleKey === "accounts" || roleKey === "admin" || roleKey === "super_admin";
}

const STATUS_OPTIONS = ["Pending", "Paid"] as const;

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dateOnly(v: string | null | undefined): string {
  return v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : "";
}

interface InstallmentForm {
  installment_details: string;
  amount: string;
  due_date: string;
  status: string;
  paid_date: string;
  payment_mode: string;
  payment_to: string;
}

function seedInstallment(row?: ApiInstallment): InstallmentForm {
  return {
    installment_details: row?.installment_details ?? "",
    amount: row?.amount != null ? String(row.amount) : "",
    due_date: dateOnly(row?.due_date),
    status: row?.status?.trim() || (row?.is_paid ? "Paid" : "Pending"),
    paid_date: dateOnly(row?.paid_date),
    payment_mode: row?.payment_mode ?? "",
    payment_to: row?.payment_to ?? "",
  };
}

function useInvalidateStudent() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["student-detail"] });
}

function saveError(err: unknown): string {
  if (err instanceof ApiError && err.status === 403) {
    return "You don't have permission to edit finance.";
  }
  return errorText(err, "Could not save. Please try again.");
}

/* ------------------------------------------------------------------ *
 * Add / edit an installment (edit doubles as "record a payment").
 * ------------------------------------------------------------------ */

export function InstallmentDialog({
  open,
  onClose,
  studentUserId,
  installment,
}: {
  open: boolean;
  onClose: () => void;
  /** The student's users id (what the fee ledger is keyed on). */
  studentUserId: number;
  /** Present = edit that row; absent = add a new installment. */
  installment?: ApiInstallment;
}) {
  const invalidate = useInvalidateStudent();
  const isEdit = installment != null;
  const [form, setForm] = useState<InstallmentForm>(() => seedInstallment(installment));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-seed whenever the dialog opens for a (possibly different) row.
  const [seedKey, setSeedKey] = useState<number | null>(null);
  const rowKey = installment?.student_payment_id ?? -1;
  if (open && seedKey !== rowKey) {
    setSeedKey(rowKey);
    setForm(seedInstallment(installment));
    setError(null);
    setBusy(false);
  }

  const set = (k: keyof InstallmentForm, v: string) =>
    setForm((prev) => ({ ...prev, [k]: v }));

  const submit = async () => {
    setError(null);
    const amountNum = Number(form.amount);
    if (form.amount.trim() === "" || !Number.isFinite(amountNum) || amountNum <= 0) {
      setError("Enter a valid amount.");
      return;
    }
    const markingPaid = form.status === "Paid";
    const body = {
      installment_details: form.installment_details.trim() || undefined,
      amount: Math.round(amountNum),
      due_date: form.due_date || undefined,
      // Marking Paid without a date defaults to today, so Paid/Collection move.
      paid_date: form.paid_date || (markingPaid ? todayISO() : undefined),
      payment_mode: form.payment_mode.trim() || undefined,
      payment_to: form.payment_to.trim() || undefined,
      status: form.status || undefined,
    };
    setBusy(true);
    try {
      if (isEdit) {
        await apiPatch(`/fee-management/installments/${installment!.student_payment_id}`, body);
      } else {
        await apiPost(`/fee-management/students/${studentUserId}/installments`, body);
      }
      await invalidate();
      toast.success(isEdit ? "Installment updated" : "Installment added");
      onClose();
    } catch (e) {
      setError(saveError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold">
            {isEdit ? "Edit installment" : "Add installment"}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? "Update the amount, dates or mark it paid."
              : "Record a fee installment for this student."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-3 py-1 sm:grid-cols-2">
          <Field label="Installment" className="sm:col-span-2">
            <Input
              value={form.installment_details}
              placeholder="e.g. Registration Fee"
              onChange={(e) => set("installment_details", e.target.value)}
            />
          </Field>
          <Field label="Amount (₹)">
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              value={form.amount}
              onChange={(e) => set("amount", e.target.value)}
            />
          </Field>
          <Field label="Due date">
            <Input type="date" value={form.due_date} onChange={(e) => set("due_date", e.target.value)} />
          </Field>
          <Field label="Status">
            <Select value={form.status} onValueChange={(v) => set("status", v)}>
              <SelectTrigger>
                <SelectValue placeholder="Select status" />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Paid on">
            <Input
              type="date"
              value={form.paid_date}
              onChange={(e) => set("paid_date", e.target.value)}
            />
          </Field>
          <Field label="Mode">
            <Input
              value={form.payment_mode}
              placeholder="e.g. Online"
              onChange={(e) => set("payment_mode", e.target.value)}
            />
          </Field>
          <Field label="Paid to">
            <Input
              value={form.payment_to}
              placeholder="e.g. upCarrera"
              onChange={(e) => set("payment_to", e.target.value)}
            />
          </Field>
        </div>

        <ErrorNote message={error} />
        <DialogActions busy={busy} onCancel={onClose} onSave={() => void submit()} />
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ *
 * Set the student's special (course) fee — moves the Total Fee figure.
 * ------------------------------------------------------------------ */

export function CourseFeeDialog({
  open,
  onClose,
  studentUserId,
  currentFee,
  currentReason,
}: {
  open: boolean;
  onClose: () => void;
  studentUserId: number;
  currentFee: number | null;
  currentReason: string | null;
}) {
  const invalidate = useInvalidateStudent();
  const [fee, setFee] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seeded, setSeeded] = useState(false);

  if (open && !seeded) {
    setSeeded(true);
    setFee(currentFee != null ? String(currentFee) : "");
    setReason(currentReason ?? "");
    setError(null);
    setBusy(false);
  }
  if (!open && seeded) setSeeded(false);

  const submit = async () => {
    setError(null);
    const feeNum = Number(fee);
    if (fee.trim() === "" || !Number.isFinite(feeNum) || feeNum < 0) {
      setError("Enter a valid fee amount.");
      return;
    }
    setBusy(true);
    try {
      await apiPost(`/fee-management/students/${studentUserId}/special-fee`, {
        special_fee: Math.round(feeNum),
        reason: reason.trim() || undefined,
      });
      await invalidate();
      toast.success("Course fee updated");
      onClose();
    } catch (e) {
      setError(saveError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold">Set course fee</DialogTitle>
          <DialogDescription>
            This sets the fee that applies to this student (a special fee for their
            specialisation), which drives the Total.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <Field label="Course fee (₹)">
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              value={fee}
              onChange={(e) => setFee(e.target.value)}
            />
          </Field>
          <Field label="Reason (optional)">
            <Input
              value={reason}
              placeholder="e.g. Scholarship, negotiated fee"
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </div>

        <ErrorNote message={error} />
        <DialogActions busy={busy} onCancel={onClose} onSave={() => void submit()} />
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- small shared bits ---------------- */

function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label className="text-xs font-semibold">{label}</Label>
      {children}
    </div>
  );
}

function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300"
    >
      {message}
    </div>
  );
}

function DialogActions({
  busy,
  onCancel,
  onSave,
}: {
  busy: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <div className="mt-1 flex items-center justify-end gap-2 border-t border-border pt-4">
      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted disabled:opacity-50"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={onSave}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground shadow transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
        {busy ? "Saving…" : "Save"}
      </button>
    </div>
  );
}
