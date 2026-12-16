// Public, no-login client for the student's "Upload Payment Receipt" page (/pay).
// Like lib/applicant-api.ts it never sends the staff Bearer token and never
// redirects to /login. The receipt token travels in a header (reads) or a form
// field (the upload) — never in a URL.

const BASE_URL =
  ((import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:3000/api").replace(
    /\/$/,
    "",
  );

/** Data-free reasons a receipt link can't be used (spec AW14). */
export type ReceiptLinkCode =
  | "LINK_INVALID"
  | "LINK_USED"
  | "LINK_REPLACED"
  | "LINK_EXPIRED"
  | "NOT_AWAITING";

export class ReceiptApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ReceiptApiError";
    this.status = status;
    this.code = code;
  }
}

export interface ReceiptPlanItem {
  label: string;
  amount: number;
  due_date: string | null;
}

export interface ReceiptSummary {
  application_id: string;
  first_name: string | null;
  university: string | null;
  course: string | null;
  intake: string | null;
  counsellor: { name: string | null; phone: string | null; email: string | null };
  plan: {
    plan_type: "instalment" | "loan";
    amount_now: number;
    total_amount: number | null;
    lender_name: string | null;
    loan_reference: string | null;
    loan_amount: number | null;
    loan_status: string | null;
    items: ReceiptPlanItem[];
  } | null;
  upi_id: string | null;
  qr_url: string | null;
  link_expires_at: string;
}

interface Envelope<T> {
  status: boolean;
  message: string;
  data: T;
  code?: string;
}

async function unwrap<T>(res: Response): Promise<T> {
  let body: Envelope<T> | null = null;
  try {
    body = (await res.json()) as Envelope<T>;
  } catch {
    body = null;
  }
  if (!res.ok || !body || body.status === false) {
    const code = body?.code ?? (body?.data as { code?: string } | null | undefined)?.code;
    throw new ReceiptApiError(body?.message ?? "Something went wrong. Please try again.", res.status, code);
  }
  return body.data;
}

export async function getReceiptSummary(token: string): Promise<ReceiptSummary> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/public/payment-receipt`, { headers: { "X-Receipt-Token": token } });
  } catch {
    throw new ReceiptApiError("We couldn't reach the server. Check your connection.", 0);
  }
  return unwrap<ReceiptSummary>(res);
}

export async function uploadReceipt(
  token: string,
  input: { amount: string; paid_on: string; txn_ref: string; file: File },
): Promise<{ received: true; amount: number; reference: string }> {
  const form = new FormData();
  form.append("token", token);
  form.append("amount", input.amount);
  form.append("paid_on", input.paid_on);
  form.append("txn_ref", input.txn_ref);
  form.append("file", input.file);
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/public/payment-receipt`, { method: "POST", body: form });
  } catch {
    throw new ReceiptApiError("We couldn't reach the server. Check your connection.", 0);
  }
  return unwrap(res);
}
