import { prisma } from "@/lib/prisma";
import { aiConfigured } from "@/lib/ai";

// Whether the app's AI features (the Ask panel, the review assistant, charter
// assists and draft from name) are shown and callable. They are off when no
// ANTHROPIC_API_KEY is set, or when an admin turns them off. Each server action
// checks this again, so hiding a button is never the only guard.

export const AI_FEATURES_SETTING_KEY = "ai.features";
export const AI_FEATURES_VALUES = ["on", "off"] as const;
export type AiFeaturesValue = (typeof AI_FEATURES_VALUES)[number];

export const AI_FEATURES_OFF_MESSAGE = "AI features are turned off. An admin can turn them on in Admin › Strategy reference.";
export const AI_NOT_CONFIGURED_MESSAGE = "AI is not set up: no ANTHROPIC_API_KEY is configured, so AI features are hidden.";

/** A missing or unknown value means on: turning AI off is a deliberate admin choice. */
export function parseAiFeaturesValue(value: unknown): AiFeaturesValue {
  return typeof value === "string" && value.replace(/"/g, "").trim() === "off" ? "off" : "on";
}

export type AiFeatures = { available: boolean; configured: boolean; enabled: boolean; reason: string | null };

export function resolveAiFeatures(configured: boolean, setting: AiFeaturesValue): AiFeatures {
  const enabled = setting === "on";
  const reason = !configured ? AI_NOT_CONFIGURED_MESSAGE : !enabled ? AI_FEATURES_OFF_MESSAGE : null;
  return { available: configured && enabled, configured, enabled, reason };
}

export async function getAiFeatures(): Promise<AiFeatures> {
  const row = await prisma.setting.findUnique({ where: { key: AI_FEATURES_SETTING_KEY } });
  return resolveAiFeatures(aiConfigured(), parseAiFeaturesValue(row?.value));
}
