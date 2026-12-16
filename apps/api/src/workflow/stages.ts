import type { Prisma } from '@prisma/client';

/**
 * The application workflow stages. PAYMENT-FIRST order (developer note, 16 Dec
 * 2026): Lead -> Payment Pending -> Paid -> Form Pending -> Form Submitted ->
 * Verification Pending -> Enrolled (or Rejected). The stored keys predate the
 * re-sequence and are kept (history, audit and stage-log rows reference them);
 * only the ORDER, the transitions and the labels changed:
 *
 *   lead_added        1  Lead
 *   fee_pending       2  Payment Pending   (a receipt awaiting Finance is a label, not a stage)
 *   paid              3  Paid              (set ONLY by Finance verifying a receipt)
 *   form_pending      4  Form Pending
 *   counsellor_review 5  Form Submitted    (the counsellor reviews, then Confirm & Forward)
 *   sa_verification   6  Verification Pending (Operations: Enroll Now / Reject)
 *   converted         7  Enrolled
 *   rejected          0  Rejected (terminal)
 *
 * `fee_verification` is RETIRED: a receipt no longer moves the stage. Rows still
 * holding it are read as Payment Pending (effectiveStage), so no data migration
 * is needed; they are rewritten the next time they move. "On Hold" is NOT a
 * stage: `applications.hold_at` is set and the stage is kept.
 */
export const STAGES = [
  'lead_added',
  'fee_pending',
  'paid',
  'form_pending',
  'counsellor_review',
  'sa_verification',
  'converted',
  'rejected',
  /** Retired alias of fee_pending — never an effective stage. */
  'fee_verification',
] as const;

export type Stage = (typeof STAGES)[number];

/** The derived stage number the UI shows. `rejected` is terminal (0). */
export const STAGE_NO: Readonly<Record<Stage, number>> = {
  lead_added: 1,
  fee_pending: 2,
  paid: 3,
  form_pending: 4,
  counsellor_review: 5,
  sa_verification: 6,
  converted: 7,
  rejected: 0,
  fee_verification: 2,
};

/** Stages on which a hold is allowed (every live stage after Lead). */
export const HOLDABLE_STAGES: ReadonlySet<Stage> = new Set<Stage>([
  'fee_pending',
  'paid',
  'form_pending',
  'counsellor_review',
  'sa_verification',
]);

/**
 * Stage owner — who may hold/resume while an application sits at a stage. The
 * per-action owners live in TRANSITIONS / allowedActions (Finance verifies at
 * Payment Pending even though the counsellor "owns" chasing it).
 */
export const STAGE_OWNER: Readonly<Record<Stage, string | null>> = {
  lead_added: 'counsellor',
  fee_pending: 'counsellor',
  paid: 'counsellor',
  form_pending: 'counsellor',
  counsellor_review: 'counsellor',
  sa_verification: 'operations',
  converted: null,
  rejected: null,
  fee_verification: 'counsellor',
};

/**
 * Role keys that satisfy an owner. TRANSITIONAL: Verification Pending belongs to
 * the new Operations role, but Student Affairs did this job until now and keeps
 * it until Operations users are set up. Drop 'student_affairs' here (one line)
 * once the hand-over is done; Student Affairs then keeps post-enrolment only.
 */
const OWNER_ROLES: Readonly<Record<string, readonly string[]>> = {
  operations: ['operations', 'student_affairs'],
};

/** Whether a role key satisfies an owner (see OWNER_ROLES). */
export function roleMatchesOwner(owner: string, roleKey: string | null): boolean {
  if (roleKey == null) return false;
  return (OWNER_ROLES[owner] ?? [owner]).includes(roleKey);
}

/** The minimal application shape the stage derivation reads. */
export interface StageRow {
  stage: string | null;
  is_converted: number | null;
  is_archived: boolean | null;
  status: boolean | null;
}

/**
 * The effective stage of an application, in strict precedence order (CRITIQUE
 * #11 — `status` is NULL on every legacy row and NULL means ACTIVE, so it is
 * NEVER treated as rejected):
 *   1. is_converted = 1      -> converted   (an LMS conversion always wins)
 *   2. is_archived  = true   -> rejected    (the legacy archive/draft flag)
 *   3. stage is set          -> that stage  (the workflow value)
 *   4. status = false (0)    -> rejected    (an LMS deactivation)
 *   5. otherwise             -> counsellor_review
 */
