// Documents tab of the student profile (QA ST01) — now upload / view / change.
//
// It lists the student's documents (GET /students/:id/documents — student_document
// rows keyed on the users id, plus rows uploaded with the linked application) and
// lets staff manage the files, as Sharon asked ("Upload, view, edit/change"):
//   • Upload   — fill an empty slot (a row shown "Not uploaded")
//   • Change   — replace an uploaded file, keeping the row's label/class
//     both go through PATCH /candidates/documents/:id (multipart) — the sanctioned
//     replace route that operates on ANY student_document row by its id, record-
//     access scoped, preserving the file's storage class (see FilesService).
//   • Add document — a new typed document via POST /files/student-document.
//   • View     — open an image/PDF inline; Download — save the file.
// Upload/Change/Add need crm:applications.edit (Super Admin bypasses); a 403 is
// surfaced as a clear message. Files download through the authenticated
// GET /files/student-document/:id/download.

import { useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  Eye,
  FileText,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { apiFileBlobUrl, apiGet, apiPost, apiUpload, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ApiStudentDocument } from "./profile-types";
import { EmptyInline, SectionCard, TabError, TabLoading, errorText, formatDateTime } from "./profile-ui";

interface DocType {
  id: number;
  title: string | null;
}

const MAX_BYTES = 15 * 1024 * 1024;
const ACCEPT = "image/*,application/pdf";

/** Extensions we can show inline; everything else is offered as a download. */
const PREVIEW_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  pdf: "application/pdf",
};

function fileName(path: string | null): string {
  if (!path) return "";
  const parts = path.split("/");
  return parts[parts.length - 1] ?? path;
}

function previewType(path: string | null): string | null {
  const ext = fileName(path).split(".").pop()?.toLowerCase() ?? "";
  return PREVIEW_TYPES[ext] ?? null;
}

/** A light client-side guard; the server has no type/size limit of its own. */
function validateFile(file: File): string | null {
  if (file.size === 0) return "That file is empty.";
  if (file.size > MAX_BYTES) return "File is too large (max 15 MB).";
  const okType = file.type.startsWith("image/") || file.type === "application/pdf";
  if (file.type && !okType) return "Please choose an image or PDF file.";
  return null;
}

function uploadError(err: unknown): string {
  if (err instanceof ApiError && err.status === 403) {
    return "You don't have permission to change documents.";
  }
  return errorText(err, "The upload failed. Please try again.");
}

/** Longest title POST /document-types accepts (CreateDocumentTypeDto). */
const DOCUMENT_TYPE_MAX = 50;

function newTypeError(err: unknown): string {
  if (err instanceof ApiError && err.status === 403) {
    return "Only an Admin can add a document type. Ask one to add it under Administration → Document Types.";
  }
  return errorText(err, "Couldn't add that type. Please try again.");
}

