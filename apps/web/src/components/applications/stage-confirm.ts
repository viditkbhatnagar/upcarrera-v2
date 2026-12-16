// The confirm-then-run stage actions, shared by the counsellor application page
// and the admin application page so their wording and behaviour cannot drift
// apart (they had diverged into two copies of the same table).
import type { Stage, WorkflowAction } from "@/lib/api/applications";
import { STAGE_META, stageLabel } from "./stage-model";
import {
  acceptApplication,
  convertApplication,
  markFormReceived,
} from "@/lib/api/applications";
import { issueMagicLink } from "@/lib/api/magic-link";

/** Actions that run after a simple confirm dialog (no form). "Generate Payment
 * Plan" / "Edit & Resend Plan" are NOT here: they open the plan builder. */
export type ConfirmAction = Extract<
  WorkflowAction,
  "send_form" | "accept" | "mark_form_received" | "convert"
>;

/** Actions that open the payment-plan builder dialog. */
export const PLAN_ACTIONS: readonly WorkflowAction[] = ["send_plan", "resend_plan"];

export const CONFIRM_ACTIONS: readonly ConfirmAction[] = [
  "send_form",
  "accept",
  "mark_form_received",
  "convert",
];

export function isConfirmAction(action: WorkflowAction): action is ConfirmAction {
  return (CONFIRM_ACTIONS as readonly string[]).includes(action);
}

export const CONFIRM_COPY: Record<
  ConfirmAction,
  { title: string; description: string; confirmLabel: string; destructive?: boolean }
> = {
  send_form: {
    title: "Send the application form?",
    description:
      "Emails the student the Start Application link and moves the application to Form Pending.",
    confirmLabel: "Send form",
  },
  accept: {
    title: "Confirm & forward?",
    description:
      "Confirms you have reviewed the submitted application and forwards it to the admission team (Verification Pending). If no payment has been verified yet, it goes to Payment Pending first.",
    confirmLabel: "Confirm & Forward",
  },
  mark_form_received: {
    title: "Mark the form as received?",
    description:
      "Use only for a form received on paper: moves the application to Form Submitted.",
    confirmLabel: "Mark received",
  },
  convert: {
    title: "Convert to student?",
    description: "Creates the student record from this application. This cannot be undone.",
    confirmLabel: "Convert",
  },
};

/**
 * The success toast, naming the stage the SERVER actually moved to — some moves
 * are routed (Confirm & Forward can land in Payment Pending for an old-order
 * application), so the UI must not assume the default target.
 */
export function confirmSuccessMessage(result: unknown): string {
  const stage = (result as { stage?: unknown } | null)?.stage;
  return typeof stage === "string" && stage in STAGE_META
    ? `Moved to ${stageLabel(stage as Stage)}.`
    : "Done.";
}

/**
 * Run a confirmed action. "Send Application Form" goes through the magic-link
 * endpoint so the student is actually EMAILED the Start Application link (the
 * bare /send-form endpoint only moves the stage).
 */
export function runConfirmAction(action: ConfirmAction, id: number): Promise<unknown> {
  switch (action) {
    case "send_form":
      return issueMagicLink(id, false);
    case "accept":
      return acceptApplication(id);
    case "mark_form_received":
      return markFormReceived(id);
    case "convert":
      return convertApplication(id);
  }
}
