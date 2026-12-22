import { defaultFollowUpPreferences, type FollowUpPreferences } from "@openbot/contracts/follow-up-preferences";
import { defaultFollowUpSettings, type FollowUpSettings } from "@openbot/contracts/team-protocol/follow-ups-v1";

export function enabledFollowUpPreferences(timezone: string): FollowUpPreferences {
  return { ...defaultFollowUpPreferences(timezone), enabled: true };
}

export function enabledFollowUpSettings(timezone: string): FollowUpSettings {
  return { ...defaultFollowUpSettings(timezone), enabled: true };
}
