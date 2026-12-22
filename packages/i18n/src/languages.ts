import { APP_LANGUAGES, type AppLanguage } from "@openbot/contracts/app-language";

export interface AppLanguageOption {
  readonly id: AppLanguage;
  readonly label: string;
  readonly lang?: string;
}

const labels: Record<AppLanguage, string> = {
  system: "System default",
  ar: "العربية",
  de: "Deutsch",
  es: "Español",
  en: "English",
  fr: "Français",
  he: "עברית",
  it: "Italiano",
  ja: "日本語",
  ko: "한국어",
  nl: "Nederlands",
  pl: "Polski",
  pt: "Português (Brasil)",
  ru: "Русский",
  tr: "Türkçe",
  zh: "简体中文",
};

const languageTags: Partial<Record<AppLanguage, string>> = { pt: "pt-BR", zh: "zh-CN" };

const OFFERED_LANGUAGES: readonly AppLanguage[] = APP_LANGUAGES;

export const APP_LANGUAGE_OPTIONS: readonly AppLanguageOption[] = APP_LANGUAGES.filter((id) =>
  OFFERED_LANGUAGES.includes(id),
).map((id) => (id === "system" ? { id, label: labels[id] } : { id, label: labels[id], lang: languageTags[id] ?? id }));

export function appLanguageOption(id: AppLanguage): AppLanguageOption {
  if (!OFFERED_LANGUAGES.includes(id)) return { id: "en", label: labels.en, lang: "en" };
  return APP_LANGUAGE_OPTIONS.find((option) => option.id === id) ?? { id: "system", label: labels.system };
}

export type { AppLanguage };
