import { createFileRoute, Link } from "@tanstack/react-router";
import { UserAvatar } from "@/components/ui/user-avatar";
import { useIsCounsellor } from "@/components/counsellor/use-is-counsellor";
import { CounsellorEnrollments } from "@/components/counsellor/screens/enrollments";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet } from "@/lib/api";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  Download,
  Search,
  Filter,
  RefreshCcw,
  Eye,
  Pencil,
  Phone,
  PhoneCall,
  PhoneOff,
  Loader2,
  MessageCircle,
  X,
  CalendarDays,
  Users,
  ChevronLeft,
  ChevronRight,
  Hash,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useStartCall, type CallHealth } from "@/components/calls/calls-ui";
import { StudentEditDialog } from "@/components/students/student-edit-dialog";
import { whatsappLink } from "@/components/students/student-contact";
import { downloadCsv, toCsv } from "@/components/applications/export-csv";
import { STUDENT_EXPORT_COLUMNS, fetchAllStudents } from "@/components/students/student-export";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  STATUS_DOT,
  STATUS_ICONS,
  STATUS_ORDER,
  STATUS_STYLES,
  type StudentStatus,
} from "@/lib/students-data";
import {
  useUniversityOptions,
  useCourseOptions,
  useIntakeOptions,
  useCounsellorOptions,
  useTeamOptions,
  useGroupOptions,
} from "@/components/applications/catalogs";
import { FilterSelect as CatalogSelect } from "@/components/applications/list-bits";
import { useAccess, canFilterByOwner } from "@/components/applications/use-access";

export const Route = createFileRoute("/students/students/")({
  head: () => ({ meta: [{ title: "Students — upCarrera" }] }),
  component: StudentsRoute,
});

// --- Live API wiring (GET /api/students) ---------------------------------
// Each list item is the raw `students` row decorated by the API with its joined
// display fields: name/email/phone/profile_picture (from users), consultant_name
// (from users), course_title + university_title (course -> university) and a
// human admission_status_label. We render those real values directly — no #id
// fallbacks. The list response also carries `counts.by_status`, which drives the
// KPI cards (live, no mock seed).
interface ApiStudentRow {
  id: number | string;
  student_id: number | string | null;
  enrollment_id: string | null;
  application_id: number | string | null;
  admission_status: number | string | null;
  admission_status_label: string | null;
  course_id: number | string | null;
  consultant_id: number | string | null;
  enrollment_date: string | null;
  created_at: string | null;
  whatsapp_no: string | null;
  // Decorated display fields (joined server-side).
  name: string | null;
  email: string | null;
  phone: string | null;
  dial_code: number | null;
  profile_picture: string | null;
  consultant_name: string | null;
  course_title: string | null;
  university_title: string | null;
  specialisation_title: string | null;
  session_title: string | null;
}

interface StatusCounts {
  total: number;
  by_status: Record<string, number>;
}

interface StudentsListResponse {
  items: ApiStudentRow[];
  total: number;
  page: number;
  limit: number;
  counts: StatusCounts;
}

// students.admission_status (Int code) -> UI status label. Source of truth is the
// API's ADMISSION_STATUS_LABELS (apps/api/src/students/students.service.ts):
// 0:Pending 1:In Progress 2:Enrolled 3:Passed Out 4:Dropout 5:Cancelled.
const STATUS_TO_CODE: Record<StudentStatus, string> = {
  Pending: "0",
  "In Progress": "1",
  Enrolled: "2",
  "Passed Out": "3",
  Dropout: "4",
  Cancelled: "5",
};

// A decorated row, normalised for rendering (real values, blank-safe).
interface StudentRow {
  rowId: string;
  /** students.id — what /students/:id takes. Never the display id. */
  numericId: number;
  displayId: string;
  name: string;
  email: string;
  phone: string;
  profilePicture: string | null;
  university: string;
  course: string;
  enrollmentDate: string;
  coordinator: string;
  status: StudentStatus;
  /** https://wa.me/<number>, or null when no usable number is on file. */
  whatsappUrl: string | null;
}

const EMPTY = "—";

