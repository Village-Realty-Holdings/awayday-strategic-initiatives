"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { str, num, clampInt, pick } from "@/lib/form";
import { flash } from "@/lib/flash";
import { audit } from "@/lib/audit";
import { requireSession } from "@/lib/session";
import { DEFAULT_MONTH_SETTING_KEY, PERIOD_PATTERN, parseDefaultMonth } from "@/lib/review-model";
import {
  EBITDA_SETTING_KEY,
  PILLARS_SETTING_KEY,
  GOAL_COLORS,
  bridgeFromForm,
  codeList,
  parseEbitdaBuild,
  parsePillarItems,
  parsePillars,
  type EbitdaBuildInput,
  type Pillar,
} from "@/lib/strategy-reference";
import { PILLAR_LAYOUT_SETTING_KEY, parsePillarLayout } from "@/lib/review-layout";
import { AI_FEATURES_SETTING_KEY, AI_FEATURES_VALUES, parseAiFeaturesValue, type AiFeaturesValue } from "@/lib/ai-features";

const PAGE = "/admin/reference";
const all = (fd: FormData, k: string) => fd.getAll(k).map((v) => (typeof v === "string" ? v : ""));

async function done(message: string, anchor: string): Promise<never> {
  revalidatePath(PAGE);
  await flash(message);
  redirect(`${PAGE}#${anchor}`);
}

async function saveSetting(key: string, value: unknown) {
  const json = JSON.stringify(value);
  await prisma.setting.upsert({ where: { key }, update: { value: json }, create: { key, value: json } });
}

/** EBITDA build: as-of, targets, YTD growth and the bridge rows. */
export async function adminSetEbitdaBuild(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const before = await prisma.setting.findUnique({ where: { key: EBITDA_SETTING_KEY } });
  const after: EbitdaBuildInput = {
    asOf: str(fd, "asOf")?.slice(0, 60) ?? "",
    target2026: num(fd, "target2026"),
    target2027: num(fd, "target2027"),
    ytdGrowth: num(fd, "ytdGrowth"),
    bridge: bridgeFromForm(all(fd, "bridgeLabel"), all(fd, "bridgeValue"), all(fd, "bridgeKind")),
  };
  await saveSetting(EBITDA_SETTING_KEY, after);
  await audit(session.user.id, "UPDATE", "Setting", EBITDA_SETTING_KEY, { before: parseEbitdaBuild(before?.value), after });
  await done("EBITDA build saved", "ebitda");
}

/**
 * The month the review and Inbox open on when the address names none. Blank
 * clears it, so they open on the last active month again.
 */
export async function adminSetDefaultMonth(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const month = str(fd, "month") ?? "";
  if (month && !PERIOD_PATTERN.test(month)) redirect(`${PAGE}?error=default-month#default-month`);
  const row = await prisma.setting.findUnique({ where: { key: DEFAULT_MONTH_SETTING_KEY } });
  const before = parseDefaultMonth(row?.value);
  if (month) {
    await prisma.setting.upsert({ where: { key: DEFAULT_MONTH_SETTING_KEY }, update: { value: month }, create: { key: DEFAULT_MONTH_SETTING_KEY, value: month } });
  } else {
    await prisma.setting.deleteMany({ where: { key: DEFAULT_MONTH_SETTING_KEY } });
  }
  await audit(session.user.id, "UPDATE", "Setting", DEFAULT_MONTH_SETTING_KEY, { before, after: month || null });
  // Every page that opens on the default month reads it.
  revalidatePath("/", "layout");
  await done(month ? "Default month saved" : "Default month cleared", "default-month");
}

// Pillars are stored without ids (re-derived from position on read).
const storedPillars = (ps: Pillar[]) =>
  ps.map((p) => ({ name: p.name, headline: p.headline, items: p.items.map(({ name, desc, cim, sis }) => ({ name, desc, cim, sis })) }));

/** Saves pillar `index`, or appends one when the index is past the end. */
export async function adminSavePillar(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const name = str(fd, "name")?.slice(0, 300);
  if (!name) redirect(`${PAGE}?error=pillar-name#pillars`);
  const row = await prisma.setting.findUnique({ where: { key: PILLARS_SETTING_KEY } });
  const pillars = storedPillars(parsePillars(row?.value));
  const index = clampInt(fd, "index", 0, pillars.length, pillars.length);
  const next = { name, headline: str(fd, "headline")?.slice(0, 300) ?? "", items: parsePillarItems(String(fd.get("items") ?? "")) };
  const before = pillars[index] ?? null;
  pillars[index] = next;
  await saveSetting(PILLARS_SETTING_KEY, pillars);
  await audit(session.user.id, before ? "UPDATE" : "CREATE", "Setting", PILLARS_SETTING_KEY, { before, after: next });
  await done(`Pillar "${name}" saved`, "pillars");
}

