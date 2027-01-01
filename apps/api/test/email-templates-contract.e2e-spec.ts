import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EmailTemplatesService, EmailTemplateKey } from '../src/integrations/email-templates.service';

/**
 * The template/call-site contract.
 *
 * `render()` THROWS on any placeholder it cannot fill, and every call site catches and logs
 * that throw — so a template that reaches for a variable its caller does not pass does not
 * fail loudly, it silently stops sending that email. That is exactly how the enrolment email
 * broke once before (see email-templates-render.e2e-spec.ts).
 *
 * This spec pins the contract from the template side: each entry below is EXACTLY the set of
 * variables that template's call site supplies. Rendering with only those must succeed, which
 * proves every remaining placeholder is covered by brandDefaults(). Restyle a template freely
 * — but the moment it uses a variable nobody supplies, this fails instead of production.
 */
const CALLER_VARS: Record<EmailTemplateKey, Record<string, string>> = {
  'user-invite': {
    email: 'asha@example.com',
    first_name: 'Asha',
    invited_by: 'Ravi',
    login_url: 'https://admin.upcarrera.com/auth',
    role: 'Admission Operations',
    temp_password: 'Kp7#mQ2v',
  },
  'password-reset-otp': {
    email: 'asha@example.com',
    first_name: 'Asha',
    otp_code: '482913',
    otp_expiry_minutes: '10',
    request_time: '29 Dec 2026, 11:05 PM IST',
  },
  'application-magic-link': {
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    link_expiry_date: '08 Jan 2027',
    magic_link: 'https://apply.upcarrera.com/f/abc123',
    resend_notice_html: '',
    specialisation: 'Finance',
    university: 'Example University',
  },
  'application-form-reopened': {
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    first_name: 'Asha',
    link_expiry_date: '08 Jan 2027',
    magic_link: 'https://apply.upcarrera.com/f/abc123',
    reason: 'Photo was unreadable',
  },
  'application-submitted': {
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    pdf_filename: 'APP-123.pdf',
    specialisation: 'Finance',
    submitted_at: '06 Jan 2027, 11:20 AM',
    university: 'Example University',
  },
  'application-approved': {
    application_id: 'APP-123',
    approved_at: '07 Nov 2026, 3:00 pm',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    specialisation: 'Finance',
    university: 'Example University',
  },
  'application-rejected': {
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    rejected_at: '07 Nov 2026, 3:00 pm',
    rejection_reason: 'Documents did not match',
    university: 'Example University',
  },
  'fee-verified': {
    application_id: 'APP-123',
    application_url: 'https://admin.upcarrera.com/students/applications/1',
    counsellor_first_name: 'Ravi',
    course: 'MBA',
    fee_amount: '₹5,000',
    fee_type: 'Registration fee',
    intake: 'Jan 2026',
    paid_at: '06 Jan 2027',
    payment_mode: 'UPI',
    payment_reference: 'UPI-9988',
    student_name: 'Asha Rao',
    student_phone: '+91 90000 00001',
    university: 'Example University',
    verified_at: '07 Jan 2027',
    verified_by: 'Nisha',
  },
  'payment-confirmed': {
    application_id: 'APP-123',
    balance_due: '₹20,000',
    balance_due_date: '01 Feb 2027',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    fee_amount: '₹5,000',
    fee_type: 'Registration fee',
    first_name: 'Asha',
    intake: 'Jan 2026',
    invoice_filename: 'INV-1.pdf',
    invoice_number: 'INV-1',
    paid_at: '06 Jan 2027',
    payment_mode: 'UPI',
    payment_reference: 'UPI-9988',
    university: 'Example University',
    verified_at: '07 Jan 2027',
  },
  'payment-rejected': {
    application_id: 'APP-123',
    application_url: 'https://admin.upcarrera.com/students/applications/1',
    counsellor_first_name: 'Ravi',
    course: 'MBA',
    fee_amount: '₹5,000',
    fee_type: 'Registration fee',
    finance_notes: 'Reference not found',
    intake: 'Jan 2026',
    paid_at: '06 Jan 2027',
    payment_mode: 'UPI',
    payment_reference: 'UPI-9988',
    rejected_at: '07 Jan 2027',
    rejected_by: 'Nisha',
    rejection_reason: 'Reference not found',
    student_name: 'Asha Rao',
    student_phone: '+91 90000 00001',
    university: 'Example University',
  },
  'payment-plan': {
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    link_expiry_date: '08 Jan 2027',
    plan_html: '<tr><td>Registration</td></tr>',
    receipt_link: 'https://apply.upcarrera.com/r/abc123',
    specialisation: 'Finance',
    university: 'Example University',
    upi_html: '',
  },
  'receipt-received': {
    amount: '₹5,000',
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    payment_reference: 'UPI-9988',
    specialisation: 'Finance',
    university: 'Example University',
  },
  'payment-verified-student': {
    amount: '₹5,000',
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    specialisation: 'Finance',
    university: 'Example University',
  },
  'receipt-rejected-student': {
    application_id: 'APP-123',
    counsellor_email: 'ravi@example.com',
    counsellor_name: 'Ravi',
    counsellor_phone: '+91 90000 00000',
    course: 'MBA',
    first_name: 'Asha',
    intake: 'Jan 2026',
    link_expiry_date: '08 Jan 2027',
    receipt_link: 'https://apply.upcarrera.com/r/abc123',
    rejection_reason: 'Receipt was unreadable',
    specialisation: 'Finance',
    university: 'Example University',
  },
  'email-updated': { name: 'Asha', new_email: 'new@example.com' },
};