export function effectiveStage(row: StageRow): Stage {
  if (row.is_converted === 1) return 'converted';
  // OPEN PRODUCT DECISION (002 header): is_archived = 1 is the LMS "Save to
  // Archive" DRAFT flag, rewritten by every LMS save — it is NOT necessarily a
  // CRM rejection. The authoritative CRM rejection is stage = 'rejected'. We map
  // a non-converted archived row to `rejected` ONLY so the QA-reconciled legacy
  // counts match today; do NOT "fix" this without re-reconciling those counts and
  // deciding product-side how an LMS archived draft should surface in the CRM.
  if (row.is_archived === true) return 'rejected';
  // Retired stage: a receipt awaiting Finance is now Payment Pending + a label.
  if (row.stage === 'fee_verification') return 'fee_pending';
  if (row.stage) return row.stage as Stage;
  if (row.status === false) return 'rejected';
  return 'counsellor_review';
}

export function stageNo(stage: Stage): number {
  return STAGE_NO[stage] ?? 0;
}

/**
 * A NULL-safe Prisma predicate selecting the rows whose EFFECTIVE stage equals
 * `stage`. It mirrors effectiveStage() exactly so the list filter, the counts
 * and the stage-engine guard can never drift from the derivation.
 *
 * NULL handling (CRITIQUE #11): `is_converted <> 1` and `status <> false` are
 * both FALSE for NULL in SQL, so "not converted" / "active" must be spelled as
 * an explicit `IS NULL OR <>` OR-clause, never a bare `not`.
 */
export function effectiveStageWhere(stage: Stage): Prisma.applicationsWhereInput {
  const notConverted: Prisma.applicationsWhereInput = {
    OR: [{ is_converted: null }, { is_converted: { not: 1 } }],
  };
  const active: Prisma.applicationsWhereInput = {
    OR: [{ status: null }, { status: true }],
  };

  switch (stage) {
    case 'converted':
      return { is_converted: 1 };

    case 'rejected':
      // not converted, AND (archived OR explicit rejected OR a deactivated null-stage row)
      return {
        AND: [
          notConverted,
          {
            OR: [
              { is_archived: true },
              { AND: [{ is_archived: false }, { stage: 'rejected' }] },
              { AND: [{ is_archived: false }, { stage: null }, { status: false }] },
            ],
          },
        ],
      };

    case 'counsellor_review':
      // explicit, OR derived from a NULL-stage active row
      return {
        AND: [
          notConverted,
          { is_archived: false },
          {
            OR: [
              { stage: 'counsellor_review' },
              { AND: [{ stage: null }, active] },
            ],
          },
        ],
      };

    case 'fee_pending':
    case 'fee_verification':
      // Payment Pending also covers the retired fee_verification value (and an
      // old fee_verification filter/bookmark resolves to Payment Pending).
      return {
        AND: [
          notConverted,
          { is_archived: false },
          { stage: { in: ['fee_pending', 'fee_verification'] } },
        ],
      };

    default:
      // lead_added | paid | form_pending | sa_verification: only ever set
      // explicitly; a converted/archived row outranks the column.
      return {
        AND: [notConverted, { is_archived: false }, { stage }],
      };
  }
}

/** A transition the stage engine can apply: action -> (from -> to), with the owner role. */
export interface Transition {
  action: string;
  from: Stage;
  to: Stage;
  event: string;
  owner: string;
  /**
   * Other targets the CALLER may route to, decided from facts the table can't
   * see (see resolveTransitionTarget). Anything else is refused.
   */
  alt?: readonly Stage[];
}

/**
 * The transition table — the ONLY way a stage changes. `approve` (-> converted)
 * is the conversion saga, not a plain update, so it is not listed; hold/resume
 * keep the stage. Recording a receipt and Finance rejecting one are NOT here:
 * neither moves the stage (the application stays in Payment Pending).
 *
 * Two moves are ROUTED so applications started under the old form-first order
 * still finish correctly without a data migration:
 *   verify  Payment Pending -> Paid normally; -> Verification Pending when the
 *           counsellor already confirmed the form (old order: form, then fee).
 *   accept  (Confirm & Forward) Form Submitted -> Verification Pending normally;
 *           -> Payment Pending when no receipt has been verified yet (old order).
 */
