import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Tags,
  Plus,
  Pencil,
  Trash2,
  Loader2,
  AlertTriangle,
  FileText,
  Info,
  Search,
} from "lucide-react";
import { ApiError } from "@/lib/api";
import {
  listDocumentTypes,
  createDocumentType,
  updateDocumentType,
  deleteDocumentType,
  masterSettingsKeys,
  type DocumentTypeOption,
} from "@/lib/api/master-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/administration/document-types")({
  head: () => ({ meta: [{ title: "Document Types — upCarrera" }] }),
  component: DocumentTypesPage,
});

// student_document.label is VarChar(50); the API enforces the same limit.
const MAX_TITLE_LENGTH = 50;

function DocumentTypesPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<DocumentTypeOption | null>(null);
  const [title, setTitle] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<DocumentTypeOption | null>(null);

  const typesQuery = useQuery({
    queryKey: masterSettingsKeys.documentTypes,
    queryFn: () => listDocumentTypes(),
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (typesQuery.data?.items ?? []).filter(
      (t) => !q || (t.title ?? "").toLowerCase().includes(q),
    );
  }, [typesQuery.data, search]);

  // The checklist reads the master-settings key; the student "Add document"
  // dialog (profile-documents.tsx) reads ["catalog", "document-types"]. Refresh
  // both so a change here shows up in each immediately.
  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: masterSettingsKeys.documentTypes }),
      qc.invalidateQueries({ queryKey: ["catalog", "document-types"] }),
    ]);

  const saveMutation = useMutation({
    mutationFn: (payload: { id: number | null; title: string }) =>
      payload.id == null
        ? createDocumentType(payload.title)
        : updateDocumentType(payload.id, payload.title),
    onSuccess: () => {
      toast.success(editing == null ? "Document type added." : "Document type renamed.");
      setDialogOpen(false);
      invalidate();
    },
    onError: (err) =>
      toast.error(err instanceof ApiError ? err.message : "Could not save the document type."),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteDocumentType(id),
    onSuccess: () => {
      toast.success("Document type removed.");
      setConfirmDelete(null);
      invalidate();
    },
    onError: (err) => {
      // In-use refusals come back as a readable sentence from the API.
      toast.error(err instanceof ApiError ? err.message : "Could not remove the document type.");
      setConfirmDelete(null);
    },
  });

  const openCreate = () => {
    setEditing(null);
    setTitle("");
    setDialogOpen(true);
  };

  const openEdit = (row: DocumentTypeOption) => {
    setEditing(row);
    setTitle(row.title ?? "");
    setDialogOpen(true);
  };

  const submit = () => {
    const trimmed = title.trim();
    if (!trimmed) {
      toast.error("Enter a title for the document type.");
      return;
    }
    if (trimmed.length > MAX_TITLE_LENGTH) {
      toast.error(`Title must be ${MAX_TITLE_LENGTH} characters or fewer.`);
      return;
    }
    const clash = (typesQuery.data?.items ?? []).some(
      (t) => t.id !== editing?.id && (t.title ?? "").trim().toLowerCase() === trimmed.toLowerCase(),
    );
    if (clash) {
      toast.error(`A document type called "${trimmed}" already exists.`);
      return;
    }
    saveMutation.mutate({ id: editing?.id ?? null, title: trimmed });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Master Settings
          </div>
          <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            <Tags className="h-6 w-6 text-primary" /> Document Types
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            The labels offered when a document is uploaded to a student profile and used by the
            Document Checklist. Add a label such as “ABC ID” here and it appears in those lists
            straight away.
          </p>
        </div>
        <Button onClick={openCreate}>
          <Plus className="h-4 w-4" /> Add document type
        </Button>
      </div>

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search document types"
          aria-label="Search document types"
          className="pl-9"
        />
      </div>

      <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
        {typesQuery.isLoading ? (
          <div className="flex items-center justify-center py-16 text-muted-foreground">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : typesQuery.isError ? (
          <div className="flex items-center gap-2 px-6 py-10 text-sm text-muted-foreground">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            {typesQuery.error instanceof ApiError
              ? typesQuery.error.message
              : "Could not load the document types."}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            <div className="grid h-14 w-14 place-items-center rounded-2xl bg-muted">
              <FileText className="h-6 w-6 text-muted-foreground" />
            </div>
            <div className="text-sm font-semibold text-foreground">
              {search.trim() ? "No document types match your search" : "No document types yet"}
            </div>
            {!search.trim() && (
              <Button variant="outline" size="sm" onClick={openCreate}>
                <Plus className="h-4 w-4" /> Add document type
              </Button>
            )}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">#</TableHead>
                <TableHead>Title</TableHead>
                <TableHead className="w-28 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="text-muted-foreground">{row.id}</TableCell>
                  <TableCell className="font-medium text-foreground">
                    {row.title ?? `Type ${row.id}`}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => openEdit(row)}
                        aria-label={`Rename ${row.title ?? "document type"}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setConfirmDelete(row)}
                        className="text-destructive hover:text-destructive"
                        aria-label={`Delete ${row.title ?? "document type"}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      {/* Create / rename dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing == null ? "Add document type" : "Rename document type"}</DialogTitle>
            <DialogDescription>
              {editing == null
                ? "The title staff will see in the document type list."
                : "Renaming does not change documents already uploaded under the old title."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="dt-title">Title</Label>
            <Input
              id="dt-title"
              value={title}
              maxLength={MAX_TITLE_LENGTH}
              autoFocus
              placeholder="e.g. ABC ID"
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
            />
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={saveMutation.isPending}>
              {saveMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {editing == null ? "Add document type" : "Save changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <Dialog open={confirmDelete != null} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this document type?</DialogTitle>
            <DialogDescription>
              <span className="inline-flex items-center gap-1.5">
                <Info className="h-3.5 w-3.5" />
                “{confirmDelete?.title}” will no longer be offered when uploading documents. A type
                that is on a checklist or already used by uploaded documents cannot be deleted.
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => confirmDelete && deleteMutation.mutate(confirmDelete.id)}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
