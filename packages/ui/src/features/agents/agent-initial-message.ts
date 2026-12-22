import { agentWelcomeMessage } from "@openbot/contracts/agent-welcome";
import { appLanguageOption } from "@openbot/i18n/languages";
import { currentText } from "../../text";

export function createAgentInitialMessage(welcomeSupported: boolean): string {
  const text = currentText();
  if (welcomeSupported) return agentWelcomeMessage({ language: appLanguageOption(text.locale()).label });
  return text.t("agent.setup.firstGreeting");
}