const TEMPLATE_DIR = join(__dirname, '..', 'src', 'integrations', 'email-templates');

/** Gmail clips a message body larger than ~102 KB and hides the footer behind "View entire message". */
const GMAIL_CLIP_BYTES = 102_000;

describe('Email template contract', () => {
  let svc: EmailTemplatesService;

  beforeAll(() => {
    svc = new EmailTemplatesService();
    svc.onModuleInit();
  });

  const keys = Object.keys(CALLER_VARS) as EmailTemplateKey[];

  it('every template on disk is covered by this spec', () => {
    const onDisk = readdirSync(TEMPLATE_DIR)
      .filter((f) => f.endsWith('.html'))
      .map((f) => f.replace(/\.html$/, ''))
      .sort();
    expect(onDisk).toEqual([...keys].sort());
  });

  it.each(keys)('%s renders from its call site vars alone', (key) => {
    const rendered = svc.render(key, CALLER_VARS[key]);
    expect(rendered.subject.length).toBeGreaterThan(0);
    expect(rendered.html).not.toMatch(/\{\{/);
  });

  it.each(keys)('%s leaves no unresolved image or asset reference', (key) => {
    const { html } = svc.render(key, CALLER_VARS[key]);
    // Base64 art is why Naji's originals were 88-117 KB; hosted URLs keep them ~12-17 KB.
    expect(html).not.toContain('data:image/png;base64');
    expect(html).not.toContain('src="#"');
  });

  it.each(keys)('%s stays under the Gmail clipping limit', (key) => {
    const { html } = svc.render(key, CALLER_VARS[key]);
    expect(html.length).toBeLessThan(GMAIL_CLIP_BYTES);
  });

  it.each(keys)('%s carries no sample data from the design files', (key) => {
    const raw = readFileSync(join(TEMPLATE_DIR, `${key}.html`), 'utf8');
    // Names, codes and addresses from the sample designs. A real send must never show these.
    for (const sample of ['Meera', 'Aisha', 'Anjali R.', '482913', 'Kp7#mQ2v', 'upcarreraskills.com']) {
      expect(raw).not.toContain(sample);
    }
  });

  it.each(keys)('%s points contact details at tel: or mailto:, never an action link', (key) => {
    const raw = readFileSync(join(TEMPLATE_DIR, `${key}.html`), 'utf8');

    // Naji's designs ship every button as href="#", so the conversion replaced
    // them -- and a blanket replace pointed the counsellor's "WhatsApp <number>"
    // button at {{receipt_link}} / {{magic_link}}. On application-magic-link that
    // handed out a personal sign-in link from a button captioned as a phone
    // number, in an email that tells the reader not to share that link.
    //
    // Rule: if an anchor's visible text is a phone number or an address, its href
    // must be tel: or mailto:.
    const offenders: string[] = [];
    for (const m of raw.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gs)) {
      const [, href, inner] = m;
      const text = inner.replace(/<[^>]+>/g, '');
      const isContact = /\{\{\s*(counsellor_phone|counsellor_email|support_email|finance_email)\s*\}\}/.test(text);
      if (!isContact) continue;
      if (!/^(tel:|mailto:)/.test(href)) offenders.push(`${text.trim()} -> ${href}`);
    }

    expect({ key, offenders }).toEqual({ key, offenders: [] });
  });

  it('escapes a hostile value rather than rendering it as markup', () => {
    const { html } = svc.render('password-reset-otp', {
      ...CALLER_VARS['password-reset-otp'],
      first_name: '<img src=x onerror=alert(1)>',
    });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });
});
