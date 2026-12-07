import { describe, expect, it } from "vitest";
import { joinLeads, normalizeLeads, renameInLeads, splitLeads } from "@/lib/lead-names";
import { initiativeOwnerMatches } from "@/lib/review-model";

const FOUR = "David Galford / Adam Hamdan / Alastair Butler / Hunter Ferguson";

describe("SI leads", () => {
  it("stores several leads as one value, each name once and cleaned", () => {
    expect(joinLeads(["David Galford", "Adam Hamdan", "Alastair Butler", "Hunter Ferguson"])).toBe(FOUR);
    expect(normalizeLeads("  Hunter Ferguson. ")).toBe("Hunter Ferguson");
    expect(normalizeLeads("Dave Galford/Adam Hamdan, adam hamdan")).toBe("Dave Galford / Adam Hamdan");
    expect(normalizeLeads("")).toBeNull();
    expect(joinLeads([])).toBeNull();
  });

  it("splits a stored value back into people", () => {
    expect(splitLeads(FOUR)).toEqual(["David Galford", "Adam Hamdan", "Alastair Butler", "Hunter Ferguson"]);
    expect(splitLeads(null)).toEqual([]);
  });

  it("puts the SI in each lead's inbox", () => {
    for (const name of splitLeads(FOUR)) {
      expect(initiativeOwnerMatches({ ownerUserId: null, teamLead: FOUR }, { id: "u", name }), name).toBe(true);
    }
    expect(initiativeOwnerMatches({ ownerUserId: null, teamLead: FOUR }, { id: "u", name: "Dave Galford" })).toBe(false);
  });

  it("renames one person in a list of leads and leaves the others", () => {
    expect(renameInLeads(FOUR, "Adam Hamdan", "Adam H. Hamdan")).toBe("David Galford / Adam H. Hamdan / Alastair Butler / Hunter Ferguson");
    expect(renameInLeads("Curt Stark", "Curt Stark", "Curtis Stark")).toBe("Curtis Stark");
    expect(renameInLeads(FOUR, "Adam", "Someone")).toBeNull();
  });
});
