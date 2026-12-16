// The stage action bar. Buttons are rendered ONLY from the server's
// `allowed_actions` — never hard-coded per stage/role. `correct` is excluded here
// because it is surfaced as inline editing in the Application Form tab. The page
// owns the dialogs and receives the chosen action through onAction.
import { Info, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ACTION_META, type WorkflowAction } from "./stage-model";

/**
 * A one-line status above the action bar, for states that are a LABEL inside a
 * stage rather than a stage of their own (spec: "Receipt submitted – awaiting
 * verification" in Payment Pending; "With admission team for verification").
 */
export function StageNote({
  tone = "info",
  children,
}: {
  tone?: "info" | "muted" | "danger";
  children: React.ReactNode;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-medium",
        tone === "info"
          ? "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200"
          : tone === "danger"
            ? "border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
            : "border-border bg-muted/40 text-muted-foreground",
      )}
    >
      <Info className="h-4 w-4 shrink-0" />
      {children}
    </div>
  );
}

interface StageActionBarProps {
  actions: WorkflowAction[];
  onAction: (action: WorkflowAction) => void;
  disabled?: boolean;
  /** Actions to render but keep disabled (e.g. verify/mismatch before the payment loads). */
  disabledActions?: readonly WorkflowAction[];
}

const BAR_ORDER: WorkflowAction[] = [
  "send_plan",
  "send_form",
  "resend_plan",
  "mark_form_received",
  "accept",
  "record_payment",
  "verify",
  "approve",
  "resume",
  "reopen",
  "mismatch",
  "hold",
  "convert",
];

export function StageActionBar({
  actions,
  onAction,
  disabled,
  disabledActions,
}: StageActionBarProps) {
  const visible = BAR_ORDER.filter((a) => actions.includes(a) && ACTION_META[a]);

  if (visible.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        <Lock className="h-4 w-4" />
        No actions are available to you at this stage.
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-4 py-3 shadow-card">
      <span className="mr-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        Actions
      </span>
      {visible.map((action) => {
        const meta = ACTION_META[action]!;
        const Icon = meta.icon;
        const variant =
          meta.tone === "primary" ? "default" : meta.tone === "destructive" ? "destructive" : "outline";
        return (
          <Button
            key={action}
            variant={variant}
            size="sm"
            disabled={disabled || disabledActions?.includes(action)}
            onClick={() => onAction(action)}
          >
            <Icon className="h-4 w-4" />
            {meta.label}
          </Button>
        );
      })}
    </div>
  );
}