function asText(value: string | null | undefined): string {
  return value != null && String(value).trim() !== "" ? String(value) : EMPTY;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

// admission_status_label is already a human label; coerce to a known UI status so
// the badge styling/order resolves. Falls back to "Pending" for unmapped codes.
function toStudentStatus(label: string | null | undefined): StudentStatus {
  const match = STATUS_ORDER.find((s) => s === label);
  return match ?? "Pending";
}

function formatDate(value: string | null): string {
  if (!value) return EMPTY;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function mapApiRow(r: ApiStudentRow): StudentRow {
  const displayId =
    r.enrollment_id != null && String(r.enrollment_id).trim() !== ""
      ? String(r.enrollment_id)
      : `STU-${r.student_id ?? r.id}`;
  return {
    rowId: String(r.id),
    numericId: Number(r.id),
    displayId,
    name: asText(r.name),
    email: asText(r.email),
    phone: r.phone != null ? String(r.phone) : "",
    profilePicture: r.profile_picture && String(r.profile_picture).trim() !== "" ? String(r.profile_picture) : null,
    university: asText(r.university_title),
    course: asText(r.course_title),
    enrollmentDate: formatDate(r.enrollment_date ?? r.created_at),
    coordinator: asText(r.consultant_name),
    status: toStudentStatus(r.admission_status_label),
    whatsappUrl: whatsappLink(r.whatsapp_no, r.phone, r.dial_code),
  };
}

function StudentsPage() {
  const [statusFilter, setStatusFilter] = useState<StudentStatus | "All">("All");
  const [search, setSearch] = useState("");
  const [stuId, setStuId] = useState("");
  const [phone, setPhone] = useState("");
  // Catalog filters (Sharon's request ST05): mirror the Applications list so the
  // Students tab narrows by the same university / course / intake / counsellor /
  // team / group. Each holds the entity id as a string ("" = All); they are sent
  // as ids and answered server-side, so they reach every student, not just the page.
  const [universityId, setUniversityId] = useState("");
  const [courseId, setCourseId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [consultantId, setConsultantId] = useState("");
  const [teamId, setTeamId] = useState("");
  const [groupId, setGroupId] = useState("");
  // Enrolment-date range (Sharon: day/month-wise access). YYYY-MM-DD from <input type="date">.
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 12;

  // Owner filters (counsellor / team / group) only help roles that can own more
  // than one counsellor's rows; a single-owner counsellor never needs them. (This
  // admin list isn't shown to counsellors — they get CounsellorEnrollments — but
  // the gate keeps the two lists consistent.)
  const access = useAccess();
  const showOwnerFilters = canFilterByOwner(access.data);

  const universities = useUniversityOptions();
  const courses = useCourseOptions(universityId || null);
  const intakes = useIntakeOptions();
  const counsellors = useCounsellorOptions();
  const teams = useTeamOptions();
  const groups = useGroupOptions();

  // The text filters are answered by the server so they reach every student, not
  // just the twelve rows on screen — searching page 1 for a student on page 2 used
  // to return nothing (QA ST02). GET /students?search= matches name, email, phone
  // and the printed STU-<id>, so one term serves all three boxes; the most
  // specific one wins, and it ANDs with the status filter server-side.
  const serverSearch = stuId.trim() || phone.trim() || search.trim();
  const debouncedSearch = useDebouncedValue(serverSearch);

  // A narrowed result set has its own page 1.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  // The server-side filters, shared by the list query and the CSV export.
  const serverFilters = {
    admission_status: statusFilter === "All" ? undefined : STATUS_TO_CODE[statusFilter],
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
    ...(universityId ? { university_id: universityId } : {}),
    ...(courseId ? { course_id: courseId } : {}),
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(consultantId ? { consultant_id: consultantId } : {}),
    ...(teamId ? { team_id: teamId } : {}),
    ...(groupId ? { group_id: groupId } : {}),
    ...(fromDate ? { from_date: fromDate } : {}),
    ...(toDate ? { to_date: toDate } : {}),
  };

  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: [
      "students",
      "list",
      {
        page,
        limit: PAGE_SIZE,
        statusFilter,
        search: debouncedSearch,
        universityId,
        courseId,
        sessionId,
        consultantId,
        teamId,
        groupId,
        fromDate,
        toDate,
      },
    ],
    queryFn: () =>
      apiGet<StudentsListResponse>("/students", {
        page,
        limit: PAGE_SIZE,
        ...serverFilters,
      }),
    placeholderData: (prev) => prev,
  });

  const [editing, setEditing] = useState<StudentRow | null>(null);
  const [exporting, setExporting] = useState(false);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { rows, total } = await fetchAllStudents<StudentsListResponse>(serverFilters);
      if (rows.length === 0) {
        toast.info("No students match the current filters.");
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      downloadCsv(`students-${stamp}.csv`, toCsv(rows, STUDENT_EXPORT_COLUMNS));
      if (total > rows.length) {
        toast.warning(
          `Exported the first ${rows.length.toLocaleString()} of ${total.toLocaleString()} students. Narrow the filters to export the rest.`,
        );
      } else {
        toast.success(`Exported ${rows.length.toLocaleString()} students.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The export failed. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  const apiTotal = data?.total ?? 0;
  const allRows = useMemo(() => (data?.items ?? []).map(mapApiRow), [data]);

  // Click-to-call: only surfaced when the calling integration is configured.
  const { data: callHealth } = useQuery({
    queryKey: ["calls", "health"],
    queryFn: () => apiGet<CallHealth>("/calls/health"),
    staleTime: 5 * 60 * 1000,
  });
  const callsOn = callHealth?.configured ?? false;
  const { callingPhone, start } = useStartCall();

  // No client-side refinement of the page: the server search already matched
  // these rows, and re-filtering them here hid real matches — a STU-<id> search
  // on a student whose displayed id is the enrollment id, or a phone typed with
  // spaces — while the header still showed the server total.
  const pageRows = allRows;

  const totalPages = Math.max(1, Math.ceil(apiTotal / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);

  // Live KPI-card counts come straight from the list response's counts.by_status,
  // computed server-side over the same filtered set (no mock seed).
  const byStatus = data?.counts?.by_status;
  const countsTotal = data?.counts?.total ?? apiTotal;
  const counts = useMemo(() => {
    const m: Record<StudentStatus, number> = {
      Pending: 0,
      "In Progress": 0,
      Enrolled: 0,
      "Passed Out": 0,
      Dropout: 0,
      Cancelled: 0,
    };
    if (byStatus) {
      for (const s of STATUS_ORDER) m[s] = byStatus[s] ?? 0;
    }
    return m;
  }, [byStatus]);

  const resetFilters = () => {
    setStatusFilter("All");
    setSearch("");
    setStuId("");
    setPhone("");
    setUniversityId("");
    setCourseId("");
    setSessionId("");
    setConsultantId("");
    setTeamId("");
    setGroupId("");
    setFromDate("");
    setToDate("");
    setPage(1);
  };

  const countsLoading = isLoading;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Student Management
          </div>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Students
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage enrolled students, fee collections, support activities.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void exportCsv()}
            disabled={exporting || isLoading}
            title="Download every student matching the current filters as CSV"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-semibold text-foreground transition hover:bg-muted disabled:opacity-60"
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {exporting ? "Exporting…" : "Export CSV"}
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
        <KpiCard
          icon={Users}
          label="Total Students"
          value={countsTotal}
          loading={countsLoading}
          active={statusFilter === "All"}
          onClick={() => {
            setStatusFilter("All");
            setPage(1);
          }}
          accent="bg-primary/10 text-primary"
        />
        {STATUS_ORDER.map((s) => {
          const Icon = STATUS_ICONS[s];
          return (
            <KpiCard
              key={s}
              icon={Icon}
              label={s}
              value={counts[s]}
              loading={countsLoading}
              active={statusFilter === s}
              onClick={() => {
                setStatusFilter(statusFilter === s ? "All" : s);
                setPage(1);
              }}
              accent={cn(STATUS_DOT[s] + "/15", "text-foreground")}
              dot={STATUS_DOT[s]}
            />
          );
        })}
      </div>

      {/* Filters */}
      <div className="rounded-2xl border border-border bg-surface p-4 shadow-card">
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
          <Filter className="h-4 w-4 text-muted-foreground" />
          Filters
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <FilterInput icon={Search} placeholder="Name or email" value={search} onChange={setSearch} />
          {/* Sharon asked to keep the dedicated Student ID filter on this tab. */}
          <FilterInput icon={Hash} placeholder="Student ID" value={stuId} onChange={setStuId} />
          <FilterInput icon={Phone} placeholder="Mobile number" value={phone} onChange={setPhone} />
          <FilterSelect
            value={statusFilter}
            onChange={(v) => {
              setStatusFilter(v as StudentStatus | "All");
              setPage(1);
            }}
            options={["All", ...STATUS_ORDER]}
            placeholder="Status"
          />
          <FilterDate
            label="From date"
            value={fromDate}
            max={toDate || undefined}
            onChange={(v) => {
              setFromDate(v);
              setPage(1);
            }}
          />
          <FilterDate
            label="To date"
            value={toDate}
            min={fromDate || undefined}
            onChange={(v) => {
              setToDate(v);
              setPage(1);
            }}
          />
          <CatalogSelect
            value={universityId}
            onChange={(v) => {
              setUniversityId(v);
              setCourseId("");
              setPage(1);
            }}
            options={universities.options}
            placeholder="Universities"
            loading={universities.isLoading}
          />
          <CatalogSelect
            value={courseId}
            onChange={(v) => {
              setCourseId(v);
              setPage(1);
            }}
            options={courses.options}
            placeholder="Courses"
            loading={courses.isLoading}
          />
          <CatalogSelect
            value={sessionId}
            onChange={(v) => {
              setSessionId(v);
              setPage(1);
            }}
            options={intakes.options}
            placeholder="Intakes"
            loading={intakes.isLoading}
          />
          {showOwnerFilters && (
            <>
              <CatalogSelect
                value={consultantId}
                onChange={(v) => {
                  setConsultantId(v);
                  setPage(1);
                }}
                options={counsellors.all}
                placeholder="Counsellors"
                loading={counsellors.isLoading}
              />
              <CatalogSelect
                value={teamId}
                onChange={(v) => {
                  setTeamId(v);
                  setPage(1);
                }}
                options={teams.options}
                placeholder="Teams"
                loading={teams.isLoading}
              />
              <CatalogSelect
                value={groupId}
                onChange={(v) => {
                  setGroupId(v);
                  setPage(1);
                }}
                options={groups.options}
                placeholder="Groups"
                loading={groups.isLoading}
              />
            </>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <CalendarDays className="h-3.5 w-3.5" />
            Every filter applies server-side across all students, not just this page
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
            >
              <RefreshCcw className="h-3.5 w-3.5" />
              Reset filters
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="text-sm font-semibold text-foreground">
            {isLoading ? "Loading…" : `${apiTotal.toLocaleString()} students`}
            {statusFilter !== "All" && (
              <span className="ml-2 inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                {statusFilter}
                <button
                  onClick={() => {
                    setStatusFilter("All");
                    setPage(1);
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {isFetching && !isLoading && (
              <RefreshCcw className="ml-2 inline h-3.5 w-3.5 animate-spin text-muted-foreground/60 align-text-bottom" />
            )}
          </div>
          <div className="text-xs text-muted-foreground">
            Sorted by <span className="font-medium text-foreground">Newest</span> first
          </div>
        </div>

        <div className="overflow-x-auto scrollbar-thin">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <RefreshCcw className="h-8 w-8 animate-spin text-muted-foreground/50" />
              <div className="text-sm font-semibold text-foreground">Loading students…</div>
            </div>
          ) : isError ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <AlertTriangle className="h-10 w-10 text-red-500/60" />
              <div className="text-sm font-semibold text-foreground">Couldn’t load students</div>
              <div className="text-xs text-muted-foreground">
                {error instanceof Error ? error.message : "Please try again."}
              </div>
            </div>
          ) : pageRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
              <Users className="h-10 w-10 text-muted-foreground/50" />
              <div className="text-sm font-semibold text-foreground">No students found</div>
              <div className="text-xs text-muted-foreground">
                Try adjusting your filters or clearing them.
              </div>
            </div>
          ) : (
            <table className="w-full min-w-[1000px] border-collapse text-sm">
              <thead className="sticky top-0 z-10 bg-muted/60 backdrop-blur">
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-semibold">Student ID</th>
                  <th className="px-4 py-2.5 font-semibold">Student</th>
                  <th className="px-4 py-2.5 font-semibold">University</th>
                  <th className="px-4 py-2.5 font-semibold">Course</th>
                  <th className="px-4 py-2.5 font-semibold">Enrolled</th>
                  <th className="px-4 py-2.5 font-semibold">Consultant</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((s) => (
                  <tr
                    key={s.rowId}
                    className="group border-b border-border last:border-0 transition hover:bg-muted/40"
                  >
                    <td className="px-4 py-3">
                      <Link
                        to="/students/students/$id"
                        params={{ id: s.rowId }}
                        className="font-mono text-xs font-semibold text-primary hover:underline"
                      >
                        {s.displayId}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <UserAvatar picture={s.profilePicture} name={s.name} className="h-9 w-9" fallbackClassName="text-xs font-bold" />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-foreground">{s.name}</div>
                          <div className="truncate text-xs text-muted-foreground">{s.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-foreground">{s.university}</td>
                    <td className="px-4 py-3 text-sm text-foreground">{s.course}</td>
                    <td className="px-4 py-3 text-sm text-muted-foreground">{s.enrollmentDate}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-bold text-foreground">
                          {s.coordinator === EMPTY ? "—" : initials(s.coordinator)}
                        </div>
                        <span className="text-xs text-foreground">{s.coordinator}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset",
                          STATUS_STYLES[s.status],
                        )}
                      >
                        <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[s.status])} />
                        {s.status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        {s.phone && callsOn ? (
                          <button
                            onClick={() => start(s.phone || null)}
                            disabled={callingPhone === s.phone}
                            title={`Call ${s.phone}`}
                            aria-label={`Call ${s.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition hover:border-border hover:bg-background hover:text-emerald-600 disabled:opacity-60"
                          >
                            {callingPhone === s.phone ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <PhoneCall className="h-4 w-4" />
                            )}
                          </button>
                        ) : s.phone ? (
                          // Calling is not configured on this server: say so rather
                          // than render a button that does nothing.
                          <span
                            title="Click-to-call isn't set up on this server"
                            aria-label="Click-to-call isn't set up"
                            className="inline-flex h-8 w-8 cursor-not-allowed items-center justify-center rounded-lg text-muted-foreground/40"
                          >
                            <PhoneOff className="h-4 w-4" />
                          </span>
                        ) : null}
                        <Link
                          to="/students/students/$id"
                          params={{ id: s.rowId }}
                          title="View"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition hover:border-border hover:bg-background hover:text-foreground"
                        >
                          <Eye className="h-4 w-4" />
                        </Link>
                        <IconBtn icon={Pencil} label="Edit" onClick={() => setEditing(s)} />
                        {s.whatsappUrl && (
                          <a
                            href={s.whatsappUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Chat on WhatsApp"
                            aria-label={`Chat with ${s.name} on WhatsApp`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition hover:border-border hover:bg-background hover:text-emerald-600"
                          >
                            <MessageCircle className="h-4 w-4" />
                          </a>
                        )}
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
              {apiTotal === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1}
            </span>{" "}
            – {" "}
            <span className="font-semibold text-foreground">
              {Math.min(currentPage * PAGE_SIZE, apiTotal)}
            </span>{" "}
            of <span className="font-semibold text-foreground">{apiTotal}</span>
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

      <StudentEditDialog
        studentId={editing?.numericId ?? null}
        displayId={editing?.displayId ?? null}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

/* ---------------- Helpers ---------------- */

function KpiCard({
  icon: Icon,
  label,
  value,
  loading,
  active,
  onClick,
  accent,
  dot,
}: {
  icon: typeof Users;
  label: string;
  value: number;
  loading?: boolean;
  active?: boolean;
  onClick?: () => void;
  accent?: string;
  dot?: string;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "group flex flex-col gap-2 rounded-xl border bg-surface p-3 text-left shadow-card transition hover:border-primary/40",
        active ? "border-primary ring-2 ring-primary/20" : "border-border",
      )}
    >
      <div className="flex items-center justify-between">
        <div
          className={cn(
            "flex h-8 w-8 items-center justify-center rounded-lg",
            accent ?? "bg-muted text-foreground",
          )}
        >
          <Icon className="h-4 w-4" />
        </div>
        {dot && <span className={cn("h-2 w-2 rounded-full", dot)} />}
      </div>
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="flex items-end justify-between">
        {loading ? (
          <div className="h-6 w-10 animate-pulse rounded bg-muted" />
        ) : (
          <div className="text-xl font-bold tracking-tight text-foreground">
            {value.toLocaleString()}
          </div>
        )}
      </div>
    </button>
  );
}

function FilterInput({
  icon: Icon,
  placeholder,
  value,
  onChange,
}: {
  icon: typeof Search;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="relative">
      <Icon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        className="h-9 pl-9 text-sm"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

// Native date field for the enrolment-date range. The label sits inside the
// control (date inputs can't show a placeholder) so From/To stays unambiguous,
// and the height matches the other filter controls.
function FilterDate({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  min?: string;
  max?: string;
}) {
  return (
    <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-3 focus-within:ring-1 focus-within:ring-ring">
      <CalendarDays className="pointer-events-none h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 whitespace-nowrap text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <input
        type="date"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        onChange={(e) => onChange(e.target.value)}
        className="w-full min-w-0 bg-transparent text-sm text-foreground outline-none"
      />
    </div>
  );
}

function FilterSelect({
  value,
  onChange,
  options,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-9 text-sm">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {o === "All" ? `All ${placeholder.toLowerCase()}` : o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function IconBtn({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof Eye;
  label: string;
  // Required: a handler-less action button renders as a working control and
  // does nothing (QA ST04). Make that a compile error.
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition hover:border-border hover:bg-background hover:text-foreground"
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

function StudentsRoute() {
  const isCounsellor = useIsCounsellor();
  return isCounsellor ? <CounsellorEnrollments /> : <StudentsPage />;
}