export const TRANSITIONS: readonly Transition[] = [
  { action: 'send_plan', from: 'lead_added', to: 'fee_pending', event: 'payment_plan_sent', owner: 'counsellor' },
  {
    action: 'verify', from: 'fee_pending', to: 'paid', event: 'fee_verified', owner: 'accounts',
    alt: ['sa_verification'],
  },
  { action: 'send_form', from: 'paid', to: 'form_pending', event: 'form_sent', owner: 'counsellor' },
  // Fired by the STUDENT submitting the form (actor 'applicant'). The 'applicant'
  // owner means no staff role gets it as a button; Admin keeps it as an escape
  // hatch for a form received on paper.
  { action: 'mark_form_received', from: 'form_pending', to: 'counsellor_review', event: 'form_received', owner: 'applicant' },
  {
    action: 'accept', from: 'counsellor_review', to: 'sa_verification', event: 'accepted', owner: 'counsellor',
    alt: ['fee_pending'],
  },
  { action: 'reopen', from: 'counsellor_review', to: 'form_pending', event: 'reopened', owner: 'counsellor' },
  { action: 'send_back', from: 'sa_verification', to: 'counsellor_review', event: 'sent_back', owner: 'operations' },
  { action: 'reject', from: 'sa_verification', to: 'rejected', event: 'rejected', owner: 'operations' },
] as const;

export function transitionFor(action: string): Transition | undefined {
  return TRANSITIONS.find((t) => t.action === action);
}

/**
 * The target stage for a transition: its default `to`, or a caller-routed stage
 * that the transition explicitly allows in `alt`. Throws on anything else, so a
 * routing bug can never move an application somewhere the table forbids.
 */
export function resolveTransitionTarget(t: Transition, requested?: Stage | null): Stage {
  if (requested == null || requested === t.to) return t.to;
  if (t.alt?.includes(requested)) return requested;
  throw new Error(`Transition ${t.action} cannot route to ${requested}.`);
}

/**
 * Actions that are NOT stage moves but are still gated by stage + role, so the
 * server can authorise them through allowedActions like everything else.
 */
const STAGE_ACTIONS: readonly { action: string; stage: Stage; owner: string }[] = [
  // The counsellor records a receipt received by WhatsApp/email (stage kept).
  { action: 'record_payment', stage: 'fee_pending', owner: 'counsellor' },
  // The counsellor edits and resends the payment plan (stage kept).
  { action: 'resend_plan', stage: 'fee_pending', owner: 'counsellor' },
  // Finance rejects a receipt with a reason (stage kept; a new one can be uploaded).
  { action: 'mismatch', stage: 'fee_pending', owner: 'accounts' },
];

/** Who the acting user is, for action/hold eligibility. */
export interface ActorContext {
  roleKey: string | null;
  /** The acting user is Admin or Super Admin (scope 'all'). */
  isAdmin: boolean;
  /** The acting user is the application's counsellor owner. */
  isOwner: boolean;
  /** The acting user is a Team Leader / Manager who can see this record. */
  isTeamViewer: boolean;
  /** The acting user is Super Admin (role_id 1), for the legacy /convert override. */
  isSuperAdmin: boolean;
}

/** Whether the actor may perform a stage-owner action for the given owner role. */
function canActForOwner(owner: string, ctx: ActorContext): boolean {
  if (ctx.isAdmin) return true;
  if (owner === 'counsellor') return ctx.roleKey === 'counsellor' && ctx.isOwner;
  return roleMatchesOwner(owner, ctx.roleKey);
}

/** Whether the actor may hold/resume at the current stage (owner role / TL+manager / Admin). */
function canHold(stage: Stage, ctx: ActorContext): boolean {
  if (ctx.isAdmin) return true;
  // Finance keeps the hold it had while verifying a receipt (e.g. waiting for a
  // bank credit) now that a receipt sits in Payment Pending.
  if (stage === 'fee_pending' && ctx.roleKey === 'accounts') return true;
  const owner = STAGE_OWNER[stage];
  if (owner === 'counsellor') {
    return (ctx.roleKey === 'counsellor' && ctx.isOwner) || ctx.isTeamViewer;
  }
  return owner != null && roleMatchesOwner(owner, ctx.roleKey);
}

/**
 * The actions the given user may take on an application in its current effective
 * stage. Drives the detail page's buttons; the server still enforces every one.
 */
