import {
  ActorContext,
  STAGE_NO,
  StageRow,
  allowedActions,
  effectiveStage,
  effectiveStageWhere,
  resolveTransitionTarget,
  transitionFor,
} from '../src/workflow/stages';

// The payment-first admission flow (developer note, 16 Dec 2026):
// Lead -> Payment Pending -> Paid -> Form Pending -> Form Submitted
//      -> Verification Pending -> Enrolled (or Rejected).

const row = (stage: string | null, extra: Partial<StageRow> = {}) => ({
  stage,
  is_converted: null,
  is_archived: false,
  status: null,
  hold_at: null as Date | null,
  ...extra,
});

const ctx = (over: Partial<ActorContext> = {}): ActorContext => ({
  roleKey: null,
  isAdmin: false,
  isOwner: false,
  isTeamViewer: false,
  isSuperAdmin: false,
  ...over,
});

const counsellor = ctx({ roleKey: 'counsellor', isOwner: true });
const otherCounsellor = ctx({ roleKey: 'counsellor', isOwner: false });
const accounts = ctx({ roleKey: 'accounts' });
const operations = ctx({ roleKey: 'operations' });
const studentAffairs = ctx({ roleKey: 'student_affairs' });
const admin = ctx({ roleKey: 'admin', isAdmin: true });

describe('stage order', () => {
  it('numbers the stages payment-first', () => {
    expect(STAGE_NO.lead_added).toBe(1);
    expect(STAGE_NO.fee_pending).toBe(2);
    expect(STAGE_NO.paid).toBe(3);
    expect(STAGE_NO.form_pending).toBe(4);
    expect(STAGE_NO.counsellor_review).toBe(5);
    expect(STAGE_NO.sa_verification).toBe(6);
    expect(STAGE_NO.converted).toBe(7);
    expect(STAGE_NO.rejected).toBe(0);
  });

  it('treats the retired fee_verification stage as Payment Pending', () => {
    expect(effectiveStage(row('fee_verification'))).toBe('fee_pending');
  });

  it('lets the Payment Pending filter match legacy fee_verification rows', () => {
    const where = JSON.stringify(effectiveStageWhere('fee_pending'));
    expect(where).toContain('fee_verification');
    expect(where).toContain('fee_pending');
  });

  it('keeps the precedence rules for converted / archived rows', () => {
    expect(effectiveStage(row('paid', { is_converted: 1 }))).toBe('converted');
    expect(effectiveStage(row('paid', { is_archived: true }))).toBe('rejected');
    expect(effectiveStage(row('paid'))).toBe('paid');
  });
});

describe('allowed actions per stage', () => {
  it('Lead: the counsellor generates the payment plan; the form is NOT sent yet', () => {
    const a = allowedActions(row('lead_added'), counsellor);
    expect(a).toContain('send_plan');
    expect(a).not.toContain('send_form');
  });

  it('Payment Pending: the counsellor records a receipt, Finance verifies or rejects it', () => {
    const c = allowedActions(row('fee_pending'), counsellor);
    expect(c).toContain('record_payment');
    expect(c).not.toContain('verify');
    expect(c).not.toContain('send_form');

    const f = allowedActions(row('fee_pending'), accounts);
    expect(f).toEqual(expect.arrayContaining(['verify', 'mismatch']));
    expect(f).not.toContain('record_payment');
  });

  it('Payment Pending: a legacy fee_verification row behaves exactly the same', () => {
    expect(allowedActions(row('fee_verification'), accounts)).toContain('verify');
    expect(allowedActions(row('fee_verification'), counsellor)).toContain('record_payment');
  });

  it('Paid: only now can the counsellor send the application form', () => {
    expect(allowedActions(row('paid'), counsellor)).toContain('send_form');
    expect(allowedActions(row('paid'), accounts)).not.toContain('verify');
  });

  it('Form Pending: no manual "form received" for the counsellor (the student submits)', () => {
    expect(allowedActions(row('form_pending'), counsellor)).not.toContain('mark_form_received');
    // Admin keeps it as an escape hatch for a paper submission.
    expect(allowedActions(row('form_pending'), admin)).toContain('mark_form_received');
  });

  it('Form Submitted: Confirm & Forward or Return to student', () => {
    const a = allowedActions(row('counsellor_review'), counsellor);
    expect(a).toEqual(expect.arrayContaining(['accept', 'reopen']));
  });

  it('Verification Pending: Operations enrols, rejects or sends back', () => {
    const a = allowedActions(row('sa_verification'), operations);
    expect(a).toEqual(expect.arrayContaining(['approve', 'reject', 'send_back']));
  });

  it('Verification Pending: Student Affairs can still act during the hand-over', () => {
    expect(allowedActions(row('sa_verification'), studentAffairs)).toContain('approve');
  });

  it('Verification Pending: counsellor and Finance are read-only', () => {
    expect(allowedActions(row('sa_verification'), counsellor)).toEqual([]);
    expect(allowedActions(row('sa_verification'), accounts)).toEqual([]);
  });

  it('Operations cannot act outside Verification Pending (sees all, acts on one)', () => {
    for (const s of ['lead_added', 'fee_pending', 'paid', 'form_pending', 'counsellor_review']) {
      expect(allowedActions(row(s), operations)).toEqual([]);
    }
  });

  it('Finance cannot act outside Payment Pending', () => {
    for (const s of ['lead_added', 'paid', 'form_pending', 'counsellor_review']) {
      expect(allowedActions(row(s), accounts)).toEqual([]);
    }
  });

  it("a counsellor cannot act on another counsellor's application", () => {
    for (const s of ['lead_added', 'fee_pending', 'paid', 'counsellor_review']) {
      expect(allowedActions(row(s), otherCounsellor)).toEqual([]);
    }
  });

  it('terminal stages expose nothing', () => {
    expect(allowedActions(row('converted'), admin)).toEqual([]);
    expect(allowedActions(row('rejected'), admin)).toEqual([]);
  });
});

describe('transitions', () => {
  it('send_plan: Lead -> Payment Pending', () => {
    expect(transitionFor('send_plan')).toMatchObject({ from: 'lead_added', to: 'fee_pending' });
  });

  it('send_form: Paid -> Form Pending', () => {
    expect(transitionFor('send_form')).toMatchObject({ from: 'paid', to: 'form_pending' });
  });

  it('verify: Payment Pending -> Paid, or straight to verification for an old-order application', () => {
    const t = transitionFor('verify')!;
    expect(t).toMatchObject({ from: 'fee_pending', to: 'paid' });
    expect(resolveTransitionTarget(t)).toBe('paid');
    expect(resolveTransitionTarget(t, 'sa_verification')).toBe('sa_verification');
  });

  it('accept (Confirm & Forward): Form Submitted -> Verification Pending, or back to payment if unpaid', () => {
    const t = transitionFor('accept')!;
    expect(t).toMatchObject({ from: 'counsellor_review', to: 'sa_verification' });
    expect(resolveTransitionTarget(t, 'fee_pending')).toBe('fee_pending');
  });

  it('refuses a routed target the transition does not allow', () => {
    expect(() => resolveTransitionTarget(transitionFor('send_form')!, 'converted')).toThrow();
    expect(() => resolveTransitionTarget(transitionFor('verify')!, 'converted')).toThrow();
  });

  it('recording a receipt and rejecting it are not stage moves', () => {
    expect(transitionFor('record_payment')).toBeUndefined();
    expect(transitionFor('mismatch')).toBeUndefined();
  });
});
