// Editable cards for the student profile (Sharon, Business Strategy: "I need each
// of these cards to be editable").
//
// Each card shows read-only InfoRows by default and flips to an inline form on
// "Edit", saving ONLY the fields it owns through the same PATCH /students/:id the
// Students-list dialog uses (changedFields -> partial body). Fields that are not
// ours to change here stay visible but locked:
//   • Name / Email / Phone  -> the student's login account (shared with the LMS)
//   • Paid / Outstanding / % -> computed from the fee ledger (Finance tab)
//   • Application ID + its created/converted dates -> system audit fields
//
// The dropdown-backed edit forms (Admission, University) are separate components
// rendered only while editing, so their catalog fetches never run on a plain view.

import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Building2,
  Check,
  GraduationCap,
  Loader2,
  Pencil,
  School,
  User as UserIcon,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { apiPatch } from "@/lib/api";
import {
  useCounsellorOptions,
  useCourseOptions,
  useIntakeOptions,
  useLeadSourceOptions,
  useSpecialisationOptions,
} from "@/components/applications/catalogs";
import type { ApiStudentDetail } from "./profile-types";
import {
  InfoRow,
  SectionCard,
  StatusBadge,
  admissionIds,
  dash,
  errorText,
  formatDate,
  formatINR,
} from "./profile-ui";
import {
  ErrorBanner,
  LockedField,
  STATUS_OPTIONS,
  SelectField,
  TextField,
  withCurrent,
} from "./profile-edit-fields";
import {
  type RawStudent,
  type StudentForm,
  type StudentFormErrors,
  type StudentFormKey,
  changedFields,
  seedFromRaw,
  validateCard,
} from "./student-edit-form";

/** The three handlers the field inputs need, bundled for spreading onto them. */
interface FieldHandlers {
  form: StudentForm;
  errors: StudentFormErrors;
  update: (key: StudentFormKey, value: string) => void;
}

/* ------------------------------------------------------------------ *
 * Per-card editing engine. One of these backs every editable card: it
 * seeds a full StudentForm from the student row, but a card only renders
 * and saves the keys it owns, so the rest can never be written back.
 * ------------------------------------------------------------------ */

function useCardEditor(student: ApiStudentDetail) {
  const seed = useMemo(() => seedFromRaw(student as unknown as RawStudent), [student]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<StudentForm>(seed);
  const [errors, setErrors] = useState<StudentFormErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const update = (key: StudentFormKey, value: string) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      // A new course invalidates a specialisation that belongs to the old one.
      if (key === "course_id" && value !== prev.course_id) next.specialisation_id = "";
      return next;
    });
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const mutation = useMutation({
    mutationFn: (body: Partial<Record<StudentFormKey, string | number | null>>) =>
      apiPatch(`/students/${student.id}`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["student-detail"] });
      void queryClient.invalidateQueries({ queryKey: ["students"] });
      toast.success("Changes saved");
      setEditing(false);
    },
    onError: (err) =>
      setSaveError(errorText(err, "Couldn't save the changes. Please try again.")),
  });

  const start = () => {
    setForm(seed);
    setErrors({});
    setSaveError(null);
    setEditing(true);
  };
  const cancel = () => {
    setForm(seed);
    setErrors({});
    setSaveError(null);
    setEditing(false);
  };

  // Save only the fields this card owns; validateCard scopes its rules to them.
  const save = (keys: readonly StudentFormKey[]) => {
    setSaveError(null);
    const next = validateCard(form, seed, keys);
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const changed = changedFields(form, seed);
    const body: Partial<Record<StudentFormKey, string | number | null>> = {};
    for (const key of keys) {
      if (key in changed) body[key] = changed[key];
    }
    if (Object.keys(body).length === 0) {
      setEditing(false); // nothing changed — just close
      return;
    }
    mutation.mutate(body);
  };

  const field: FieldHandlers = { form, errors, update };
  return { editing, field, saveError, start, cancel, save, saving: mutation.isPending };
}

type CardEditor = ReturnType<typeof useCardEditor>;

/* ------------------------------------------------------------------ *
 * Card chrome: the Edit button, and the Save / Cancel footer in edit mode.
 * The edit form is only mounted while editing, so any catalog hooks inside
 * it do not run on a read-only view.
 * ------------------------------------------------------------------ */

function EditableCard({
  title,
  icon,
  editor,
  keys,
  view,
  form,
}: {
  title: string;
  icon: LucideIcon;
  editor: CardEditor;
  keys: readonly StudentFormKey[];
  view: ReactNode;
  form: ReactNode;
}) {
  const { editing, start, cancel, save, saving, saveError } = editor;
  return (
    <SectionCard
      title={title}
      icon={icon}
      action={
        editing ? null : (
          <button
            type="button"
            onClick={start}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-semibold text-foreground transition hover:bg-muted"
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </button>
        )
      }
    >
      {editing ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{form}</div>
          <ErrorBanner message={saveError} />
          <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
            <button
              type="button"
              onClick={cancel}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </button>
            <button
              type="button"
              onClick={() => save(keys)}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground shadow transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </div>
      ) : (
        view
      )}
    </SectionCard>
  );
}