export function allowedActions(row: StageRow & { hold_at: Date | null }, ctx: ActorContext): string[] {
  const stage = effectiveStage(row);
  const actions: string[] = [];

  // Terminal stages: nothing (a rejected application is not reopened — a new one is made).
  if (stage === 'converted' || stage === 'rejected') return actions;

  const onHold = row.hold_at != null;
  if (onHold) {
    if (canHold(stage, ctx)) actions.push('resume');
    return actions;
  }

  // Plain stage transitions.
  for (const t of TRANSITIONS) {
    if (t.from !== stage) continue;
    if (canActForOwner(t.owner, ctx)) actions.push(t.action);
  }

  // Stage-gated actions that keep the stage (receipt recorded / rejected).
  for (const a of STAGE_ACTIONS) {
    if (a.stage !== stage) continue;
    if (canActForOwner(a.owner, ctx)) actions.push(a.action);
  }

  // Corrections to applicant fields. During counsellor review the OWNING
  // counsellor (or an Admin) may correct. Admins / Super Admins may ALSO correct
  // at any later non-terminal stage, so staff can fix a record after it leaves
  // review — terminal (converted/rejected) and on-hold rows already returned
  // above, so reaching here means a live, non-held stage. A Team Leader / Manager
  // who can merely VIEW a team member's row still cannot edit it.
  if (ctx.isAdmin || (stage === 'counsellor_review' && canActForOwner('counsellor', ctx))) {
    actions.push('correct');
  }

  // Operations' Enroll Now at Verification Pending (approve runs the conversion saga).
  if (stage === 'sa_verification' && (ctx.isAdmin || roleMatchesOwner('operations', ctx.roleKey))) {
    actions.push('approve');
  }

  // Hold (stages 2-6).
  if (HOLDABLE_STAGES.has(stage) && canHold(stage, ctx)) actions.push('hold');

  // Legacy Super-Admin-only direct conversion: a NULL-stage row (derived
  // counsellor_review) or one sitting at sa_verification.
  if (ctx.isSuperAdmin && (row.stage == null || stage === 'sa_verification')) {
    if (!actions.includes('convert')) actions.push('convert');
  }

  return actions;
}

// ---------------------------------------------------------------------------
// Registration-fee value mappers: CRM codes -> the LMS vocabulary that must be
// mirrored into the legacy applications / student_payments columns (002 header).
// ---------------------------------------------------------------------------

/** paid_to: upcarrera -> 'upCarrera', university -> 'University'. */
export function lmsPaidTo(code: string): string {
  return code === 'university' ? 'University' : 'upCarrera';
}

/** payment_mode: cash -> 'Cash', cheque|dd -> 'Cheque', anything else -> 'Online'. */
export function lmsPaymentMode(code: string): string {
  if (code === 'cash') return 'Cash';
  if (code === 'cheque' || code === 'dd') return 'Cheque';
  return 'Online';
}

/** Normalise a transaction reference: upper-cased, whitespace / - / / / \ removed. */
export function normalizeTxnRef(raw: string): string {
  return raw.toUpperCase().replace(/[\s\-/\\]/g, '');
}

/** The canonical document_requirement.course_level vocabulary. */
export type CourseLevel = 'certification' | 'diploma' | 'ug' | 'pg' | 'doctorate';

/**
 * Map the free-text `course.level` onto the canonical document_requirement
 * .course_level vocabulary. Returns null when it cannot be classified, so the SA
 * approve gate falls back to the "at least one verified document" rule rather than
 * to a wrongly-empty required-checklist set.
 */
export function canonicalCourseLevel(level: string | null | undefined): CourseLevel | null {
  if (!level) return null;
  const l = level.toLowerCase();
  if (/doctor|phd|ph\.?d|d\.?phil/.test(l)) return 'doctorate';
  if (/post.?grad|masters?|\bpg\b|\bpgd\b|m\.?tech|m\.?sc|m\.?a\b|m\.?com|mba|mca/.test(l)) return 'pg';
  if (/under.?grad|bachelors?|\bug\b|b\.?tech|b\.?sc|b\.?a\b|b\.?com|bba|bca/.test(l)) return 'ug';
  if (/diploma/.test(l)) return 'diploma';
  if (/certific/.test(l)) return 'certification';
  return null;
}
