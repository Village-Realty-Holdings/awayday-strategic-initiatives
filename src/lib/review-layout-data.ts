import { prisma } from "@/lib/prisma";
import { PILLAR_LAYOUT_SETTING_KEY, resolvePillarLayout, type PillarLayout } from "@/lib/review-layout";

/** The pillar layout for this request: `?layout=` when valid, else the admin's setting, else the default. */
export async function getPillarLayout(override?: string | string[] | null): Promise<PillarLayout> {
  const row = await prisma.setting.findUnique({ where: { key: PILLAR_LAYOUT_SETTING_KEY } });
  return resolvePillarLayout(row?.value ?? null, override);
}
