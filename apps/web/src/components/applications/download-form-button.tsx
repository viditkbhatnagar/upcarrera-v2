// "Download Application Form": the student's submitted form as a PDF. The route
// is auth-gated, so the bytes are fetched with the Bearer token and saved via a
// temporary object URL rather than a plain <a href>.
import { useState } from "react";
import { toast } from "sonner";
import { Download, Loader2 } from "lucide-react";
import { ApiError } from "@/lib/api";
import { applicationFormPdfUrl, type ApplicationDetail } from "@/lib/api/applications";
import { Button } from "@/components/ui/button";

const FORM_DONE_STAGES = new Set(["counsellor_review", "sa_verification", "converted"]);

/** The form exists once the student has submitted it (or it was marked received). */
export function hasSubmittedForm(app: Pick<ApplicationDetail, "effective_stage" | "passed_stages">): boolean {
  return (
    FORM_DONE_STAGES.has(app.effective_stage) ||
    (app.passed_stages ?? []).some((s) => FORM_DONE_STAGES.has(s))
  );
}

export function DownloadFormButton({ appId, fileName }: { appId: number; fileName: string }) {
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    try {
      const url = await applicationFormPdfUrl(appId);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.replace(/[^\w.-]+/g, "_")}-application-form.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      toast.error(
        err instanceof ApiError && err.status === 404
          ? "No submitted application form found for this application."
          : "Could not download the application form.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button variant="outline" size="sm" className="gap-1.5" onClick={download} disabled={busy}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
      Download Application Form
    </Button>
  );
}
