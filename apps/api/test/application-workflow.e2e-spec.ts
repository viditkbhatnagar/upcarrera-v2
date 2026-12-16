import type { INestApplication } from '@nestjs/common';
import { ConflictException } from '@nestjs/common';
import type { Server } from 'http';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import { ADMIN_CREDENTIALS, authHeader, bootApp, loginAs } from './app.factory';
import type { applications } from '@prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { StudentsService } from '../src/students/students.service';
import { RecordAccessService } from '../src/workflow/record-access.service';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { effectiveStageWhere } from '../src/workflow/stages';

/**
 * End-to-end walk of an application through the Phase 1 stage engine on the real
 * DB + stack: accept -> record fee -> verify -> document review -> SA approve
 * (-> student + STU number), plus payment mismatch, send-back, hold/resume, a
 * duplicate transaction number (409) and the record-access denial matrix.
 *
 * Staff are created directly via Prisma (with a known bcrypt password) so the
 * test does not depend on the user-create endpoint, and roles use the seeded ids
 * (counsellor 6, accounts 103, student_affairs 104, telecaller 2, student 4).
 */
describe('Application workflow (e2e)', () => {
  let app: INestApplication;
  let http: Server;
  let prisma: PrismaService;

  const TAG = `e2e_wf_${Date.now()}`;
  const PASSWORD = 'Workflow@12345';
  let phoneSeq = 0;

  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const appIds: number[] = [];
  const studentUserIds: number[] = [];

  const uniquePhone = () => `98${String(Date.now()).slice(-7)}${phoneSeq++ % 10}`;

  async function mkStaff(key: string, roleId: number): Promise<number> {
    const username = `${TAG}_${key}`;
    const hash = await bcrypt.hash(PASSWORD, 10);
    const u = await prisma.users.create({
      data: {
        name: `${TAG} ${key}`,
        username,
        role_id: roleId,
        status: 1,
        password: hash,
        phone: uniquePhone(),
        created_at: new Date(),
      },
    });
    tokens[key] = await loginAs(http, username, PASSWORD);
    ids[key] = u.id;
    return u.id;
  }

  let txnSeq = 0;
  /** A transaction number unique across the run (txn refs are unique while active). */
  const nextTxn = (label: string) => `${label}-${Date.now()}-${txnSeq++}`;

  /** Lead -> Payment Pending: the counsellor sends the payment plan. */
  /** A minimal valid instalment plan (the registration fee paid now). */
  const PLAN = { plan_type: 'instalment', amount_now: 5000, items: [{ label: 'Registration fee', kind: 'registration', amount: 5000 }] };

  async function sendPlan(token: string, appId: number, plan: object = PLAN): Promise<void> {
    const res = await request(http)
      .put(`/api/applications/${appId}/payment-plan`)
      .set(authHeader(token))
      .send(plan);
    expect(res.status).toBe(200);
  }

  /** The counsellor records a receipt and Finance verifies it (-> Paid). Returns the payment id. */
  async function payAndVerify(token: string, appId: number, txnRef: string): Promise<number> {
    const pay = await recordPayment(token, appId, txnRef);
    expect(pay.status).toBe(201);
    const verify = await request(http)
      .post(`/api/application-payments/${pay.body.data.id}/verify`)
      .set(authHeader(tokens.accounts))
      .send({});
    expect(verify.status).toBe(201);
    return pay.body.data.id as number;
  }

  /**
   * Advance a fresh lead to Form Submitted (counsellor_review) along the
   * payment-first path: Lead -> Payment Pending -> Paid -> Form Pending -> Form
   * Submitted. The student's submission is simulated with Admin's
   * mark-form-received (the counsellor no longer has a manual "form received").
   */
  async function advanceToReview(token: string, appId: number): Promise<void> {
    await sendPlan(token, appId);
    await payAndVerify(token, appId, nextTxn('UTR-REV'));
    const sent = await request(http)
      .post(`/api/applications/${appId}/send-form`)
      .set(authHeader(token))
      .send({});
    expect(sent.status).toBe(201);
    const received = await request(http)
      .post(`/api/applications/${appId}/mark-form-received`)
      .set(authHeader(tokens.superadmin))
      .send({});
    expect(received.status).toBe(201);
  }

  /** Create a lead AND advance it to Form Submitted (counsellor_review). */
  async function createAtReview(token: string, label: string): Promise<number> {
    const id = await createApplication(token, label);
    await advanceToReview(token, id);
    return id;
  }

  /** Create a lead and take it all the way to Verification Pending (sa_verification). */
  async function createAtVerification(token: string, label: string): Promise<number> {
    const id = await createAtReview(token, label);
    const confirm = await request(http)
      .post(`/api/applications/${id}/accept`)
      .set(authHeader(token))
      .send({});
    expect(confirm.status).toBe(201);
    return id;
  }

  /** Create an application AS a counsellor token and track it for cleanup. */
  async function createApplication(token: string, label: string): Promise<number> {
    const res = await request(http)
      .post('/api/applications')
      .set(authHeader(token))
      .send({
        name: `${TAG} ${label}`,
        phone: uniquePhone(),
        email: `${TAG}.${label}@e2e.local`.toLowerCase(),
        address: 'E2E Street',
      });
    expect(res.status).toBe(201);
    const id = res.body.data.application_id as number;
    appIds.push(id);
    return id;
  }

  const PDF = Buffer.from('%PDF-1.4\n%e2e proof\n', 'utf8');
  const todayIso = new Date().toISOString().slice(0, 10);

  function recordPayment(token: string, appId: number, txnRef: string, amount = 5000) {
    return request(http)
      .post(`/api/applications/${appId}/payments`)
      .set(authHeader(token))
      .field('amount', String(amount))
      .field('paid_to', 'upcarrera')
      .field('payment_mode', 'upi')
      .field('txn_ref', txnRef)
      .field('paid_on', todayIso)
      .attach('proof', PDF, { filename: 'proof.pdf', contentType: 'application/pdf' });
  }

  const detail = (token: string, id: number) =>
    request(http).get(`/api/applications/${id}`).set(authHeader(token));

  beforeAll(async () => {
    ({ app, http } = await bootApp());
    prisma = app.get(PrismaService);
    await cleanup();

    // Super Admin token (scope 'all') — retains visibility across every stage, so
    // it can exercise the conversion stage/claim guard directly (CRITIQUE #4).
    tokens.superadmin = await loginAs(http, ADMIN_CREDENTIALS.username, ADMIN_CREDENTIALS.password);

    // Resolve role ids through role_key (never hard-coded), as the app does.
    const roleRows = await prisma.user_role.findMany({
      where: {
        role_key: { in: ['counsellor', 'accounts', 'student_affairs', 'operations', 'telecaller', 'student'] },
      },
      select: { id: true, role_key: true },
    });
    const roleId = (key: string): number => {
      const row = roleRows.find((r) => r.role_key === key);
      if (!row) throw new Error(`role_key ${key} not seeded — apply migration 002`);
      return row.id;
    };

    await mkStaff('counsellorA', roleId('counsellor'));
    await mkStaff('counsellorB', roleId('counsellor'));
    await mkStaff('accounts', roleId('accounts'));
    await mkStaff('sa', roleId('student_affairs'));
    await mkStaff('ops', roleId('operations')); // migration 009
    await mkStaff('telecaller', roleId('telecaller'));
    await mkStaff('student', roleId('student'));
  }, 30000);

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  async function cleanup() {
    if (appIds.length) {
      await prisma.application_payment.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.application_document.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.application_stage_log.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.application_sa_review.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.audit_log.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.qualification.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.applications.deleteMany({ where: { application_id: { in: appIds } } });
    }
    if (studentUserIds.length) {
      await prisma.student_payments.deleteMany({ where: { student_id: { in: studentUserIds } } });
      await prisma.students.deleteMany({ where: { student_id: { in: studentUserIds } } });
      await prisma.users.deleteMany({ where: { id: { in: studentUserIds } } });
    }
    await prisma.users.deleteMany({ where: { username: { startsWith: TAG } } });
  }

  // ---- the happy-path walk, stages 3 -> 7 ----------------------------------

  it('walks a lead payment-first: Lead -> Payment Pending -> Paid -> Form Pending -> Form Submitted -> Verification Pending -> Enrolled', async () => {
    const appId = await createApplication(tokens.counsellorA, 'Walk');
    const post = (path: string, token: string, body: object = {}) =>
      request(http).post(`/api/applications/${appId}/${path}`).set(authHeader(token)).send(body);
    const stageOf = async (token = tokens.counsellorA) =>
      (await detail(token, appId)).body.data.effective_stage;

    // AW01 Lead: the main action is the payment plan; the form is NOT offered yet.
    const d0 = await detail(tokens.counsellorA, appId);
    expect(d0.status).toBe(200);
    expect(d0.body.data.effective_stage).toBe('lead_added');
    expect(d0.body.data.allowed_actions).toContain('send_plan');
    expect(d0.body.data.allowed_actions).not.toContain('send_form');

    // AW08 Send Application Form is refused before Paid.
    expect((await post('send-form', tokens.counsellorA)).status).toBe(403);

    // AW02 Lead -> Payment Pending (Save & Send the plan).
    await sendPlan(tokens.counsellorA, appId);
    expect(await stageOf()).toBe('fee_pending');

    // AW05 the counsellor records a receipt: the stage does NOT move.
    const pay = await recordPayment(tokens.counsellorA, appId, 'UTR-WALK-001', 5000);
    expect(pay.status).toBe(201);
    const paymentId = pay.body.data.id as number;
    expect(await stageOf()).toBe('fee_pending');
    // ... and a second receipt cannot be stacked while Finance has the first.
    expect((await recordPayment(tokens.counsellorA, appId, 'UTR-WALK-002')).status).toBe(409);
    // ... and the counsellor cannot verify their own receipt (Paid is Finance-only).
    const selfVerify = await request(http)
      .post(`/api/application-payments/${paymentId}/verify`)
      .set(authHeader(tokens.counsellorA))
      .send({});
    expect(selfVerify.status).toBe(403);

    // AW06 Finance verifies -> Paid; the verified values mirror into the legacy columns.
    const verify = await request(http)
      .post(`/api/application-payments/${paymentId}/verify`)
      .set(authHeader(tokens.accounts))
      .send({ bank_credit_date: todayIso, verify_note: 'seen on statement' });
    expect(verify.status).toBe(201);
    expect(await stageOf()).toBe('paid');
    const payTab = await request(http)
      .get(`/api/applications/${appId}/payments`)
      .set(authHeader(tokens.counsellorA));
    expect(payTab.status).toBe(200);
    expect(payTab.body.data.legacy_fee.amount).toBe(5000);

    // AW09 Paid -> Form Pending (Send Application Form).
    expect((await detail(tokens.counsellorA, appId)).body.data.allowed_actions).toContain('send_form');
    expect((await post('send-form', tokens.counsellorA)).status).toBe(201);
    expect(await stageOf()).toBe('form_pending');

    // Rule: no manual "form received" for the counsellor — the student submits.
    expect((await post('mark-form-received', tokens.counsellorA)).status).toBe(403);
    // AW10 the student submits (simulated by Admin's paper-form escape hatch).
    expect((await post('mark-form-received', tokens.superadmin)).status).toBe(201);
    const d5 = await detail(tokens.counsellorA, appId);
    expect(d5.body.data.effective_stage).toBe('counsellor_review');
    expect(d5.body.data.allowed_actions).toEqual(expect.arrayContaining(['accept', 'reopen']));

    // AW11 Confirm & Forward -> Verification Pending (the payment is already verified).
    const confirm = await post('accept', tokens.counsellorA);
    expect(confirm.status).toBe(201);
    expect(confirm.body.data.stage).toBe('sa_verification');
    expect(await stageOf(tokens.sa)).toBe('sa_verification');

    // A document to review (uploaded by the form feature; inserted directly here).
    const doc = await prisma.application_document.create({
      data: {
        application_id: appId,
        label: 'ID proof',
        file_path: 'application_documents/e2e-id.pdf',
        verification_status: 'pending',
        created_at: new Date(),
      },
    });
    const review = await request(http)
      .post(`/api/applications/${appId}/documents/${doc.id}/review`)
      .set(authHeader(tokens.sa))
      .send({ status: 'verified' });
    expect(review.status).toBe(201);

    // 6 -> 7 Student Affairs approves -> conversion.
    const approve = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.sa))
      .send({
        identity_ok: true,
        eligibility_ok: true,
        legible_ok: true,
        program_ok: true,
        decision: 'approve',
      });
    expect(approve.status).toBe(201);
    expect(approve.body.data.student_user_id).toBeGreaterThan(0);
    expect(approve.body.data.student_no).toMatch(/^STU-\d{4}-\d{6}$/);
    studentUserIds.push(approve.body.data.student_user_id);

    // The application is converted; the student + STU number persist.
    expect((await detail(tokens.sa, appId)).body.data.effective_stage).toBe('converted');
    const studentRow = await prisma.students.findFirst({
      where: { student_id: approve.body.data.student_user_id },
    });
    expect(studentRow?.student_no).toBe(approve.body.data.student_no);
    // C6: a conversion with no application enrolment date stamps the conversion date,
    // so the new student is never left with a NULL enrolment_date (which hid recent
    // conversions from the "enrolled this month" count).
    expect(studentRow?.enrollment_date).not.toBeNull();

    // The timeline captured the moves.
    const timeline = await request(http)
      .get(`/api/applications/${appId}/timeline`)
      .set(authHeader(tokens.sa));
    expect(timeline.status).toBe(200);
    const events = timeline.body.data.items.map((i: { event: string }) => i.event);
    expect(events).toEqual(
      expect.arrayContaining([
        'created',
        'payment_plan_sent',
        'payment_recorded',
        'fee_verified',
        'form_sent',
        'form_received',
        'accepted',
        'converted',
      ]),
    );
  }, 30000);

  // ---- payment mismatch sends it back to the counsellor --------------------

  it('AW07 Finance rejects a receipt with a required reason: stays Payment Pending, a new receipt can be uploaded', async () => {
    const appId = await createApplication(tokens.counsellorA, 'Mismatch');
    await sendPlan(tokens.counsellorA, appId);
    const pay = await recordPayment(tokens.counsellorA, appId, 'UTR-MM-001');
    expect(pay.status).toBe(201);
    const mismatch = (reason: string) =>
      request(http)
        .post(`/api/application-payments/${pay.body.data.id}/mismatch`)
        .set(authHeader(tokens.accounts))
        .send({ reason });

    // The reason is required — blank and whitespace-only are refused.
    expect((await mismatch('')).status).toBe(400);
    expect((await mismatch('   ')).status).toBe(400);

    expect((await mismatch('Amount not received in bank')).status).toBe(201);
    expect((await detail(tokens.counsellorA, appId)).body.data.effective_stage).toBe('fee_pending');

    // The reason is on the timeline for the counsellor.
    const timeline = await request(http)
      .get(`/api/applications/${appId}/timeline`)
      .set(authHeader(tokens.counsellorA));
    const rejected = timeline.body.data.items.find((i: { event: string }) => i.event === 'fee_mismatch');
    expect(rejected?.reason).toBe('Amount not received in bank');

    // A new receipt can be uploaded after the rejection (the same number is released).
    expect((await recordPayment(tokens.counsellorA, appId, 'UTR-MM-001')).status).toBe(201);
  }, 30000);

  // ---- send-back from the verification team ---------------------------------

  it('the verification team can send an application back to the counsellor (Form Submitted)', async () => {
    const appId = await createAtVerification(tokens.counsellorA, 'SendBack');

    const back = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.sa))
      .send({ decision: 'send_back', reason: 'Please re-check the ID document' });
    expect(back.status).toBe(201);
    expect((await detail(tokens.counsellorA, appId)).body.data.effective_stage).toBe('counsellor_review');
  }, 30000);

  // ---- in-flight applications started under the OLD form-first order ---------
  // No data migration runs; these prove old rows still finish correctly.

  it('old-order application at Form Submitted with no payment: Confirm & Forward goes to Payment Pending, then Finance verify forwards it to Verification Pending', async () => {
    const appId = await createApplication(tokens.counsellorA, 'InflightReview');
    // Simulate a row that reached Form Submitted under the old order (form first, no fee yet).
    await prisma.applications.update({
      where: { application_id: appId },
      data: { stage: 'counsellor_review' },
    });

    const confirm = await request(http)
      .post(`/api/applications/${appId}/accept`)
      .set(authHeader(tokens.counsellorA))
      .send({});
    expect(confirm.status).toBe(201);
    expect(confirm.body.data.stage).toBe('fee_pending'); // no verified payment yet

    const pay = await recordPayment(tokens.counsellorA, appId, 'UTR-INFLIGHT-1');
    expect(pay.status).toBe(201);
    const verify = await request(http)
      .post(`/api/application-payments/${pay.body.data.id}/verify`)
      .set(authHeader(tokens.accounts))
      .send({});
    expect(verify.status).toBe(201);
    // The form is already confirmed, so it does NOT wait in Paid for a form again.
    expect((await detail(tokens.ops, appId)).body.data.effective_stage).toBe('sa_verification');
  }, 30000);

  it('a legacy fee_verification row reads as Payment Pending and Finance verify forwards it to Verification Pending', async () => {
    const appId = await createApplication(tokens.counsellorA, 'InflightFeeVerif');
    await sendPlan(tokens.counsellorA, appId);
    const pay = await recordPayment(tokens.counsellorA, appId, 'UTR-INFLIGHT-2');
    expect(pay.status).toBe(201);
    // Simulate the old order: the counsellor had confirmed the form ('accepted')
    // before the fee, and the row still holds the retired fee_verification stage.
    await prisma.application_stage_log.create({
      data: {
        application_id: appId,
        event: 'accepted',
        from_stage: 'counsellor_review',
        to_stage: 'fee_pending',
        actor_id: ids.counsellorA,
        created_at: new Date(),
      },
    });
    await prisma.applications.update({
      where: { application_id: appId },
      data: { stage: 'fee_verification' },
    });

    const d = await detail(tokens.accounts, appId);
    expect(d.body.data.effective_stage).toBe('fee_pending');
    expect(d.body.data.allowed_actions).toEqual(expect.arrayContaining(['verify', 'mismatch']));

    const verify = await request(http)
      .post(`/api/application-payments/${pay.body.data.id}/verify`)
      .set(authHeader(tokens.accounts))
      .send({});
    expect(verify.status).toBe(201);
    expect((await detail(tokens.ops, appId)).body.data.effective_stage).toBe('sa_verification');
  }, 30000);

  it('one receipt at a time holds under a double submit (concurrent POSTs -> one 201, one 409)', async () => {
    const appId = await createApplication(tokens.counsellorA, 'ReceiptRace');
    await sendPlan(tokens.counsellorA, appId);
    const [a, b] = await Promise.all([
      recordPayment(tokens.counsellorA, appId, 'UTR-RACE-A'),
      recordPayment(tokens.counsellorA, appId, 'UTR-RACE-B'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const pending = await prisma.application_payment.count({
      where: { application_id: appId, status: 'pending' },
    });
    expect(pending).toBe(1);
  }, 30000);

  it('direct edits: allowed in Payment Pending before the form, refused for an old-order row whose form was already confirmed', async () => {
    const patch = (id: number) =>
      request(http)
        .patch(`/api/applications/${id}`)
        .set(authHeader(tokens.counsellorA))
        .send({ address: 'Edited directly' });

    // New flow: Payment Pending comes BEFORE the form -> still editable.
    const fresh = await createApplication(tokens.counsellorA, 'EditFresh');
    await sendPlan(tokens.counsellorA, fresh);
    expect((await patch(fresh)).status).toBe(200);

    // Old order: form submitted + confirmed, now waiting on the fee -> corrections only.
    const legacy = await createApplication(tokens.counsellorA, 'EditLegacy');
    await prisma.application_stage_log.create({
      data: {
        application_id: legacy,
        event: 'accepted',
        from_stage: 'counsellor_review',
        to_stage: 'fee_pending',
        actor_id: ids.counsellorA,
        created_at: new Date(),
      },
    });
    await prisma.applications.update({ where: { application_id: legacy }, data: { stage: 'fee_pending' } });
    expect((await patch(legacy)).status).toBe(403);
  }, 30000);

  // ---- Operations / Finance visibility (see all, act on their own step) -------

  it('Operations sees every application read-only and acts only at Verification Pending', async () => {
    const leadId = await createApplication(tokens.counsellorA, 'OpsSeesLead');
    const lead = await detail(tokens.ops, leadId);
    expect(lead.status).toBe(200); // sees a Lead it does not own
    expect(lead.body.data.allowed_actions).toEqual([]); // ... but cannot act
    const edit = await request(http)
      .patch(`/api/applications/${leadId}`)
      .set(authHeader(tokens.ops))
      .send({ address: 'Changed by ops' });
    expect(edit.status).toBe(403); // ... nor edit it directly

    const verifId = await createAtVerification(tokens.counsellorA, 'OpsEnrolls');
    const d = await detail(tokens.ops, verifId);
    expect(d.body.data.allowed_actions).toEqual(
      expect.arrayContaining(['approve', 'reject', 'send_back']),
    );
    // Operations can reject with a reason (AW13).
    const reject = await request(http)
      .post(`/api/applications/${verifId}/sa-review`)
      .set(authHeader(tokens.ops))
      .send({ decision: 'reject', reason: 'Eligibility not met' });
    expect(reject.status).toBe(201);
    expect((await detail(tokens.ops, verifId)).body.data.effective_stage).toBe('rejected');
  }, 30000);

  it('Finance sees a Lead it does not own but cannot act on or edit it', async () => {
    const leadId = await createApplication(tokens.counsellorA, 'FinanceSeesLead');
    const d = await detail(tokens.accounts, leadId);
    expect(d.status).toBe(200);
    expect(d.body.data.allowed_actions).toEqual([]);
    expect(
      (await request(http).put(`/api/applications/${leadId}/payment-plan`).set(authHeader(tokens.accounts)).send(PLAN))
        .status,
    ).toBe(403);
    const edit = await request(http)
      .patch(`/api/applications/${leadId}`)
      .set(authHeader(tokens.accounts))
      .send({ address: 'Changed by finance' });
    expect(edit.status).toBe(403);
  }, 30000);

  // ---- hold / resume --------------------------------------------------------

  it('hold then resume keeps the stage and toggles on_hold', async () => {
    const appId = await createAtReview(tokens.counsellorA, 'Hold');
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

    const hold = await request(http)
      .post(`/api/applications/${appId}/hold`)
      .set(authHeader(tokens.counsellorA))
      .send({ reason: 'Awaiting documents', followup_date: tomorrow });
    expect(hold.status).toBe(201);
    let d = await detail(tokens.counsellorA, appId);
    expect(d.body.data.on_hold).toBe(true);
    expect(d.body.data.effective_stage).toBe('counsellor_review');
    expect(d.body.data.allowed_actions).toEqual(['resume']);

    const resume = await request(http)
      .post(`/api/applications/${appId}/resume`)
      .set(authHeader(tokens.counsellorA))
      .send({});
    expect(resume.status).toBe(201);
    d = await detail(tokens.counsellorA, appId);
    expect(d.body.data.on_hold).toBe(false);
    expect(d.body.data.allowed_actions).toEqual(expect.arrayContaining(['accept']));
  }, 30000);

  // ---- duplicate transaction number ----------------------------------------

  it('rejects a duplicate transaction number with 409', async () => {
    const app1 = await createApplication(tokens.counsellorA, 'Dup1');
    const app2 = await createApplication(tokens.counsellorA, 'Dup2');
    await sendPlan(tokens.counsellorA, app1);
    await sendPlan(tokens.counsellorA, app2);

    const first = await recordPayment(tokens.counsellorA, app1, 'DUP-TXN-777');
    expect(first.status).toBe(201);

    // Same number, different spacing/case -> normalised to the same active key.
    const second = await recordPayment(tokens.counsellorA, app2, ' dup txn 777 ');
    expect(second.status).toBe(409);
    expect(String(second.body.message).toLowerCase()).toContain('duplicate transaction');
  }, 30000);

  // ---- record-access denial matrix -----------------------------------------

  it('a counsellor cannot open another counsellor\'s application (403 Access denied)', async () => {
    const appId = await createApplication(tokens.counsellorA, 'Private');
    const mine = await detail(tokens.counsellorA, appId);
    expect(mine.status).toBe(200);

    const theirs = await detail(tokens.counsellorB, appId);
    expect(theirs.status).toBe(403);
    expect(String(theirs.body.message)).toBe('Access denied');
  }, 30000);

  it('a missing application is 404 for an in-scope user', async () => {
    const res = await detail(tokens.counsellorA, 999999999);
    expect(res.status).toBe(404);
  });

  it('Student and Telecaller JWTs are refused on /applications (403)', async () => {
    for (const key of ['student', 'telecaller']) {
      const res = await request(http).get('/api/applications').set(authHeader(tokens[key]));
      expect(res.status).toBe(403);
      expect(String(res.body.message).toLowerCase()).toContain('permission');
    }
  });

  it('GET /auth/me/access describes a counsellor as owner-scoped', async () => {
    const res = await request(http).get('/api/auth/me/access').set(authHeader(tokens.counsellorA));
    expect(res.status).toBe(200);
    expect(res.body.data.role_key).toBe('counsellor');
    expect(res.body.data.scope).toBe('owners');
    expect(res.body.data.owner_ids_count).toBe(1);
  });

  // ---- CRITIQUE #1: PATCH /applications/documents/:id record access -----------

  it("a counsellor cannot edit another counsellor's application document (403)", async () => {
    const appId = await createApplication(tokens.counsellorA, 'DocAccess');
    const doc = await prisma.student_document.create({
      data: {
        label: 'Original label',
        application_id: appId,
        created_at: new Date(),
      },
    });

    // Owner can edit the label.
    const mine = await request(http)
      .patch(`/api/applications/documents/${doc.student_document_id}`)
      .set(authHeader(tokens.counsellorA))
      .send({ label: 'Updated by owner' });
    expect(mine.status).toBe(200);

    // Another counsellor is out of scope -> 403.
    const theirs = await request(http)
      .patch(`/api/applications/documents/${doc.student_document_id}`)
      .set(authHeader(tokens.counsellorB))
      .send({ label: 'Hijacked' });
    expect(theirs.status).toBe(403);
    expect(String(theirs.body.message)).toBe('Access denied');

    // A client-supplied file path is ignored (only metadata changes here).
    const withFile = await request(http)
      .patch(`/api/applications/documents/${doc.student_document_id}`)
      .set(authHeader(tokens.counsellorA))
      .send({ label: 'Keep', file: '/etc/passwd' });
    expect(withFile.status).toBe(200);
    const after = await prisma.student_document.findUnique({
      where: { student_document_id: doc.student_document_id },
    });
    expect(after?.file ?? null).toBeNull();
    expect(after?.label).toBe('Keep');

    await prisma.student_document.deleteMany({ where: { student_document_id: doc.student_document_id } });
  }, 30000);

  // ---- CRITIQUE #2: consultant performance is permission-gated + scoped ------

  it('consultant performance: own 200, another counsellor 403, Student 403', async () => {
    const own = await request(http)
      .get(`/api/consultants/${ids.counsellorA}/performance`)
      .set(authHeader(tokens.counsellorA));
    expect(own.status).toBe(200);

    const other = await request(http)
      .get(`/api/consultants/${ids.counsellorB}/performance`)
      .set(authHeader(tokens.counsellorA));
    expect(other.status).toBe(403);

    const asStudent = await request(http)
      .get(`/api/consultants/${ids.counsellorA}/performance`)
      .set(authHeader(tokens.student));
    expect(asStudent.status).toBe(403);
    expect(String(asStudent.body.message).toLowerCase()).toContain('permission');
  }, 30000);

  // ---- CRITIQUE #5: stage-ownership of hold/resume + held-action refusal -----

  it('a counsellor cannot hold an application at Verification Pending (not their stage) -> 403', async () => {
    const appId = await createAtVerification(tokens.counsellorA, 'HoldVerif');
    expect((await detail(tokens.counsellorA, appId)).body.data.effective_stage).toBe('sa_verification');

    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const held = await request(http)
      .post(`/api/applications/${appId}/hold`)
      .set(authHeader(tokens.counsellorA))
      .send({ reason: 'Not my stage to hold', followup_date: tomorrow });
    expect(held.status).toBe(403);
  }, 30000);

  it('a counsellor cannot resume a hold Finance placed on a receipt; Finance can -> 403 / 201', async () => {
    const appId = await createApplication(tokens.counsellorA, 'ResumeFinanceHold');
    await sendPlan(tokens.counsellorA, appId);
    const pay = await recordPayment(tokens.counsellorA, appId, 'UTR-RESUME-FV-1');
    expect(pay.status).toBe(201);

    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const accountsHold = await request(http)
      .post(`/api/applications/${appId}/hold`)
      .set(authHeader(tokens.accounts))
      .send({ reason: 'Awaiting bank confirmation', followup_date: tomorrow });
    expect(accountsHold.status).toBe(201);

    const counsellorResume = await request(http)
      .post(`/api/applications/${appId}/resume`)
      .set(authHeader(tokens.counsellorA))
      .send({});
    expect(counsellorResume.status).toBe(403);

    const accountsResume = await request(http)
      .post(`/api/applications/${appId}/resume`)
      .set(authHeader(tokens.accounts))
      .send({});
    expect(accountsResume.status).toBe(201);
  }, 30000);

  it('an action on a held application is refused (409 resume first)', async () => {
    const appId = await createAtReview(tokens.counsellorA, 'HeldAction');
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const held = await request(http)
      .post(`/api/applications/${appId}/hold`)
      .set(authHeader(tokens.counsellorA))
      .send({ reason: 'Documents pending', followup_date: tomorrow });
    expect(held.status).toBe(201);

    const accept = await request(http)
      .post(`/api/applications/${appId}/accept`)
      .set(authHeader(tokens.counsellorA))
      .send({});
    expect(accept.status).toBe(409);
  }, 30000);

  // ---- CRITIQUE #4: a send_back landing first makes a racing approve 409 -----

  it('a send_back before approve makes the approve 409 (stage/claim guard)', async () => {
    const appId = await createAtVerification(tokens.counsellorA, 'RaceConvert');
    expect((await detail(tokens.sa, appId)).body.data.effective_stage).toBe('sa_verification');

    const back = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.sa))
      .send({ decision: 'send_back', reason: 'Re-check documents before approval' });
    expect(back.status).toBe(201);

    // The app is now at counsellor_review. A racing approve (via Super Admin, which
    // keeps visibility across stages) is refused: it is no longer at sa_verification,
    // so the stage check — and, behind it, the stage-guarded conversion claim — 409s.
    const approve = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.superadmin))
      .send({ identity_ok: true, eligibility_ok: true, legible_ok: true, program_ok: true, decision: 'approve' });
    expect(approve.status).toBe(409);
  }, 30000);

  // ---- CRITIQUE #6: a zero-document application cannot be approved -----------

  it('approval requires a verified document: zero-document approve is 400, then converts once verified', async () => {
    const appId = await createAtVerification(tokens.counsellorA, 'ZeroDoc');
    expect((await detail(tokens.sa, appId)).body.data.effective_stage).toBe('sa_verification');

    // No documents at all -> approval refused (400), application stays at sa_verification.
    const zero = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.sa))
      .send({ identity_ok: true, eligibility_ok: true, legible_ok: true, program_ok: true, decision: 'approve' });
    expect(zero.status).toBe(400);
    expect(String(zero.body.message).toLowerCase()).toContain('document');
    expect((await detail(tokens.sa, appId)).body.data.effective_stage).toBe('sa_verification');

    // A pending (unverified) document still blocks approval.
    const doc = await prisma.application_document.create({
      data: {
        application_id: appId,
        label: 'ID proof',
        file_path: 'application_documents/zerodoc-id.pdf',
        verification_status: 'pending',
        created_at: new Date(),
      },
    });
    const stillPending = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.sa))
      .send({ identity_ok: true, eligibility_ok: true, legible_ok: true, program_ok: true, decision: 'approve' });
    expect(stillPending.status).toBe(400);

    // Verify it, then approval converts.
    await request(http)
      .post(`/api/applications/${appId}/documents/${doc.id}/review`)
      .set(authHeader(tokens.sa))
      .send({ status: 'verified' });
    const approve = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.sa))
      .send({ identity_ok: true, eligibility_ok: true, legible_ok: true, program_ok: true, decision: 'approve' });
    expect(approve.status).toBe(201);
    expect(approve.body.data.student_no).toMatch(/^STU-\d{4}-\d{6}$/);
    studentUserIds.push(approve.body.data.student_user_id);
  }, 30000);

  // ---- CRITIQUE #1 twin: record access on PATCH/DELETE /students/documents/:id --

  it("students/documents: counsellor B cannot PATCH/DELETE counsellor A's document (403); owner ok; client file ignored", async () => {
    const appId = await createApplication(tokens.counsellorA, 'StudentDocAccess');
    const doc = await prisma.student_document.create({
      data: { label: 'Original label', application_id: appId, created_at: new Date() },
    });
    const docId = doc.student_document_id;

    // Owner can edit the label.
    const ownerEdit = await request(http)
      .patch(`/api/students/documents/${docId}`)
      .set(authHeader(tokens.counsellorA))
      .send({ label: 'Updated by owner' });
    expect(ownerEdit.status).toBe(200);

    // Another counsellor is out of scope -> 403 on PATCH and DELETE.
    const otherPatch = await request(http)
      .patch(`/api/students/documents/${docId}`)
      .set(authHeader(tokens.counsellorB))
      .send({ label: 'Hijacked' });
    expect(otherPatch.status).toBe(403);
    expect(String(otherPatch.body.message)).toBe('Access denied');

    const otherDelete = await request(http)
      .delete(`/api/students/documents/${docId}`)
      .set(authHeader(tokens.counsellorB));
    expect(otherDelete.status).toBe(403);
    expect(String(otherDelete.body.message)).toBe('Access denied');

    // A client-supplied file path is ignored (only metadata changes here).
    const withFile = await request(http)
      .patch(`/api/students/documents/${docId}`)
      .set(authHeader(tokens.counsellorA))
      .send({ label: 'Keep', file: '/etc/passwd' });
    expect(withFile.status).toBe(200);
    const after = await prisma.student_document.findUnique({
      where: { student_document_id: docId },
    });
    expect(after?.file ?? null).toBeNull();
    expect(after?.label).toBe('Keep');

    // The owner can delete (soft delete).
    const ownerDelete = await request(http)
      .delete(`/api/students/documents/${docId}`)
      .set(authHeader(tokens.counsellorA));
    expect(ownerDelete.status).toBe(200);
    const afterDelete = await prisma.student_document.findUnique({
      where: { student_document_id: docId },
    });
    expect(afterDelete?.deleted_at).not.toBeNull();

    await prisma.student_document.deleteMany({ where: { student_document_id: docId } });
  }, 30000);

  // ---- stage-ownership of corrections (CRITIQUE #5): TL/manager cannot edit ------

  it("corrections: a Team Leader who can VIEW a team member's row cannot correct it (403); the owner can (200)", async () => {
    const tlRole = await prisma.user_role.findFirst({
      where: { role_key: 'team_leader' },
      select: { id: true },
    });
    if (!tlRole) throw new Error('role_key team_leader not seeded — apply migration 002');
    const reviewPerm = await prisma.permissions.findFirst({
      where: { slug: 'crm:applications.review', deleted_at: null },
      select: { id: true },
    });
    if (!reviewPerm) throw new Error('permission crm:applications.review not seeded');

    // A Team Leader needs the review slug to even reach the corrections route, so
    // grant it to the role for this test — the point under test is stage-OWNERSHIP,
    // which must refuse the TL AFTER the slug + view guards have passed.
    const existingGrant = await prisma.role_permissions.findFirst({
      where: { role_id: tlRole.id, permission_id: reviewPerm.id, deleted_at: null },
      select: { id: true },
    });
    let grantId: number | null = null;
    if (!existingGrant) {
      const created = await prisma.role_permissions.create({
        data: { role_id: tlRole.id, permission_id: reviewPerm.id, created_on: new Date() },
      });
      grantId = created.id;
    }
    PermissionsGuard.invalidateCache(tlRole.id);

    try {
      // A Team Leader who sees counsellorA through the reports_to hierarchy.
      await mkStaff('correctTL', tlRole.id);
      await prisma.users.update({
        where: { id: ids.counsellorA },
        data: { reports_to: ids.correctTL },
      });
      app.get(RecordAccessService, { strict: false }).invalidate();

      const appId = await createAtReview(tokens.counsellorA, 'CorrectOwnership');

      // The TL can VIEW the row (reports_to scope)...
      const view = await detail(tokens.correctTL, appId);
      expect(view.status).toBe(200);

      // ...but correcting applicant fields is refused — not the stage owner — and
      // specifically by the stage-ownership check, not the permission guard.
      const tlCorrect = await request(http)
        .patch(`/api/applications/${appId}/corrections`)
        .set(authHeader(tokens.correctTL))
        .send({ remarks: 'TL must not be able to write this' });
      expect(tlCorrect.status).toBe(403);
      expect(String(tlCorrect.body.message).toLowerCase()).toContain('not allowed');

      // The owning counsellor can correct.
      const ownerCorrect = await request(http)
        .patch(`/api/applications/${appId}/corrections`)
        .set(authHeader(tokens.counsellorA))
        .send({ remarks: 'Owner correction' });
      expect(ownerCorrect.status).toBe(200);
    } finally {
      await prisma.users.update({
        where: { id: ids.counsellorA },
        data: { reports_to: null },
      });
      if (grantId != null) {
        await prisma.role_permissions.delete({ where: { id: grantId } });
      }
      PermissionsGuard.invalidateCache(tlRole.id);
      app.get(RecordAccessService, { strict: false }).invalidate();
    }
  }, 30000);

  // ---- CRITIQUE #4: the conversion CLAIM guard itself, not just the precheck -----

  it('the conversion claim 409s on a row that is no longer an unheld sa_verification row', async () => {
    const studentsSvc = app.get(StudentsService, { strict: false });
    const saActor = { userId: ids.sa, roleId: null as number | null };
    const runClaim = (application: applications) =>
      prisma.$transaction((tx) =>
        studentsSvc.runConversion(tx, application, saActor, {
          hashedPassword: 'x',
          event: 'converted',
          claimStageWhere: effectiveStageWhere('sa_verification'),
        }),
      );

    // (a) Stage guard: a row at counsellor_review fails the sa_verification claim
    //     even though the SA-approve precheck is bypassed here (direct runConversion).
    const stageAppId = await createApplication(tokens.counsellorA, 'ClaimStage');
    const stageApp = await prisma.applications.update({
      where: { application_id: stageAppId },
      data: { stage: 'counsellor_review', is_archived: false, hold_at: null, is_converted: null },
    });
    await expect(runClaim(stageApp)).rejects.toBeInstanceOf(ConflictException);

    // (b) Hold guard: an sa_verification row that is ON HOLD fails the claim.
    const heldAppId = await createApplication(tokens.counsellorA, 'ClaimHold');
    const heldApp = await prisma.applications.update({
      where: { application_id: heldAppId },
      data: { stage: 'sa_verification', is_archived: false, hold_at: new Date(), is_converted: null },
    });
    await expect(runClaim(heldApp)).rejects.toBeInstanceOf(ConflictException);

    // Neither row was converted — the claim threw before any write.
    for (const id of [stageAppId, heldAppId]) {
      const row = await prisma.applications.findUnique({ where: { application_id: id } });
      expect(row?.is_converted ?? null).not.toBe(1);
    }
  }, 30000);
});