const LOGIN_FIELD_NOTE = "Managed on the student's login account.";

/* ------------------------------------------------------------------ *
 * Student Information — WhatsApp + Enrollment ID editable; name/email/phone
 * are login-account fields and stay locked.
 * ------------------------------------------------------------------ */

const STUDENT_INFO_KEYS = ["whatsapp_no", "enrollment_id"] as const;

export function StudentInfoCard({ student }: { student: ApiStudentDetail }) {
  const editor = useCardEditor(student);
  const { field } = editor;
  const ids = admissionIds(student);

  const view = (
    <>
      <InfoRow label="Full Name" value={dash(student.name)} />
      <InfoRow label="Email" value={dash(student.email)} />
      <InfoRow label="Phone" value={dash(student.phone)} />
      <InfoRow label="WhatsApp" value={dash(student.whatsapp_no)} />
      <InfoRow
        label="Enrollment ID"
        value={<span className="font-mono">{dash(ids.enrollmentId)}</span>}
        hint={ids.enrollmentHint || undefined}
      />
    </>
  );

  const form = (
    <>
      <LockedField label="Full Name" value={dash(student.name)} note={LOGIN_FIELD_NOTE} />
      <LockedField label="Email" value={dash(student.email)} note={LOGIN_FIELD_NOTE} />
      <LockedField label="Phone" value={dash(student.phone)} note={LOGIN_FIELD_NOTE} />
      <TextField {...field} name="whatsapp_no" label="WhatsApp" placeholder="+91 98765 43210" />
      <TextField {...field} name="enrollment_id" label="Enrollment ID" />
    </>
  );

  return (
    <EditableCard
      title="Student Information"
      icon={UserIcon}
      editor={editor}
      keys={STUDENT_INFO_KEYS}
      view={view}
      form={form}
    />
  );
}

/* ------------------------------------------------------------------ *
 * Admission Information — Enrollment Date, Source, Counsellor editable;
 * Application ID and its created/converted dates are system fields.
 * ------------------------------------------------------------------ */

const ADMISSION_KEYS = ["enrollment_date", "source", "consultant_id"] as const;

export function AdmissionInfoCard({ student }: { student: ApiStudentDetail }) {
  const editor = useCardEditor(student);
  const ids = admissionIds(student);
  const app = student.application;

  const view = (
    <>
      <InfoRow
        label="Application ID"
        value={<span className="font-mono">{dash(ids.applicationId)}</span>}
        hint={ids.applicationHint || undefined}
      />
      {app && (
        <>
          <InfoRow
            label="Application created"
            value={formatDate(app.created_at)}
            hint={app.created_by_name ? `by ${app.created_by_name}` : undefined}
          />
          <InfoRow
            label="Converted to student"
            value={app.is_converted ? formatDate(app.converted_at) : "Not converted"}
            hint={app.converted_by_name ? `by ${app.converted_by_name}` : undefined}
          />
        </>
      )}
      {!app && !ids.applicationId && (
        <InfoRow
          label="Application"
          value="None linked"
          hint="No application in the records points at this student"
        />
      )}
      <InfoRow label="Enrollment Date" value={formatDate(student.enrollment_date)} />
      <InfoRow label="Source" value={dash(student.source)} />
      <InfoRow label="Counsellor" value={dash(student.consultant_name)} />
    </>
  );

  return (
    <EditableCard
      title="Admission Information"
      icon={GraduationCap}
      editor={editor}
      keys={ADMISSION_KEYS}
      view={view}
      form={<AdmissionEditForm student={student} field={editor.field} />}
    />
  );
}

function AdmissionEditForm({
  student,
  field,
}: {
  student: ApiStudentDetail;
  field: FieldHandlers;
}) {
  const ids = admissionIds(student);
  const counsellors = useCounsellorOptions();
  const sources = useLeadSourceOptions();
  const counsellorOptions = withCurrent(
    counsellors.assignable,
    String(student.consultant_id ?? ""),
    student.consultant_name,
  );
  const sourceOptions = withCurrent(sources.options, student.source?.trim() ?? "", student.source);

  return (
    <>
      <LockedField
        label="Application ID"
        value={dash(ids.applicationId)}
        note="Set when the record was created."
      />
      <TextField {...field} name="enrollment_date" label="Enrollment Date" type="date" />
      <SelectField {...field} name="source" label="Source" options={sourceOptions} clearable />
      <SelectField {...field} name="consultant_id" label="Counsellor" options={counsellorOptions} />
    </>
  );
}

/* ------------------------------------------------------------------ *
 * University Information — Course / Specialisation / Session (and, on the
 * University tab, Mode / ABC ID / Enrollment ID). The University name is
 * derived from the chosen course, so it is shown locked.
 * ------------------------------------------------------------------ */