export async function adminDeletePillar(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const row = await prisma.setting.findUnique({ where: { key: PILLARS_SETTING_KEY } });
  const pillars = storedPillars(parsePillars(row?.value));
  const index = clampInt(fd, "index", 0, pillars.length, pillars.length);
  const [removed] = pillars.splice(index, 1);
  if (!removed) redirect(`${PAGE}#pillars`);
  await saveSetting(PILLARS_SETTING_KEY, pillars);
  await audit(session.user.id, "DELETE", "Setting", PILLARS_SETTING_KEY, { before: removed });
  await done(`Pillar "${removed.name}" deleted`, "pillars");
}

/** Creates a scorecard goal when `id` is blank, otherwise updates it. */
export async function adminSaveScorecardGoal(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const id = str(fd, "id");
  const name = str(fd, "name")?.slice(0, 200);
  const category = str(fd, "category")?.slice(0, 120);
  if (!name || !category) redirect(`${PAGE}?error=goal-name#goals`);
  const text = (k: string, max = 200) => str(fd, k)?.slice(0, max) ?? null;
  const data = {
    category,
    name,
    goal: text("goal"),
    ltm: text("ltm"),
    ytdBud: text("ytdBud"),
    status: text("status"),
    color: pick(fd, "color", GOAL_COLORS, "grey"),
    owner: text("owner"),
    cim: codeList(String(fd.get("cim") ?? "")),
    sis: codeList(String(fd.get("sis") ?? "")),
    notes: text("notes", 2000),
    order: clampInt(fd, "order", 0, 999, 0),
  };
  if (id) {
    const before = await prisma.scorecardGoal.findUnique({ where: { id } });
    if (!before) redirect(`${PAGE}?error=goal-missing#goals`);
    await prisma.scorecardGoal.update({ where: { id }, data });
    await audit(session.user.id, "UPDATE", "ScorecardGoal", id, { before, after: data });
  } else {
    const created = await prisma.scorecardGoal.create({ data });
    await audit(session.user.id, "CREATE", "ScorecardGoal", created.id, { after: data });
  }
  revalidatePath("/admin/initiatives", "layout");
  await done(`Goal "${name}" saved`, "goals");
}

export async function adminDeleteScorecardGoal(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const id = str(fd, "id");
  const before = id ? await prisma.scorecardGoal.findUnique({ where: { id } }) : null;
  if (!before) redirect(`${PAGE}#goals`);
  await prisma.scorecardGoal.delete({ where: { id: before.id } });
  await audit(session.user.id, "DELETE", "ScorecardGoal", before.id, { before });
  revalidatePath("/admin/initiatives", "layout");
  await done(`Goal "${before.name}" deleted`, "goals");
}

/** The review page's pillar layout, for everyone. `?layout=` on a review URL still overrides it per view. */
export async function adminSetPillarLayout(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const layout = parsePillarLayout(fd.get("layout"));
  if (!layout) redirect(`${PAGE}?error=layout#layout`);
  const before = await prisma.setting.findUnique({ where: { key: PILLAR_LAYOUT_SETTING_KEY } });
  await saveSetting(PILLAR_LAYOUT_SETTING_KEY, layout);
  await audit(session.user.id, before ? "UPDATE" : "CREATE", "Setting", PILLAR_LAYOUT_SETTING_KEY, {
    before: parsePillarLayout(before?.value),
    after: layout,
  });
  revalidatePath("/");
  revalidatePath("/review", "layout");
  await done("Review layout saved", "layout");
}

/** Turns the app's AI features (Ask, the review assistant, charter assists, draft from name) on or off for everyone. */
export async function adminSetAiFeatures(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const value = fd.get("ai");
  if (typeof value !== "string" || !(AI_FEATURES_VALUES as readonly string[]).includes(value)) redirect(`${PAGE}?error=ai#ai`);
  const next = value as AiFeaturesValue;
  const before = await prisma.setting.findUnique({ where: { key: AI_FEATURES_SETTING_KEY } });
  await prisma.setting.upsert({ where: { key: AI_FEATURES_SETTING_KEY }, update: { value: next }, create: { key: AI_FEATURES_SETTING_KEY, value: next } });
  await audit(session.user.id, before ? "UPDATE" : "CREATE", "Setting", AI_FEATURES_SETTING_KEY, { before: parseAiFeaturesValue(before?.value), after: next });
  // The shell (Ask, the Reporting link) and every AI button read this.
  revalidatePath("/", "layout");
  await done(next === "on" ? "AI features turned on" : "AI features turned off", "ai");
}
