/**
 * The pillar and enabler objectives and owners from the post-board charter
 * deck v3 ("261124 Awayday SI master - post-board charters v3", 24 Nov 2026),
 * which wait as pending items in the draft deck review. Decided by Angel on
 * 2026-12-01: apply the TRevPAR objective, the owner changes and the other
 * objective changes, with the v3 deck and the October 2026 Results page as
 * the sources.
 *
 * Each line is the deck's own wording (the slide is noted). The October page
 * states no objectives, so the deck alone settles them. For owners, the page
 * (data as of 16 Nov) still lists Retention and Margin under "Dan Yankley,
 * Justin Ridgeway · Lead: Kyle Sullivan"; the deck is later (24 Nov) and is
 * the post-board charter, so its owners are used.
 *
 * Not here, and left in the deck review for an admin: the initiative-level
 * items (names, leads, sponsors, milestones, new and retired initiatives) and
 * the enablers' FY27 target lines. Guest Experience has no pillar slide in the
 * deck, so its owners stay as stored. Run by
 * prisma/configure-deck-review-pillars-2026-12.ts (dry run by default).
 */

import type { AreaField, Correction } from "./reviewed-corrections";

const DECK = "Post-board charter deck v3 (24 Nov 2026)";

const LINES: { code: string; field: Extract<AreaField, "goal" | "owner">; slide: number; from: string; to: string }[] = [
  { code: "TECH", field: "goal", slide: 6, from: "Put frontier technology and AI in the hands of every team, so Awayday runs on a platform built for a $300M business.", to: "Frontier technology and AI in every team's hands, on a platform built for a $300M business." },
  { code: "TECH", field: "owner", slide: 6, from: "Tom Chess / Mohan Chandolu", to: "Tom Chess / Mohan Chandolu / Joshua Chung / Rob Rogers" },
  { code: "TALENT", field: "goal", slide: 7, from: "Build the strongest team in the industry, with the incentives, development and org design a $300M business needs.", to: "Build the industry's strongest teams and talent engine, aligning talent, rewards, development, organization design, and career growth to enable a $300M business." },
  { code: "TALENT", field: "owner", slide: 7, from: "Dave Galford / Adam Hamdan", to: "Tricia Berry / Dave Galford / Adam Hamdan / Alastair Butler / Hunter Ferguson" },
  { code: "FINANCE", field: "goal", slide: 7, from: "By the end of 2027, Finance runs a standardized, largely automated close and forecast process, with FP&A partnered regionally, supporting a $300M EBITDA business.", to: "A standardized, largely automated close and forecast, with FP&A partnered regionally." },
  { code: "FINANCE", field: "owner", slide: 7, from: "David Reed / Kyle Campbell", to: "David Reed / Kyle Campbell / Brett Hawks" },
  { code: "MARKETING", field: "goal", slide: 5, from: "Build direct demand and brand strength that lowers what it costs us to win owners and guests.", to: "Win more lookers and bookers: our listings get the most views and bookings on OTAs, and our brands sit at the top of search results direct." },
  { code: "M&A", field: "goal", slide: 3, from: "Deepen our moat as the acquirer of choice in the industry, through the fastest and easiest acquisition process in the industry.", to: "Deepen our moat as the acquirer of choice, through the fastest and easiest acquisition process in the industry." },
  { code: "GROW", field: "goal", slide: 3, from: "Build the highest skilled, best trained and tech-enabled salesforce and sales management capability.", to: "Build the highest-skilled, best-trained and tech-enabled salesforce and sales management capability in the industry." },
  { code: "RETENTION", field: "goal", slide: 4, from: "Do the basics brilliantly to create the best owner experience, with an upskilled team that focuses on revenue, property care and owner comms every day.", to: "Do the basics brilliantly, with an upskilled team focused on revenue, property care and owner communication every day." },
  { code: "RETENTION", field: "owner", slide: 4, from: "Dan Yankley / Justin Ridgeway / Kyle Sullivan", to: "Dan Yankley / Alex Bevington" },
  { code: "TREVPAR", field: "goal", slide: 5, from: "Beat the market on TRevPAR: deliver 5% YoY growth against a roughly 2.9% market forecast, while scaling revenue-management capacity toward 1,000 units per RM.", to: "Right rates at the right time, in every booking window and stay policy, delivered by best-in-class RMs with enhanced AI tools." },
  { code: "MARGIN", field: "goal", slide: 4, from: "Create a day 1 cost culture with a winning ownership mindset in every part of Awayday, that makes us the most cost competitive business by managing to unit-level profitability.", to: "Create a Day 1 cost culture with a winning ownership mindset everywhere, managing to unit-level profitability." },
  { code: "MARGIN", field: "owner", slide: 4, from: "Dan Yankley / Justin Ridgeway / Kyle Sullivan", to: "Dan Yankley / Alex Bevington" },
];

export const DECK_REVIEW_PILLAR_CORRECTIONS: readonly Correction[] = LINES.map((line) => ({
  kind: "field" as const,
  entity: "StrategicArea" as const,
  key: line.code,
  field: line.field,
  from: line.from,
  to: line.to,
  reason: `${DECK}, slide ${line.slide}: the ${line.field === "goal" ? "objective" : "ELT / leads"} as the deck states it.`,
}));