const UNIVERSITY_OVERVIEW_KEYS = ["course_id", "specialisation_id", "session_id"] as const;
const UNIVERSITY_FULL_KEYS = [
  "course_id",
  "specialisation_id",
  "session_id",
  "mode",
  "abc_id",
  "enrollment_id",
] as const;

export function UniversityInfoCard({
  student,
  variant,
}: {
  student: ApiStudentDetail;
  variant: "overview" | "full";
}) {
  const editor = useCardEditor(student);
  const ids = admissionIds(student);

  const view = (
    <>
      <InfoRow label="University" value={dash(student.university_title)} />
      <InfoRow label="Course" value={dash(student.course_title)} />
      <InfoRow label="Specialisation" value={dash(student.specialisation_title)} />
      <InfoRow label="Session" value={dash(student.session_title)} />
      {variant === "full" && (
        <>
          <InfoRow label="Mode" value={dash(student.mode)} />
          <InfoRow label="ABC ID" value={<span className="font-mono">{dash(student.abc_id)}</span>} />
          <InfoRow
            label="Enrollment ID"
            value={<span className="font-mono">{dash(ids.enrollmentId)}</span>}
            hint={ids.enrollmentHint || undefined}
          />
        </>
      )}
    </>
  );

  return (
    <EditableCard
      title="University Information"
      icon={variant === "full" ? School : Building2}
      editor={editor}
      keys={variant === "full" ? UNIVERSITY_FULL_KEYS : UNIVERSITY_OVERVIEW_KEYS}
      view={view}
      form={<UniversityEditForm student={student} field={editor.field} variant={variant} />}
    />
  );
}

function UniversityEditForm({
  student,
  field,
  variant,
}: {
  student: ApiStudentDetail;
  field: FieldHandlers;
  variant: "overview" | "full";
}) {
  const courses = useCourseOptions(null);
  const specialisations = useSpecialisationOptions(field.form.course_id || null);
  const intakes = useIntakeOptions();

  const courseOptions = withCurrent(
    courses.options,
    String(student.course_id ?? ""),
    student.course_title,
  );
  const specialisationOptions = withCurrent(
    specialisations.options,
    // Only keep the stored specialisation while the stored course is selected.
    field.form.course_id === String(student.course_id ?? "")
      ? String(student.specialisation_id ?? "")
      : "",
    student.specialisation_title,
  );
  const intakeOptions = withCurrent(
    intakes.options,
    String(student.session_id ?? ""),
    student.session_title,
  );

  return (
    <>
      <LockedField
        label="University"
        value={dash(student.university_title)}
        note="Follows the selected course."
      />
      <SelectField {...field} name="course_id" label="Course" options={courseOptions} clearable />
      <SelectField
        {...field}
        name="specialisation_id"
        label="Specialisation"
        options={specialisationOptions}
        clearable
        disabled={!field.form.course_id}
      />
      <SelectField {...field} name="session_id" label="Session" options={intakeOptions} clearable />
      {variant === "full" && (
        <>
          <TextField {...field} name="mode" label="Mode" placeholder="e.g. Online" />
          <TextField {...field} name="abc_id" label="ABC ID" />
          <TextField {...field} name="enrollment_id" label="Enrollment ID" />
        </>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ *
 * Current Status — admission status editable; the fee figures are computed
 * from the ledger (Finance tab) and shown locked.
 * ------------------------------------------------------------------ */

const STATUS_KEYS = ["admission_status"] as const;

export function CurrentStatusCard({ student }: { student: ApiStudentDetail }) {
  const editor = useCardEditor(student);
  const { field } = editor;
  const finance = student.finance;
  const total = finance?.total ?? 0;
  const paid = finance?.paid ?? 0;
  const collection = total > 0 ? Math.round((paid / total) * 100) : 0;

  const view = (
    <>
      <InfoRow label="Status" value={<StatusBadge label={student.admission_status_label} />} />
      <InfoRow label="Fee Collection" value={total > 0 ? `${collection}%` : "—"} />
      <InfoRow label="Paid" value={formatINR(finance?.paid)} />
      <InfoRow label="Outstanding" value={formatINR(finance?.outstanding)} />
      <InfoRow label="Fee installments" value={String(finance?.installment_count ?? 0)} />
    </>
  );

  const form = (
    <>
      <SelectField {...field} name="admission_status" label="Status" options={STATUS_OPTIONS} />
      <LockedField
        label="Fee Collection"
        value={total > 0 ? `${collection}%` : "—"}
        note="Managed in the Finance tab."
      />
      <LockedField label="Paid" value={formatINR(finance?.paid)} />
      <LockedField label="Outstanding" value={formatINR(finance?.outstanding)} />
      <LockedField label="Fee installments" value={String(finance?.installment_count ?? 0)} />
    </>
  );

  return (
    <EditableCard
      title="Current Status"
      icon={Activity}
      editor={editor}
      keys={STATUS_KEYS}
      view={view}
      form={form}
    />
  );
}
