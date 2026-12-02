import { redirect } from "next/navigation";

// The draft's tabs: Versions now (P3); Changes, Deck proposals and Not in deck follow.
export default function PlanDraftPage() {
  redirect("/plan/draft/versions");
}
