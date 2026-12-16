import type { Stage } from "@/lib/api/applications";

/**
 * Counsellor tabs -> backend workflow stages, one tab per stage in the
 * payment-first order (developer note, 16 Dec 2026). Each tab is now the real
 * stage it names: previously "Paid" showed fee_verification (a receipt still
 * WAITING for Finance) and "Approval Waiting" lumped the counsellor's own review
 * together with the admission team's verification.
 * Order here is the on-screen tab order ("All" is appended by the screen).
 */
export const TABS: readonly { label: string; stages: readonly Stage[] }[] = [
  { label: "Lead", stages: ["lead_added"] },
  { label: "Payment Pending", stages: ["fee_pending"] },
  { label: "Paid", stages: ["paid"] },
  { label: "Form Pending", stages: ["form_pending"] },
  { label: "Form Submitted", stages: ["counsellor_review"] },
  { label: "Verification Pending", stages: ["sa_verification"] },
  { label: "Enrolled", stages: ["converted"] },
  { label: "Rejected", stages: ["rejected"] },
];

export const TAB_ALL = "All";

/** Backend stages a tab covers, or undefined for "All". */
export function tabStages(label: string): readonly Stage[] | undefined {
  return TABS.find((t) => t.label === label)?.stages;
}

/** Tab count = sum of its mapped backend stage counts. */
export function tabCount(
  label: string,
  counts: Partial<Record<Stage, number>> | undefined,
): number | undefined {
  const stages = tabStages(label);
  if (!counts || !stages) return undefined;
  return stages.reduce((sum, s) => sum + (counts[s] ?? 0), 0);
}
