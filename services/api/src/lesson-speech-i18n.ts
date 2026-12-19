import en from "./lesson-speech-messages/en.json" with { type: "json" };
import he from "./lesson-speech-messages/he.json" with { type: "json" };

/** Catalog key used by the copied spoken-math reader (`mathText.say.equals`). */
export type MessageKey = string;
export type Translate = (key: MessageKey, values?: Record<string, string>) => string;

const catalogs = { en, he } as const;
export type SpeechLocale = keyof typeof catalogs;

/** Looks up the same formula phrases the learner screen reader uses. */
export function mathTranslator(locale: SpeechLocale): { t: Translate } {
  const catalog = catalogs[locale] ?? catalogs.en;
  const t: Translate = (key, values) => {
    const local = key.startsWith("mathText.") ? key.slice("mathText.".length) : key;
    const template = (catalog as Record<string, string>)[local];
    if (!template) return local;
    return template.replace(/\{([A-Za-z]+)\}/g, (_, name: string) => values?.[name] ?? "");
  };
  return { t };
}

let english: { t: Translate } | undefined;
export const englishMathTranslator = () => (english ??= mathTranslator("en"));

const announcements = {
  en: { code: "Code example.", table: "Table.", row: (n: number) => `Row ${n}.` },
  he: { code: "דוגמת קוד.", table: "טבלה.", row: (n: number) => `שורה ${n}.` },
} as const;

export function speechAnnouncements(locale: SpeechLocale) {
  return announcements[locale] ?? announcements.en;
}

export function speechLocale(value: unknown): SpeechLocale {
  return value === "he" ? "he" : "en";
}

/** Google Cloud voice language for the course locale of the published lesson. */
export function speechLanguageCode(locale: SpeechLocale) {
  return locale === "he" ? "he-IL" : "en-US";
}
