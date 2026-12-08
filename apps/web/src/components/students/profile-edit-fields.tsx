// Shared edit primitives for the student profile.
//
// These leaf inputs and the status catalog are used by BOTH the Students-list
// Edit dialog (student-edit-dialog.tsx) and the per-card inline editors on the
// student profile (profile-overview-cards.tsx). Keeping one copy means the two
// surfaces validate, clear and style a field the exact same way.

import { AlertTriangle, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CatalogOption } from "@/components/applications/catalogs";
import type {
  StudentForm,
  StudentFormErrors,
  StudentFormKey,
} from "./student-edit-form";

/** Radix Select cannot hold "" as an item value; this stands for "none". */
export const NONE = "__none__";

/** students.admission_status codes (the API's ADMISSION_STATUS_LABELS). */
export const STATUS_OPTIONS: CatalogOption[] = [
  { value: "0", label: "Pending" },
  { value: "1", label: "In Progress" },
  { value: "2", label: "Enrolled" },
  { value: "3", label: "Passed Out" },
  { value: "4", label: "Dropout" },
  { value: "5", label: "Cancelled" },
];

/** Keep the current value selectable even when the catalog no longer lists it. */
export function withCurrent(
  options: CatalogOption[],
  value: string,
  label: string | null | undefined,
): CatalogOption[] {
  if (!value || options.some((o) => o.value === value)) return options;
  return [{ value, label: label?.trim() || "Current value" }, ...options];
}

export interface FieldProps {
  form: StudentForm;
  errors: StudentFormErrors;
  update: (key: StudentFormKey, value: string) => void;
  name: StudentFormKey;
  label: string;
}

export function FieldError({ message }: { message?: string }) {
  return message ? <p className="mt-1 text-[11px] text-red-600">{message}</p> : null;
}

export function TextField({
  form,
  errors,
  update,
  name,
  label,
  type = "text",
  placeholder,
}: FieldProps & { type?: string; placeholder?: string }) {
  const id = `student-edit-${name}`;
  return (
    <div>
      <Label htmlFor={id} className="text-xs font-semibold">
        {label}
      </Label>
      <Input
        id={id}
        type={type}
        placeholder={placeholder}
        className={cn("mt-1.5 h-9 text-sm", errors[name] && "border-red-400")}
        value={form[name]}
        onChange={(e) => update(name, e.target.value)}
      />
      <FieldError message={errors[name]} />
    </div>
  );
}

export function SelectField({
  form,
  errors,
  update,
  name,
  label,
  options,
  clearable,
  disabled,
}: FieldProps & { options: CatalogOption[]; clearable?: boolean; disabled?: boolean }) {
  return (
    <div>
      <Label className="text-xs font-semibold">{label}</Label>
      <Select
        value={form[name] || (clearable ? NONE : undefined)}
        onValueChange={(v) => update(name, v === NONE ? "" : v)}
        disabled={disabled}
      >
        <SelectTrigger className={cn("mt-1.5 h-9 text-sm", errors[name] && "border-red-400")}>
          <SelectValue placeholder={`Select ${label.toLowerCase()}`} />
        </SelectTrigger>
        <SelectContent>
          {clearable && <SelectItem value={NONE}>None</SelectItem>}
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldError message={errors[name]} />
    </div>
  );
}

/**
 * A field shown in edit mode that cannot be changed here — the login-account
 * fields (name/email/phone), computed fee figures and system dates. It keeps the
 * value visible so the card still reads as a whole, and says where it is managed.
 */
export function LockedField({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: string;
}) {
  return (
    <div>
      <Label className="text-xs font-semibold text-muted-foreground">{label}</Label>
      <div className="mt-1.5 flex h-9 items-center gap-1.5 rounded-md border border-dashed border-border bg-muted/40 px-3 text-sm text-muted-foreground">
        <Lock className="h-3 w-3 shrink-0" />
        <span className="truncate">{value}</span>
      </div>
      {note && <p className="mt-1 text-[11px] text-muted-foreground">{note}</p>}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}
