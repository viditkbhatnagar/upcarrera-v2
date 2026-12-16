// System Settings → Payment details: the upCarrera UPI ID and QR code that the
// payment-plan email and the student's /pay page show. Admin-only on the server
// (PATCH /settings rejects payment_upi_id from non-admins; the QR goes through
// the validated POST /settings/payment-qr upload).
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImageUp, Loader2, QrCode, Save } from "lucide-react";
import { apiFileBlobUrl, apiGet, apiPatch, apiUpload, ApiError } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

const UPI_KEY = "payment_upi_id";
const QR_KEY = "payment_upi_qr";
const SETTINGS_KEY = ["platform", "settings"] as const;
const UPI_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/;

type Settings = Record<string, string | null>;

function useQrPreview(qrPath: string | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!qrPath) {
      setUrl(null);
      return;
    }
    let revoked = false;
    let objectUrl: string | null = null;
    apiFileBlobUrl("/public/payment-qr", { v: qrPath })
      .then((u) => {
        objectUrl = u;
        if (revoked) URL.revokeObjectURL(u);
        else setUrl(u);
      })
      .catch(() => setUrl(null));
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [qrPath]);
  return url;
}

export function PaymentDetailsCard() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => apiGet<Settings>("/settings") });
  const [upi, setUpi] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const savedUpi = settings.data?.[UPI_KEY] ?? "";
  const qrUrl = useQrPreview(settings.data?.[QR_KEY]);

  useEffect(() => setUpi(savedUpi), [savedUpi]);

  const errMsg = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

  const saveUpi = useMutation({
    mutationFn: (value: string) => apiPatch<Settings>("/settings", { settings: { [UPI_KEY]: value || null } }),
    onSuccess: (data) => {
      qc.setQueryData(SETTINGS_KEY, data);
      toast.success("UPI ID saved.");
    },
    onError: (err) => toast.error(errMsg(err, "Could not save the UPI ID.")),
  });

  const uploadQr = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      return apiUpload<Settings>("/settings/payment-qr", fd);
    },
    onSuccess: (data) => {
      qc.setQueryData(SETTINGS_KEY, data);
      toast.success("QR code updated.");
    },
    onError: (err) => toast.error(errMsg(err, "Could not upload the QR code.")),
  });

  const trimmed = upi.trim();
  const invalid = trimmed !== "" && !UPI_RE.test(trimmed);

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <QrCode className="h-5 w-5 text-primary" /> Payment details
        </CardTitle>
        <CardDescription>
          Shown to students in the payment-plan email and on the Upload Payment Receipt page.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 sm:grid-cols-[1fr_auto]">
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) saveUpi.mutate(trimmed);
          }}
        >
          <Label htmlFor="upi-id">upCarrera UPI ID</Label>
          <Input
            id="upi-id"
            value={upi}
            placeholder="e.g. upcarrera@okicici"
            onChange={(e) => setUpi(e.target.value)}
            aria-invalid={invalid}
            disabled={settings.isLoading}
          />
          <p className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            {invalid ? "Enter a valid UPI ID (name@bank)." : "Leave empty to hide the UPI ID from students."}
          </p>
          <Button type="submit" size="sm" disabled={invalid || trimmed === savedUpi || saveUpi.isPending}>
            {saveUpi.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}
            Save UPI ID
          </Button>
        </form>

        <div className="flex flex-col items-center gap-2">
          <div className="grid h-40 w-40 place-items-center overflow-hidden rounded-xl border border-dashed border-border bg-muted/40">
            {qrUrl ? (
              <img src={qrUrl} alt="Current UPI QR code" className="h-full w-full object-contain" />
            ) : (
              <span className="px-3 text-center text-xs text-muted-foreground">No QR code uploaded</span>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) uploadQr.mutate(f);
            }}
          />
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={uploadQr.isPending}>
            {uploadQr.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ImageUp className="mr-1.5 h-4 w-4" />}
            {qrUrl ? "Replace QR" : "Upload QR"}
          </Button>
          <span className="text-[11px] text-muted-foreground">PNG or JPG, up to 2 MB</span>
        </div>
      </CardContent>
    </Card>
  );
}
