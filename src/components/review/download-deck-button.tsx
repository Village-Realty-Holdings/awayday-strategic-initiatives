"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Download, Loader2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { DeckModel } from "@/lib/review-deck";

/** The logo the template's footer and cover use, as a data URL. */
async function logoData(): Promise<string> {
  const response = await fetch("/awayday-logo.png");
  if (!response.ok) throw new Error(`Logo request failed (${response.status})`);
  const blob = await response.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the logo"));
    reader.readAsDataURL(blob);
  });
}

/**
 * Builds the month's review as a PowerPoint on the Awayday template, in the
 * browser, from the same figures and words the page shows. pptxgenjs is only
 * loaded when the button is clicked.
 */
export function DownloadDeckButton({ model }: { model: DeckModel }) {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const [{ default: PptxGenJS }, { renderReviewDeck }, logo] = await Promise.all([import("pptxgenjs"), import("@/lib/review-deck-pptx"), logoData()]);
      await renderReviewDeck(PptxGenJS, model, logo).writeFile({ fileName: model.fileName });
    } catch (error) {
      console.error("Deck download failed", error);
      toast.error("Couldn't build the deck. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant="secondary" size="sm" onClick={download} disabled={busy} aria-busy={busy}>
      {busy ? <Loader2 size={12} aria-hidden className="animate-spin" /> : <Download size={12} aria-hidden />} Download deck
    </Button>
  );
}
