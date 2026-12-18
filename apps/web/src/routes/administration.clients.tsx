import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api";
import {
  createClient,
  listClients,
  updateClient,
  type ClientRow,
} from "@/lib/api/clients";
import {
  AlertTriangle,
  Building2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Mail,
  Pencil,
  Phone,
  Plus,
  RefreshCcw,
  Search,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/administration/clients")({
  head: () => ({ meta: [{ title: "Clients — upCarrera" }] }),
  component: ClientsPage,
});

const PAGE_SIZE = 10;
const MIN_PASSWORD_LENGTH = 8;
const EMPTY = "—";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const text = (v: string | null | undefined) => (v && v.trim() !== "" ? v : EMPTY);
const isActive = (c: ClientRow) => Number(c.status) === 1;

function ClientsPage() {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [openAdd, setOpenAdd] = useState(false);
  const [editTarget, setEditTarget] = useState<ClientRow | null>(null);

  // Search is resolved server-side across all pages; debounce so one request
  // fires per pause, and jump back to page 1 when the settled term changes.
  const debouncedSearch = useDebouncedValue(search.trim());
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: ["clients", "list", { page, limit: PAGE_SIZE, q: debouncedSearch }],
    queryFn: () =>
      listClients({ page, limit: PAGE_SIZE, ...(debouncedSearch ? { q: debouncedSearch } : {}) }),
  });

  const rows = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Administration
          </div>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Clients
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage B2B clients &amp; their login access.
          </p>
        </div>
        <button
          onClick={() => setOpenAdd(true)}
          className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover"
        >
          <Plus className="h-4 w-4" />
          Add Client
        </button>
      </div>

      {/* Search */}
      <div className="rounded-2xl border border-border bg-surface p-4 shadow-card">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-9 pl-9 text-sm"
            placeholder="Search by name, business, email or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="text-sm font-semibold text-foreground">
            {isLoading ? "Loading…" : `${total.toLocaleString()} clients`}
            {isFetching && !isLoading && (
              <RefreshCcw className="ml-2 inline h-3.5 w-3.5 animate-spin text-muted-foreground/60 align-text-bottom" />
            )}
          </div>
          <div className="text-xs text-muted-foreground">
            Sorted by <span className="font-medium text-foreground">Created Date</span> · Newest first
          </div>
        </div>

        <div className="overflow-x-auto scrollbar-thin">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <RefreshCcw className="h-8 w-8 animate-spin text-muted-foreground/50" />
              <div className="text-sm font-semibold text-foreground">Loading clients…</div>
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <AlertTriangle className="h-10 w-10 text-red-500/60" />
              <div className="text-sm font-semibold text-foreground">Couldn’t load clients</div>
              <div className="text-xs text-muted-foreground">
                {error instanceof Error ? error.message : "Please try again."}
              </div>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <Building2 className="h-10 w-10 text-muted-foreground/50" />
              <div className="text-sm font-semibold text-foreground">No clients found</div>
              <div className="text-xs text-muted-foreground">
                Try a different search, or add a new client.
              </div>
            </div>
          ) : (
            <table className="w-full min-w-[900px] border-collapse text-sm">
              <thead className="sticky top-0 z-10 bg-muted/60 backdrop-blur">
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-semibold">Client</th>
                  <th className="px-4 py-2.5 font-semibold">Business</th>
                  <th className="px-4 py-2.5 font-semibold">Phone</th>
                  <th className="px-4 py-2.5 font-semibold">Email</th>
                  <th className="px-4 py-2.5 font-semibold">Location</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr
                    key={c.id}
                    className="group border-b border-border last:border-0 transition hover:bg-muted/40"
                  >
                    <td className="px-4 py-3">
                      <div className="text-sm font-semibold text-foreground">{text(c.name)}</div>
                      <div className="text-xs text-muted-foreground">@{text(c.username)}</div>
                    </td>
                    <td className="px-4 py-3 text-sm text-foreground">
                      {text(c.profile?.business_name)}
                    </td>
                    <td className="px-4 py-3 text-sm text-muted-foreground whitespace-nowrap">
                      {text(c.phone)}
                    </td>
                    <td className="px-4 py-3 text-sm text-muted-foreground">{text(c.email)}</td>
                    <td className="px-4 py-3 text-sm text-muted-foreground">
                      {[c.profile?.city, c.profile?.state].filter(Boolean).join(", ") || EMPTY}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset whitespace-nowrap",
                          isActive(c)
                            ? "bg-emerald-500/10 text-emerald-700 ring-emerald-500/20"
                            : "bg-slate-500/10 text-slate-600 ring-slate-500/20",
                        )}
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            isActive(c) ? "bg-emerald-500" : "bg-slate-500",
                          )}
                        />
                        {isActive(c) ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          title="Edit"
                          onClick={() => setEditTarget(c)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition hover:border-border hover:bg-background hover:text-foreground"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
          <div>
            Showing{" "}
            <span className="font-semibold text-foreground">
              {total === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1}
            </span>{" "}
            –{" "}
            <span className="font-semibold text-foreground">
              {Math.min(currentPage * PAGE_SIZE, total)}
            </span>{" "}
            of <span className="font-semibold text-foreground">{total}</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2 font-medium text-foreground hover:bg-muted disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </button>
            <span className="px-2 font-medium text-foreground">
              Page {currentPage} / {totalPages}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2 font-medium text-foreground hover:bg-muted disabled:opacity-40"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      <ClientDialog
        open={openAdd}
        client={null}
        onClose={() => setOpenAdd(false)}
      />
      <ClientDialog
        open={!!editTarget}
        client={editTarget}
        onClose={() => setEditTarget(null)}
      />
    </div>
  );
}