async function downloadDocument(doc: ApiStudentDocument): Promise<void> {
  const url = await apiFileBlobUrl(`/files/student-document/${doc.student_document_id}/download`);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName(doc.file) || `document-${doc.student_document_id}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function viewDocument(doc: ApiStudentDocument): Promise<void> {
  const type = previewType(doc.file);
  if (!type) {
    // Not a previewable type — save it instead.
    await downloadDocument(doc);
    return;
  }
  const url = await apiFileBlobUrl(
    `/files/student-document/${doc.student_document_id}/download`,
    undefined,
    type,
  );
  const win = window.open(url, "_blank", "noopener,noreferrer");
  if (!win) {
    // Popup blocked — fall back to a user-gesture download of the typed blob.
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  // Keep the URL alive long enough for the new tab to load it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function DocumentsTab({
  studentId,
  studentUserId,
}: {
  /** The numeric students PK — what GET /students/:id/documents takes. */
  studentId: number;
  /** The student's users id — what a new student_document row is keyed on. */
  studentUserId: number;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["student-detail", studentId, "documents"],
    queryFn: () => apiGet<ApiStudentDocument[]>(`/students/${studentId}/documents`),
  });
  const [busyId, setBusyId] = useState<number | null>(null);
  const [viewingId, setViewingId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["student-detail", studentId, "documents"] });

  if (query.isLoading) return <TabLoading label="Loading documents…" />;
  if (query.isError) {
    return (
      <TabError
        message={errorText(query.error, "The documents could not be loaded.")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  const docs = query.data ?? [];

  // Upload into an empty slot, or replace an uploaded file — same row, same label.
  const putFile = async (doc: ApiStudentDocument, file: File) => {
    const err = validateFile(file);
    if (err) {
      toast.error(err);
      return;
    }
    setBusyId(doc.student_document_id);
    try {
      const fd = new FormData();
      fd.append("file", file);
      await apiUpload(`/candidates/documents/${doc.student_document_id}`, fd, "PATCH");
      await invalidate();
      toast.success(doc.file ? "Document updated" : "Document uploaded");
    } catch (e) {
      toast.error(uploadError(e));
    } finally {
      setBusyId(null);
    }
  };

  const view = async (doc: ApiStudentDocument) => {
    setViewingId(doc.student_document_id);
    try {
      await viewDocument(doc);
    } catch (e) {
      toast.error(docOpenError(e));
    } finally {
      setViewingId(null);
    }
  };

  const download = async (doc: ApiStudentDocument) => {
    setDownloadingId(doc.student_document_id);
    try {
      await downloadDocument(doc);
    } catch (e) {
      toast.error(docOpenError(e));
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <SectionCard
      title={`Documents (${docs.length})`}
      icon={FolderOpen}
      action={
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-semibold text-foreground transition hover:bg-muted"
        >
          <Plus className="h-3.5 w-3.5" />
          Add document
        </button>
      }
    >
      {docs.length === 0 ? (
        <EmptyInline label="No document uploaded yet. Use “Add document” to upload one." />
      ) : (
        <ul className="divide-y divide-border/60">
          {docs.map((d) => {
            const busy = busyId === d.student_document_id;
            return (
              <li key={d.student_document_id} className="flex flex-wrap items-center gap-3 py-3">
                <div
                  className={cn(
                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                    d.file ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                  )}
                >
                  <FileText className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-foreground">
                    {d.label?.trim() || "Untitled document"}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {formatDateTime(d.created_at)}
                    {d.uploaded_by_name ? ` · by ${d.uploaded_by_name}` : ""}
                    {d.source === "application" ? " · uploaded with the application" : ""}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {d.file ? (
                    <>
                      <ActionButton
                        onClick={() => void view(d)}
                        busy={viewingId === d.student_document_id}
                        icon={Eye}
                        label="View"
                      />
                      <ActionButton
                        onClick={() => void download(d)}
                        busy={downloadingId === d.student_document_id}
                        icon={Download}
                        label="Download"
                      />
                      <UploadFileButton
                        label="Change"
                        icon={RefreshCw}
                        busy={busy}
                        onFile={(file) => void putFile(d, file)}
                      />
                    </>
                  ) : (
                    <>
                      <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
                        Not uploaded
                      </span>
                      <UploadFileButton
                        label="Upload"
                        icon={Upload}
                        busy={busy}
                        primary
                        onFile={(file) => void putFile(d, file)}
                      />
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <AddDocumentDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        studentUserId={studentUserId}
        onAdded={() => void invalidate()}
      />
    </SectionCard>
  );
}

function docOpenError(err: unknown): string {
  return err instanceof ApiError && err.status === 404
    ? "This file isn't stored on this server. It may have been uploaded to the old CRM and not copied across."
    : errorText(err, "The file could not be opened.");
}

/* ---------------- controls ---------------- */

function ActionButton({
  onClick,
  busy,
  icon: Icon,
  label,
}: {
  onClick: () => void;
  busy: boolean;
  icon: typeof Download;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted disabled:opacity-60"
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
      {label}
    </button>
  );
}

/** A file picker styled as a button (a label wrapping a hidden <input type=file>). */
function UploadFileButton({
  label,
  icon: Icon,
  busy,
  primary,
  onFile,
}: {
  label: string;
  icon: typeof Upload;
  busy: boolean;
  primary?: boolean;
  onFile: (file: File) => void;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
        busy && "pointer-events-none opacity-60",
        primary
          ? "bg-accent text-accent-foreground shadow hover:bg-accent-hover"
          : "border border-border bg-surface text-foreground hover:bg-muted",
      )}
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
      {label}
      <input
        id={id}
        type="file"
        accept={ACCEPT}
        className="hidden"
        disabled={busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // allow re-selecting the same file
          if (file) onFile(file);
        }}
      />
    </label>
  );
}

/* ---------------- add dialog ---------------- */

function AddDocumentDialog({
  open,
  onClose,
  studentUserId,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  studentUserId: number;
  onAdded: () => void;
}) {
  const types = useQuery({
    queryKey: ["catalog", "document-types"],
    queryFn: () => apiGet<{ items: DocType[] }>("/document-types", { limit: 500 }),
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });
  const [typeId, setTypeId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingType, setAddingType] = useState(false);
  const [newType, setNewType] = useState("");

  // Reset the form each time the dialog opens.
  useEffect(() => {
    if (open) {
      setTypeId("");
      setFile(null);
      setBusy(false);
      setError(null);
      setAddingType(false);
      setNewType("");
    }
  }, [open]);

  const typeOptions = (types.data?.items ?? [])
    .filter((t) => (t.title ?? "").trim() !== "")
    .map((t) => ({ value: String(t.id), label: t.title as string }));

  /**
   * Create a label without leaving the dialog (Sharon, 29 Dec: "the option to add own label
   * isn't visible"). The screen for this lives under Administration → Document Types, which
   * meant abandoning a half-filled upload to go and make one. Permission is left to the
   * server (POST /document-types needs crm:catalog.manage); a 403 comes back as a sentence.
   */
  const createType = async () => {
    const title = newType.trim();
    setError(null);
    if (!title) {
      setError("Type a name for the new document type.");
      return;
    }
    if (typeOptions.some((o) => o.label.trim().toLowerCase() === title.toLowerCase())) {
      setError("That document type already exists — pick it from the list.");
      return;
    }
    setBusy(true);
    try {
      const created = await apiPost<{ id?: number; data?: { id?: number } }>("/document-types", {
        title,
      });
      const { items } = await types.refetch().then((r) => r.data ?? { items: [] });
      const id =
        created?.id ??
        created?.data?.id ??
        items.find((t) => (t.title ?? "").trim().toLowerCase() === title.toLowerCase())?.id;
      if (id != null) setTypeId(String(id));
      setAddingType(false);
      setNewType("");
      toast.success("Document type added", { description: title });
    } catch (e) {
      setError(newTypeError(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setError(null);
    if (!typeId) {
      setError("Choose a document type.");
      return;
    }
    if (!file) {
      setError("Choose a file to upload.");
      return;
    }
    const invalid = validateFile(file);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("student_id", String(studentUserId));
      fd.append("document_type_id", typeId);
      await apiUpload("/files/student-document", fd, "POST");
      toast.success("Document added");
      onAdded();
      onClose();
    } catch (e) {
      setError(uploadError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold">Add document</DialogTitle>
          <DialogDescription>Pick a type and choose an image or PDF to upload.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div>
            <Label className="text-xs font-semibold">Document type</Label>
            <Select value={typeId || undefined} onValueChange={setTypeId} disabled={busy}>
              <SelectTrigger className="mt-1.5 h-9 text-sm">
                <SelectValue
                  placeholder={types.isLoading ? "Loading types…" : "Select a document type"}
                />
              </SelectTrigger>
              <SelectContent>
                {typeOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {addingType ? (
              <div className="mt-2 flex items-center gap-2">
                <input
                  autoFocus
                  value={newType}
                  maxLength={DOCUMENT_TYPE_MAX}
                  disabled={busy}
                  onChange={(e) => setNewType(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void createType();
                    }
                    if (e.key === "Escape") setAddingType(false);
                  }}
                  placeholder="New document type"
                  className="h-9 flex-1 rounded-md border px-2.5 text-sm"
                />
                <button
                  type="button"
                  onClick={() => void createType()}
                  disabled={busy}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-foreground shadow transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddingType(false);
                    setNewType("");
                  }}
                  disabled={busy}
                  className="inline-flex h-9 items-center rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-foreground transition hover:bg-muted disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setAddingType(true)}
                className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline disabled:opacity-50"
              >
                <Plus className="h-3 w-3" /> Add a new type
              </button>
            )}
          </div>

          <div>
            <Label htmlFor="add-doc-file" className="text-xs font-semibold">
              File
            </Label>
            <input
              id="add-doc-file"
              type="file"
              accept={ACCEPT}
              disabled={busy}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="mt-1.5 block w-full text-sm text-foreground file:mr-3 file:rounded-lg file:border file:border-border file:bg-surface file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-foreground hover:file:bg-muted"
            />
            {file && (
              <p className="mt-1 truncate text-[11px] text-muted-foreground">
                {file.name} · {(file.size / 1024 / 1024).toFixed(2)} MB
              </p>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300"
            >
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground shadow transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {busy ? "Uploading…" : "Upload"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
