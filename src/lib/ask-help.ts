// How to use SI, for Ask: short help topics kept in source (reviewed like
// code, bundled with the app; never stored in the database). Each topic names
// the roles it is for, so Ask never explains a screen to someone who can't open
// it. Plain text only.

export type AskRole = "admin" | "editor" | "user";
export type HelpTopic = { id: string; title: string; roles: readonly AskRole[]; text: string };

const ALL: readonly AskRole[] = ["user", "editor", "admin"];
const EDITORS: readonly AskRole[] = ["editor", "admin"];
const ADMINS: readonly AskRole[] = ["admin"];

/** The platform role as Ask sees it: anything that is not admin or editor is a read-only user. */
export function askRole(role: string | null | undefined): AskRole {
  return role === "admin" ? "admin" : role === "editor" ? "editor" : "user";
}

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: "review",
    title: "The Strategy Review",
    roles: ALL,
    text: "The Strategy Review (the home page, and /review/YYYY-MM for a month) is the monthly board review: the strategy house (mission, value creation pillars and enablers), the summary, the financials, each pillar's measure, status and so-whats, the SIs behind it, upcoming milestones and Asks by leader, and the sources. The month switcher at the top moves between months; a month is a draft until Strategy publishes it, after which it is final.",
  },
  {
    id: "reading",
    title: "Reading the review",
    roles: ALL,
    text: "Each pillar card shows its primary measure for the month with the basis it is read on (for example YTD), the target, and a status (Ahead, On track, Behind). So-whats are the takeaways Strategy writes for each section. Metric definitions (/definitions) explain every metric, where its values come from and the latest month with data.",
  },
  {
    id: "inbox",
    title: "Inbox and SI updates",
    roles: ALL,
    text: "Inbox (/inbox) holds your monthly update and KPI values for each SI you lead, the milestones and action items you own, and ELT asks on your SIs. Updates feed the review and Asks by leader. Ticking an item off saves it. A month's updates close when its review is published.",
  },
  {
    id: "pages",
    title: "Other pages",
    roles: ALL,
    text: "Below the line (/below-the-line): pick a pillar or enabler to see its SIs and the below-the-line work teams run alongside them. Timeline (/timeline): each initiative's start-to-target window with progress and a today marker. Each SI has a charter page with its objective, deliverables, milestones and leads.",
  },
  {
    id: "ask",
    title: "Ask",
    roles: ALL,
    text: "Ask (top right) answers questions about how to use SI and about the board: the published reviews and a live snapshot of the portfolio (initiative health, critical risks, the EBITDA build). Answers are generated; check them before quoting. It can't change anything.",
  },
  {
    id: "edit-mode",
    title: "Edit Mode",
    roles: EDITORS,
    text: "Editors and admins turn on Edit Mode with Edit review on a month's review. Each editable section is outlined; click one to edit it in a dialog (so-whats, details, a pillar's status or measure value, SI updates). Measures and financials loaded from data imports can't be edited there. A published month's own content is locked until an admin unpublishes it. Done editing (or Escape) leaves Edit Mode.",
  },
  {
    id: "publish",
    title: "Publishing a month",
    roles: ADMINS,
    text: "Admins publish from the Edit Mode bar (Publish…), which opens the full editor for the month: header details (prepared by, meeting date, updates due, data as of) and the so-whats, then Publish. Publishing makes the month final and closes its SI updates; Unpublish… reopens it. The published review's text is what Ask answers from.",
  },
  {
    id: "resources",
    title: "Resources",
    roles: ADMINS,
    text: "Resources (sidebar, admins) are the documents the review draws on, in one ranked list with SI App (the app's automatic imports) and people's manual input. Drop a file to add it; a file already stored is recognised and not stored again. Claude reads the values a file states. For each field, priority's pick is the highest-ranked source that states a value; Accept all from priority takes those picks, and fields where sources disagree are left for you. Move a resource up or down to change its rank.",
  },
  {
    id: "assistant",
    title: "The review assistant",
    roles: ADMINS,
    text: "In Edit Mode, the AI button opens the review assistant: a private chat for the month that starts from a checklist (sources, values read, priority, exceptions, narrative, details, publish). Attach a file or type @ to attach a resource or an earlier review. It only suggests: each suggestion shows over the review section it changes, with Accept or Reject.",
  },
  {
    id: "admin",
    title: "Admin and settings",
    roles: ADMINS,
    text: "Admin and Settings are in the account menu (your name, top right). Admin holds people and roles, plans, the strategy reference (including the AI on/off switch), measure mappings, data sources and data quality, the review brief, charter decks, connected apps and AI telemetry.",
  },
  {
    id: "roles",
    title: "Roles",
    roles: ALL,
    text: "There are three roles. Users read the review and pages and post updates for the SIs they lead. Editors can also edit the review in Edit Mode. Admins also publish months, manage Resources, use the review assistant and run Admin.",
  },
];

/** The help topics a role may see. */
export function helpFor(role: AskRole): HelpTopic[] {
  return HELP_TOPICS.filter((t) => t.roles.includes(role));
}