/* ---------------- Add / Edit Client Dialog ---------------- */

function ClientDialog({
  open,
  client,
  onClose,
}: {
  open: boolean;
  client: ClientRow | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const editing = client !== null;
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [commission, setCommission] = useState("");
  const [status, setStatus] = useState<"Active" | "Inactive">("Active");
  const [pwd, setPwd] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);

  // Reset / prefill each time the dialog opens. The password is never prefilled.
  useEffect(() => {
    if (!open) return;
    setName(client?.name ?? "");
    setUsername(client?.username ?? "");
    setBusinessName(client?.profile?.business_name ?? "");
    setPhone(client?.phone ?? "");
    setEmail(client?.email ?? "");
    setCity(client?.profile?.city ?? "");
    setState(client?.profile?.state ?? "");
    setCommission(client?.profile?.commission_model ?? "");
    setStatus(client && !isActive(client) ? "Inactive" : "Active");
    setPwd("");
    setConfirm("");
    setShow(false);
  }, [open, client]);

  const submit = async () => {
    if (name.trim() === "") {
      toast.error("Enter the client's name.");
      return;
    }
    if (username.trim() === "") {
      toast.error("Enter a username.");
      return;
    }
    if (email.trim() !== "" && !EMAIL_RE.test(email.trim())) {
      toast.error("Enter a valid email address.");
      return;
    }
    // On create a password is required; on edit it is optional (blank = keep).
    if (!editing || pwd !== "") {
      if (pwd.length < MIN_PASSWORD_LENGTH) {
        toast.error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        return;
      }
      if (pwd !== confirm) {
        toast.error("Passwords do not match.");
        return;
      }
    }
    const body = {
      name: name.trim(),
      username: username.trim(),
      phone: phone.trim() || undefined,
      email: email.trim() || undefined,
      business_name: businessName.trim() || undefined,
      city: city.trim() || undefined,
      state: state.trim() || undefined,
      commission_model: commission.trim() || undefined,
      status: status === "Active" ? 1 : 0,
    };
    setSaving(true);
    try {
      if (editing && client) {
        await updateClient(client.id, { ...body, ...(pwd !== "" ? { password: pwd } : {}) });
      } else {
        await createClient({ ...body, password: pwd });
      }
      await queryClient.invalidateQueries({ queryKey: ["clients"] });
      toast.success(
        editing
          ? `${name.trim()} updated.${pwd !== "" ? " Password changed." : ""}`
          : `${name.trim()} added. Share the password with them privately.`,
      );
      onClose();
    } catch (err) {
      toast.error(
        err instanceof ApiError
          ? err.message
          : editing
            ? "Couldn't update the client."
            : "Couldn't create the client.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !saving && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit Client" : "Add Client"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Contact name" />
            </Field>
            <Field label="Business Name">
              <Input
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="Company / consultancy"
              />
            </Field>
            <Field label="Mobile Number">
              <div className="relative">
                <Phone className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="pl-9"
                  placeholder="+91 98765 43210"
                />
              </div>
            </Field>
            <Field label="Email Address">
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="pl-9"
                  type="email"
                  placeholder="client@example.com"
                />
              </div>
            </Field>
            <Field label="City">
              <Input value={city} onChange={(e) => setCity(e.target.value)} />
            </Field>
            <Field label="State">
              <Input value={state} onChange={(e) => setState(e.target.value)} />
            </Field>
            <Field label="Commission Model" className="sm:col-span-2">
              <Input value={commission} onChange={(e) => setCommission(e.target.value)} />
            </Field>
            <Field label="Username">
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field label="Account Status">
              <div className="flex gap-2">
                {(["Active", "Inactive"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatus(s)}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition",
                      status === s
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-surface text-foreground hover:bg-muted",
                    )}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        s === "Active" ? "bg-emerald-500" : "bg-slate-500",
                      )}
                    />
                    {s}
                  </button>
                ))}
              </div>
            </Field>
            <Field label={editing ? "New Password (optional)" : "Password"}>
              <div className="relative">
                <Input
                  type={show ? "text" : "password"}
                  value={pwd}
                  onChange={(e) => setPwd(e.target.value)}
                  placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                  className="pr-10"
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  onClick={() => setShow((v) => !v)}
                  aria-label={show ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </Field>
            <Field label="Confirm Password">
              <Input
                type={show ? "text" : "password"}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Re-enter password"
                autoComplete="new-password"
              />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">
            {editing
              ? "Leave the password blank to keep the current one. "
              : ""}
            Clients are not emailed automatically — share the password with them privately. They can
            change it after signing in.
          </p>
        </div>

        <DialogFooter>
          <button
            onClick={onClose}
            disabled={saving}
            className="inline-flex items-center rounded-lg border border-border bg-surface px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-60"
          >
            {!editing && <Plus className="h-4 w-4" />}
            {saving ? "Saving…" : editing ? "Save Changes" : "Create Client"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}
