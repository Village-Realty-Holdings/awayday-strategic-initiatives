"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { str } from "@/lib/form";
import { audit } from "@/lib/audit";
import { flash } from "@/lib/flash";
import { requireAdmin } from "@/lib/session";
import { renameInLeads } from "@/lib/lead-names";
import { renameInTeam } from "@/lib/initiatives";


// True if a DIFFERENT roster member already uses this email. Pointing two rows
// at one email is what let the email-match path in upsertPersonDetails overwrite
// (hijack) the wrong person's record, so we refuse colliding emails up front.
async function emailTakenByOther(email: string | null, selfId: string | null): Promise<boolean> {
  if (!email) return false;
  const other = await prisma.rosterMember.findFirst({
    where: { email: { equals: email, mode: "insensitive" }, ...(selfId ? { NOT: { id: selfId } } : {}) },
    select: { id: true },
  });
  return Boolean(other);
}

// Owners are stored as names, so a renamed person keeps their SIs: the SI lead
// (which may list several people, "A / B / C"), the ELT sponsor and the working team. Milestones and
// action items follow too, because the Inbox finds a person's items by owner name.
async function relinkRenamedPerson(before: string, after: string) {
  const led = await prisma.initiative.findMany({ where: { teamLead: { contains: before, mode: "insensitive" } }, select: { id: true, teamLead: true } });
  for (const si of led) {
    const renamed = renameInLeads(si.teamLead, before, after);
    if (renamed && renamed !== si.teamLead) await prisma.initiative.update({ where: { id: si.id }, data: { teamLead: renamed } });
  }
  const teams = await prisma.initiative.findMany({ where: { supports: { contains: before, mode: "insensitive" } }, select: { id: true, supports: true } });
  for (const si of teams) {
    const renamed = renameInTeam(si.supports, before, after);
    if (renamed) await prisma.initiative.update({ where: { id: si.id }, data: { supports: renamed } });
  }
  await prisma.initiative.updateMany({ where: { secondaryLead: before }, data: { secondaryLead: after } });
  await prisma.initiativeMilestone.updateMany({ where: { owner: before }, data: { owner: after } });
  await prisma.initiativeActionItem.updateMany({ where: { owner: before }, data: { owner: after } });
}

/** The login account with this email. Compared here, exactly but for case, because a database ILIKE reads "_" as a wildcard. */
async function loginFor(email: string | null) {
  if (!email) return null;
  const key = email.toLowerCase();
  const found = await prisma.user.findMany({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, email: true, name: true } });
  return found.find((u) => u.email.toLowerCase() === key) ?? null;
}

// The Inbox and an SI lead's edit rights go by the name on the login, which is
// stored apart from the roster. Keep it the same as the People page. This runs on
// every save, not only a rename, so saving a person whose names already differ
// brings them back in line.
async function syncLoginName(actorId: string, login: Awaited<ReturnType<typeof loginFor>>, name: string | null) {
  if (!login || !name || login.name === name) return;
  await prisma.user.update({ where: { id: login.id }, data: { name } });
  await audit(actorId, "UPDATE", "User", login.id, { before: { name: login.name }, after: { name } });
}

export async function createRosterMember(formData: FormData) {
  const session = await requireAdmin();
  const email = str(formData, "email");
  if (await emailTakenByOther(email, null)) redirect("/admin/people?error=email_in_use");
  const created = await prisma.rosterMember.create({
    data: {
      name: str(formData, "name") ?? "Unnamed",
      position: str(formData, "position"),
      department: str(formData, "department"),
      email,
    },
  });
  await audit(session.user.id, "CREATE", "RosterMember", created.id, { after: created });
  revalidatePath("/admin/people");
  await flash("Person added");
  redirect("/admin/people");
}

export async function updateRosterMember(formData: FormData) {
  const session = await requireAdmin();
  const id = String(formData.get("id"));
  const before = await prisma.rosterMember.findUnique({ where: { id } });
  if (!before) redirect("/admin/people");
  const email = str(formData, "email");
  if (await emailTakenByOther(email, id)) redirect("/admin/people?error=email_in_use");
  const after = await prisma.rosterMember.update({
    where: { id },
    data: {
      name: str(formData, "name") ?? before.name,
      position: str(formData, "position"),
      department: str(formData, "department"),
      email,
    },
  });
  // Owners are stored as the person's name, so keep initiatives linked when a person is
  // renamed — relink BOTH the primary lead and the secondary lead (#29: secondary was missed).
  if (after.name !== before.name) {
    await relinkRenamedPerson(before.name, after.name);
    revalidatePath("/scorecard");
    revalidatePath("/admin/initiatives");
  }
  await audit(session.user.id, "UPDATE", "RosterMember", id, { before, after });
  await syncLoginName(session.user.id, await loginFor(after.email), str(formData, "name"));
  revalidatePath("/admin/people");
  await flash("Person updated");
  redirect("/admin/people");
}

// Edit a person's details from the People page, even one who only exists as a
// login (User) with no RosterMember yet — in that case we create/link a roster
// record keyed by email so position/department become editable (Jakob: "can't
// update Adam's position/dept once the account is set up").
export async function upsertPersonDetails(formData: FormData) {
  const session = await requireAdmin();
  const rosterId = str(formData, "rosterId");
  const email = str(formData, "email");
  const name = str(formData, "name") ?? "Unnamed";
  const position = str(formData, "position");
  const department = str(formData, "department");

  let target = rosterId ? await prisma.rosterMember.findUnique({ where: { id: rosterId } }) : null;
  if (!target && email) {
    target = await prisma.rosterMember.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });
  }

  // Refuse to set an email that already belongs to a different roster member.
  if (await emailTakenByOther(email, target?.id ?? null)) redirect("/admin/people?error=email_in_use");

  if (target) {
    const before = target;
    const after = await prisma.rosterMember.update({
      where: { id: target.id },
      data: { name, email: email ?? before.email, position, department },
    });
    if (after.name !== before.name) {
      await relinkRenamedPerson(before.name, after.name);
      revalidatePath("/scorecard");
      revalidatePath("/admin/initiatives");
    }
    await audit(session.user.id, "UPDATE", "RosterMember", after.id, { before, after });
    await syncLoginName(session.user.id, await loginFor(after.email), str(formData, "name"));
  } else {
    const created = await prisma.rosterMember.create({ data: { name, email, position, department } });
    await audit(session.user.id, "CREATE", "RosterMember", created.id, { after: created });
    // Until now the People page showed this person's login name, so that is the name being changed.
    const login = await loginFor(email);
    const posted = str(formData, "name");
    if (login && posted && login.name !== posted) {
      await relinkRenamedPerson(login.name, posted);
      revalidatePath("/scorecard");
      revalidatePath("/admin/initiatives");
    }
    await syncLoginName(session.user.id, login, posted);
  }
  revalidatePath("/admin/people");
  await flash("Details saved");
  redirect("/admin/people");
}

export async function deleteRosterMember(formData: FormData) {
  const session = await requireAdmin();
  const id = String(formData.get("id"));
  const before = await prisma.rosterMember.findUnique({ where: { id } });
  if (!before) redirect("/admin/people");
  await prisma.rosterMember.delete({ where: { id } });
  await audit(session.user.id, "DELETE", "RosterMember", id, { before });
  revalidatePath("/admin/people");
  await flash("Person removed");
  redirect("/admin/people");
}
