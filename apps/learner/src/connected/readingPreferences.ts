/**
 * Reading settings: the text size, line spacing, line width, typeface and colours the learner
 * chose for course text. They are saved to the account (GET/PUT /api/me/reading-preferences) and
 * kept on the device too, so the page is right before the account answers and when it cannot.
 * Applying them sets custom properties and attributes on the document element; the stylesheets
 * (tokens.css, reading-settings.css) do the rest. The standard settings set nothing.
 */
export interface ReadingPreferences {
  textSize: 1 | 2 | 3 | 4 | 5 | 6;
  lineSpacing: "compact" | "normal" | "roomy";
  lineWidth: "narrow" | "normal" | "wide";
  typeface: "sans" | "serif";
  colours: "auto" | "light" | "dark";
}
export const STANDARD_READING: ReadingPreferences = { textSize: 3, lineSpacing: "normal", lineWidth: "normal", typeface: "sans", colours: "auto" };
/** Lesson text in px for each size step; 3 is the standard. */
export const READING_SIZES = [16, 18, 20, 22, 24, 28] as const;
const SPACING = { compact: 1.5, normal: 1.7, roomy: 1.95 } as const;
const WIDTH = { narrow: "54ch", normal: "70ch", wide: "92ch" } as const;
const STORAGE_KEY = "course-core.reading";

const oneOf = <T extends string>(value: unknown, options: readonly T[]): value is T => typeof value === "string" && (options as readonly string[]).includes(value);
/** A stored or received value as preferences, or null when it is not a complete, valid set. */
export function parseReading(value: unknown): ReadingPreferences | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (!Number.isInteger(row.textSize) || (row.textSize as number) < 1 || (row.textSize as number) > 6) return null;
  if (!oneOf(row.lineSpacing, ["compact", "normal", "roomy"]) || !oneOf(row.lineWidth, ["narrow", "normal", "wide"])) return null;
  if (!oneOf(row.typeface, ["sans", "serif"]) || !oneOf(row.colours, ["auto", "light", "dark"])) return null;
  return { textSize: row.textSize as ReadingPreferences["textSize"], lineSpacing: row.lineSpacing, lineWidth: row.lineWidth, typeface: row.typeface, colours: row.colours };
}
export const sameReading = (a: ReadingPreferences, b: ReadingPreferences) =>
  a.textSize === b.textSize && a.lineSpacing === b.lineSpacing && a.lineWidth === b.lineWidth && a.typeface === b.typeface && a.colours === b.colours;

const PROPERTIES = ["--text-reading-size", "--text-reading-line", "--text-reading", "--text-bubble-reading-size", "--text-bubble-reading-line",
  "--text-bubble-reading", "--text-chat-size", "--text-chat-line", "--text-chat", "--reading-measure"];
/** Puts the preferences on the page. Sizes other text is drawn from (the check's prompt, the
 * companion's replies) move in step with the lesson text. */
export function applyReading(preferences: ReadingPreferences, root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement) {
  if (!root) return;
  for (const property of PROPERTIES) root.style.removeProperty(property);
  const size = READING_SIZES[preferences.textSize - 1]!, factor = SPACING[preferences.lineSpacing];
  if (preferences.textSize !== STANDARD_READING.textSize || preferences.lineSpacing !== STANDARD_READING.lineSpacing) {
    const set = (role: string, px: number) => {
      const line = Math.round(px * factor);
      root.style.setProperty(`--text-${role}-size`, `${px}px`);
      root.style.setProperty(`--text-${role}-line`, `${line}px`);
      root.style.setProperty(`--text-${role}`, `${px}px/${line}px`);
    };
    set("reading", size);
    set("bubble-reading", size - 1);
    set("chat", Math.max(14, size - 4));
  }
  if (preferences.lineWidth !== "normal") root.style.setProperty("--reading-measure", WIDTH[preferences.lineWidth]);
  if (preferences.typeface === "serif") root.dataset.readingTypeface = "serif";
  else delete root.dataset.readingTypeface;
  if (preferences.colours === "auto") delete root.dataset.theme;
  else root.dataset.theme = preferences.colours;
}

export function storedReading(): ReadingPreferences | null {
  try {
    return parseReading(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return null;
  }
}
export function storeReading(preferences: ReadingPreferences | null) {
  try {
    if (preferences) localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private windows and blocked storage: the account still keeps them.
  }
}

/** The learner API client's request function (client/apiClient.ts). */
type Request = <T>(url: string, method?: string, payload?: unknown) => Promise<T>;
export const fetchReading = async (request: Request) =>
  parseReading((await request<{ preferences: unknown }>("/api/me/reading-preferences", "GET")).preferences);
export const saveReading = (request: Request, preferences: ReadingPreferences | null) =>
  request<{ preferences: unknown }>("/api/me/reading-preferences", "PUT", { preferences });
