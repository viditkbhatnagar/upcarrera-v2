import type { INestApplication } from '@nestjs/common';
import type { Server } from 'http';
import request from 'supertest';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import { ADMIN_CREDENTIALS, authHeader, bootApp, loginAs } from './app.factory';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmailService, type SendEmailParams } from '../src/integrations/email.service';

/**
 * The payment-first admission flow, student side (developer note 16 Dec 2026):
 * payment plan Save & Send -> the student's no-login receipt upload -> Finance
 * verify / reject -> emails + bell notifications, plus the related staff pieces
 * (Download Application Form, tracker, timeline, payment settings).
 *
 * Email goes through the EmailService test seam (isConfigured + a sendEmail spy),
 * so every link is read out of the rendered email exactly as a student gets it.
 */
describe('Admission payment flow (e2e)', () => {
  let app: INestApplication;
  let http: Server;
  let prisma: PrismaService;
  let sent: SendEmailParams[] = [];

  const TAG = `e2e_pay_${Date.now()}`;
  const PASSWORD = 'PayFlow@12345';
  let phoneSeq = 0;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const appIds: number[] = [];

  const PDF = Buffer.from('%PDF-1.4\n%e2e receipt\n', 'utf8');
  const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('e2e-qr'),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const PLAN = {
    plan_type: 'instalment',
    amount_now: 5000,
    items: [
      { label: 'Registration fee', kind: 'registration', amount: 5000 },
      { label: 'Instalment 1', kind: 'instalment', amount: 20000, due_date: '2027-02-01' },
    ],
  };

  const uniquePhone = () => `97${String(Date.now()).slice(-7)}${phoneSeq++ % 10}`;
  let txnSeq = 0;
  const nextTxn = (l: string) => `${l}-${Date.now()}-${txnSeq++}`;

  async function mkStaff(key: string, roleKey: string): Promise<void> {
    const role = await prisma.user_role.findFirst({ where: { role_key: roleKey } });
    if (!role) throw new Error(`role_key ${roleKey} not seeded`);
    const username = `${TAG}_${key}`;
    const u = await prisma.users.create({
      data: {
        name: `${TAG} ${key}`,
        username,
        role_id: role.id,
        status: 1,
        password: await bcrypt.hash(PASSWORD, 10),
        phone: uniquePhone(),
        email: `${username}@e2e.local`,
        created_at: new Date(),
      },
    });
    tokens[key] = await loginAs(http, username, PASSWORD);
    ids[key] = u.id;
  }

  async function createApplication(label: string): Promise<number> {
    const res = await request(http)
      .post('/api/applications')
      .set(authHeader(tokens.counsellor))
      .send({
        name: `${TAG} ${label}`,
        phone: uniquePhone(),
        email: `${TAG}.${label}@e2e.local`.toLowerCase(),
        address: 'E2E Street',
      });
    expect(res.status).toBe(201);
    appIds.push(res.body.data.application_id);
    return res.body.data.application_id as number;
  }

  const savePlan = (appId: number, plan: object = PLAN, token = tokens.counsellor) =>
    request(http).put(`/api/applications/${appId}/payment-plan`).set(authHeader(token)).send(plan);

  const lastTo = (to: string) => [...sent].reverse().find((m) => m.to === to);
  /** The receipt token from the newest email to `to` (the /pay#t=... link). */
  function receiptToken(to: string): string {
    const html = lastTo(to)?.html ?? '';
    const m = html.match(/\/pay#t=([A-Za-z0-9_-]{43})/);
    if (!m) throw new Error(`no receipt link in the last email to ${to}`);
    return m[1];
  }
  const studentEmail = (label: string) => `${TAG}.${label}@e2e.local`.toLowerCase();

  const summary = (token: string) =>
    request(http).get('/api/public/payment-receipt').set('X-Receipt-Token', token);
  const upload = (token: string, over: Record<string, string> = {}) => {
    const f = { amount: '5000', paid_on: today, txn_ref: nextTxn('UPI'), ...over };
    return request(http)
      .post('/api/public/payment-receipt')
      .field('token', token)
      .field('amount', f.amount)
      .field('paid_on', f.paid_on)
      .field('txn_ref', f.txn_ref)
      .attach('file', PDF, { filename: 'receipt.pdf', contentType: 'application/pdf' });
  };
  const detail = (id: number, token = tokens.counsellor) =>
    request(http).get(`/api/applications/${id}`).set(authHeader(token));
  const pendingPayment = (id: number) =>
    prisma.application_payment.findFirst({ where: { application_id: id, status: 'pending' } });

  beforeAll(async () => {
    ({ app, http } = await bootApp());
    prisma = app.get(PrismaService);
    const email = app.get(EmailService);
    jest.spyOn(email, 'isConfigured', 'get').mockReturnValue(true);
    jest.spyOn(email, 'sendEmail').mockImplementation(async (p: SendEmailParams) => {
      sent.push(p);
      return { messageId: 'test' };
    });
    tokens.superadmin = await loginAs(http, ADMIN_CREDENTIALS.username, ADMIN_CREDENTIALS.password);
    await mkStaff('counsellor', 'counsellor');
    await mkStaff('accounts', 'accounts');
    await mkStaff('ops', 'operations');
    await mkStaff('admin', 'admin');
    await prisma.settings.deleteMany({ where: { item: { in: ['payment_upi_id', 'payment_upi_qr'] } } });
  }, 60000);

  afterAll(async () => {
    if (appIds.length) {
      const plans = await prisma.application_payment_plan.findMany({
        where: { application_id: { in: appIds } },
        select: { id: true },
      });
      await prisma.application_payment_plan_item.deleteMany({
        where: { plan_id: { in: plans.map((p) => p.id) } },
      });
      await prisma.application_payment_plan.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.application_payment.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.application_magic_link.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.application_stage_log.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.audit_log.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.application_form.deleteMany({ where: { application_id: { in: appIds } } });
      await prisma.applications.deleteMany({ where: { application_id: { in: appIds } } });
    }
    await prisma.notifications.deleteMany({ where: { user_id: { in: Object.values(ids) } } });
    await prisma.settings.deleteMany({ where: { item: { in: ['payment_upi_id', 'payment_upi_qr'] } } });
    await prisma.users.deleteMany({ where: { username: { startsWith: TAG } } });
    await app.close();
  });

  /**
   * The public receipt page is rate-limited per IP (5 uploads/min — correct in
   * production). Every test here runs from one IP, so clear the counters between
   * tests (same approach as applicant-magic-link.e2e-spec).
   */
  function resetThrottle(): void {
    const store = app.get<ThrottlerStorage>(ThrottlerStorage, { strict: false }) as unknown as {
      storage?: Map<string, unknown>;
      hitExpirations?: Map<string, unknown>;
    };
    if (!store?.storage) throw new Error('ThrottlerStorage.storage not reachable');
    store.storage.clear();
    store.hitExpirations?.clear();
  }

  beforeEach(() => {
    sent = [];
    resetThrottle();
  });

  // ---- settings: the UPI ID + QR the email shows ---------------------------------

  it('payment details are Admin-only and validated; the QR is served publicly', async () => {
    const patch = (token: string, settings: object) =>
      request(http).patch('/api/settings').set(authHeader(token)).send({ settings });
    expect((await patch(tokens.counsellor, { payment_upi_id: 'thief@okaxis' })).status).toBe(403);
    expect((await patch(tokens.admin, { payment_upi_id: 'not a upi' })).status).toBe(400);
    expect((await patch(tokens.admin, { payment_upi_qr: 'settings/x.png' })).status).toBe(400);
    expect((await patch(tokens.admin, { payment_upi_id: 'upcarrera@okicici' })).status).toBe(200);

    const notImage = await request(http)
      .post('/api/settings/payment-qr')
      .set(authHeader(tokens.admin))
      .attach('file', PDF, { filename: 'qr.pdf', contentType: 'application/pdf' });
    expect(notImage.status).toBe(400);
    const byCounsellor = await request(http)
      .post('/api/settings/payment-qr')
      .set(authHeader(tokens.counsellor))
      .attach('file', PNG, { filename: 'qr.png', contentType: 'image/png' });
    expect(byCounsellor.status).toBe(403);
    const ok = await request(http)
      .post('/api/settings/payment-qr')
      .set(authHeader(tokens.admin))
      .attach('file', PNG, { filename: 'qr.png', contentType: 'image/png' });
    expect(ok.status).toBe(201);

    const qr = await request(http).get('/api/public/payment-qr');
    expect(qr.status).toBe(200);
    expect(qr.headers['content-type']).toContain('image/png');
  });

  // ---- AW02 / AW03: the plan --------------------------------------------------------

  it('AW02 Save & Send: Payment Pending + the plan email with UPI ID, QR and an Upload Payment Receipt link', async () => {
    const appId = await createApplication('Plan');
    const res = await savePlan(appId, {
      ...PLAN,
      items: [...PLAN.items, { label: '<b>Inject</b>', kind: 'instalment', amount: 1000 }],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.email_status).toBe('sent');
    expect((await detail(appId)).body.data.effective_stage).toBe('fee_pending');

    const mail = lastTo(studentEmail('Plan'))!;
    expect(mail.subject).toContain('payment plan');
    expect(mail.html).toContain('Upload Payment Receipt');
    expect(mail.html).toContain('upcarrera@okicici'); // UPI ID
    expect(mail.html).toContain('/api/public/payment-qr'); // QR image
    expect(mail.html).toContain('₹5,000'); // amount to pay now
    expect(mail.html).toContain('&lt;b&gt;Inject&lt;/b&gt;'); // counsellor text escaped
    expect(mail.html).not.toContain('<b>Inject</b>');
    expect(mail.saveToSentItems).toBe(false); // the token never lands in Sent Items

    const plan = await request(http)
      .get(`/api/applications/${appId}/payment-plan`)
      .set(authHeader(tokens.counsellor));
    expect(plan.body.data.items).toHaveLength(3);
    expect(plan.body.data.sent_at).not.toBeNull();
  });

  it('AW03 Third-party loan: the lender is required; the email shows the loan', async () => {
    const appId = await createApplication('Loan');
    const noLender = await savePlan(appId, { plan_type: 'loan', amount_now: 5000 });
    expect(noLender.status).toBe(400);
    const ok = await savePlan(appId, {
      plan_type: 'loan',
      amount_now: 5000,
      loan: { lender_name: 'Propelld', loan_reference: 'LN-77', loan_amount: 150000, loan_status: 'Approved' },
    });
    expect(ok.status).toBe(200);
    expect((await detail(appId)).body.data.effective_stage).toBe('fee_pending');
    const html = lastTo(studentEmail('Loan'))!.html;
    expect(html).toContain('Propelld');
    expect(html).toContain('LN-77');
  });

  it('the plan can be edited and resent while Payment Pending; the older link is replaced', async () => {
    const appId = await createApplication('Resend');
    await savePlan(appId);
    const first = receiptToken(studentEmail('Resend'));
    const again = await savePlan(appId, { ...PLAN, amount_now: 6000 });
    expect(again.status).toBe(200);
    expect((await detail(appId)).body.data.effective_stage).toBe('fee_pending');
    const old = await summary(first);
    expect(old.status).toBe(410);
    expect(old.body.code ?? old.body.data?.code).toBeDefined();
    expect(JSON.stringify(old.body)).toContain('LINK_REPLACED');
    expect((await summary(receiptToken(studentEmail('Resend')))).body.data.plan.amount_now).toBe(6000);
  });

  // ---- AW04: the student uploads; AW14: used / invalid links ---------------------

  it('AW04 the student uploads from the email: stays Payment Pending, labelled, all notified, single use', async () => {
    const appId = await createApplication('Upload');
    await savePlan(appId);
    const token = receiptToken(studentEmail('Upload'));

    const page = await summary(token);
    expect(page.status).toBe(200);
    expect(page.body.data.plan.amount_now).toBe(5000);
    expect(page.body.data.upi_id).toBe('upcarrera@okicici');
    // Only what the student needs: the counsellor's contact is shown (spec), but
    // never the applicant's own email/phone or any other application's data.
    expect(page.body.data).not.toHaveProperty('email');
    expect(page.body.data).not.toHaveProperty('phone');
    expect(JSON.stringify(page.body.data)).not.toContain(studentEmail('Upload'));

    // Validation: a future date and a non-receipt file are refused.
    expect((await upload(token, { paid_on: '2099-01-01' })).status).toBe(400);
    // An impossible calendar date or an absurd amount is a 400, never a 500.
    expect((await upload(token, { paid_on: '2026-02-31' })).status).toBe(400);
    expect((await upload(token, { amount: '999999999' })).status).toBe(400);

    const res = await upload(token, { txn_ref: 'UPI-STUDENT-1' });
    expect(res.status).toBe(201);
    expect((await detail(appId)).body.data.effective_stage).toBe('fee_pending'); // never moves
    const p = await pendingPayment(appId);
    expect(p?.uploaded_by_type).toBe('student');

    // Receipt received email to the student.
    expect(lastTo(studentEmail('Upload'))?.subject).toContain('received your payment receipt');

    // Bell: counsellor, Finance and Operations.
    for (const who of ['counsellor', 'accounts', 'ops']) {
      const n = await prisma.notifications.count({
        where: { user_id: ids[who], title: 'Receipt submitted – awaiting verification' },
      });
      expect(n).toBeGreaterThan(0);
    }

    // Finance's queue shows who uploaded it.
    const queue = await request(http).get('/api/application-payments').set(authHeader(tokens.accounts));
    const row = queue.body.data.items.find((r: { application_id: number }) => r.application_id === appId);
    expect(row?.uploaded_by).toBe('Student');

    // Single use: the same link cannot upload again (AW14 — clear message, no data).
    const again = await upload(token);
    expect(again.status).toBe(410);
    expect(JSON.stringify(again.body)).toContain('LINK_USED');
    expect(again.body.data?.plan).toBeUndefined();
  });

  it('AW14 an invalid or expired link shows a clear message and no application data', async () => {
    const bad = await summary('x'.repeat(43));
    expect(bad.status).toBe(404);
    expect(JSON.stringify(bad.body)).toContain('LINK_INVALID');

    const appId = await createApplication('Expired');
    await savePlan(appId);
    const token = receiptToken(studentEmail('Expired'));
    await prisma.application_magic_link.updateMany({
      where: { application_id: appId, purpose: 'receipt' },
      data: { expires_at: new Date(Date.now() - 60_000) },
    });
    const expired = await summary(token);
    expect(expired.status).toBe(410);
    expect(JSON.stringify(expired.body)).toContain('LINK_EXPIRED');
    expect(JSON.stringify(expired.body)).not.toContain('Registration fee');
  });

  it('a receipt link can never open the application form (separate lanes)', async () => {
    const appId = await createApplication('Lanes');
    await savePlan(appId);
    const token = receiptToken(studentEmail('Lanes'));
    const form = await request(http).post('/api/public/application/session').send({ token });
    expect(form.status).toBe(404);
  });

  it('a reference number cannot be reused for another receipt (409)', async () => {
    const a = await createApplication('DupA');
    const b = await createApplication('DupB');
    await savePlan(a);
    await savePlan(b);
    expect((await upload(receiptToken(studentEmail('DupA')), { txn_ref: 'SAME-REF-999' })).status).toBe(201);
    const dup = await upload(receiptToken(studentEmail('DupB')), { txn_ref: 'same ref 999' });
    expect(dup.status).toBe(409);
  });

  // ---- AW06 / AW07: Finance -------------------------------------------------------

  it('AW06 Finance verifies: Paid, student emailed, receipt link retired, counsellor + Operations notified', async () => {
    const appId = await createApplication('Verify');
    await savePlan(appId);
    const token = receiptToken(studentEmail('Verify'));
    await upload(token);
    const p = await pendingPayment(appId);
    const v = await request(http)
      .post(`/api/application-payments/${p!.id}/verify`)
      .set(authHeader(tokens.accounts))
      .send({});
    expect(v.status).toBe(201);
    expect((await detail(appId)).body.data.effective_stage).toBe('paid');
    expect(lastTo(studentEmail('Verify'))?.subject).toContain('Payment confirmed');
    const live = await prisma.application_magic_link.count({
      where: { application_id: appId, purpose: 'receipt', revoked_at: null, consumed_at: null },
    });
    expect(live).toBe(0);
    for (const who of ['counsellor', 'ops']) {
      expect(
        await prisma.notifications.count({ where: { user_id: ids[who], title: 'Payment verified' } }),
      ).toBeGreaterThan(0);
    }
  });

  it('AW07 Finance rejects: stays Payment Pending; the student gets the reason + a fresh upload link that works', async () => {
    const appId = await createApplication('Reject');
    await savePlan(appId);
    await upload(receiptToken(studentEmail('Reject')));
    const p = await pendingPayment(appId);
    const r = await request(http)
      .post(`/api/application-payments/${p!.id}/mismatch`)
      .set(authHeader(tokens.accounts))
      .send({ reason: 'Amount <not> received' });
    expect(r.status).toBe(201);
    expect((await detail(appId)).body.data.effective_stage).toBe('fee_pending');
    const mail = lastTo(studentEmail('Reject'))!;
    expect(mail.subject).toContain('upload your payment receipt again');
    expect(mail.html).toContain('Amount &lt;not&gt; received'); // escaped reason
    expect(
      await prisma.notifications.count({ where: { user_id: ids.counsellor, title: 'Payment receipt rejected' } }),
    ).toBeGreaterThan(0);
    // The fresh link works.
    expect((await upload(receiptToken(studentEmail('Reject')))).status).toBe(201);
  });

  // ---- Form, verification, tracker, timeline ---------------------------------------

  it('Download Application Form: 404 before submission, a PDF after; tracker + timeline are real', async () => {
    const appId = await createApplication('Pdf');
    await savePlan(appId);
    await upload(receiptToken(studentEmail('Pdf')), { txn_ref: 'UPI-PDF-1' });
    const p = await pendingPayment(appId);
    await request(http).post(`/api/application-payments/${p!.id}/verify`).set(authHeader(tokens.accounts)).send({});

    const pdf = () =>
      request(http).get(`/api/applications/${appId}/form/pdf`).set(authHeader(tokens.counsellor));
    expect((await pdf()).status).toBe(404); // form not submitted yet

    const post = (path: string, token: string) =>
      request(http).post(`/api/applications/${appId}/${path}`).set(authHeader(token)).send({});
    // AW09 the counsellor's Send Application Form: emails the Start Application link.
    const sendForm = await request(http)
      .post(`/api/applications/${appId}/magic-link`)
      .set(authHeader(tokens.counsellor))
      .send({});
    expect(sendForm.status).toBe(201);
    expect((await detail(appId)).body.data.effective_stage).toBe('form_pending');
    const formMail = lastTo(studentEmail('Pdf'))!;
    expect(formMail.html).toContain('Start Application');
    // The student submits (simulated by Admin's paper-form escape hatch).
    expect((await post('mark-form-received', tokens.superadmin)).status).toBe(201);
    // Spec: form submitted notifies the counsellor and Operations.
    const confirm = await post('accept', tokens.counsellor);
    expect(confirm.body.data.stage).toBe('sa_verification');
    expect(
      await prisma.notifications.count({ where: { user_id: ids.ops, title: 'Ready for verification' } }),
    ).toBeGreaterThan(0);

    const file = await pdf();
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/pdf');

    // Operations rejects -> the tracker ticks only the stages actually passed.
    const reject = await request(http)
      .post(`/api/applications/${appId}/sa-review`)
      .set(authHeader(tokens.ops))
      .send({ decision: 'reject', reason: 'Eligibility not met' });
    expect(reject.status).toBe(201);
    const d = await detail(appId);
    expect(d.body.data.effective_stage).toBe('rejected');
    expect(d.body.data.passed_stages).toEqual(
      expect.arrayContaining(['lead_added', 'fee_pending', 'paid', 'form_pending', 'counsellor_review', 'sa_verification']),
    );
    expect(d.body.data.passed_stages).not.toContain('converted');
    // Spec stage 7: a Rejected application is shown with its reason.
    expect(d.body.data.rejection?.reason).toBe('Eligibility not met');
    expect(
      await prisma.notifications.count({ where: { user_id: ids.counsellor, title: 'Application rejected' } }),
    ).toBeGreaterThan(0);

    // Timeline: real entries with who did them.
    const tl = await request(http).get(`/api/applications/${appId}/timeline`).set(authHeader(tokens.counsellor));
    const items = tl.body.data.items as { event: string; actor_name: string | null }[];
    expect(items.find((i) => i.event === 'payment_recorded')?.actor_name).toBe('Student');
    expect(items.find((i) => i.event === 'fee_verified')?.actor_name).toBe(`${TAG} accounts`);
  }, 30000);
});
