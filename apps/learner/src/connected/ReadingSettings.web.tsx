import React, { useId, useRef, useState } from "react";
import { Icon } from "../components/icons/Icon.web";
import { useT, type MessageKey } from "../i18n";
import { Popover } from "./ui/Popover.web";
import { STANDARD_READING, sameReading, type ReadingPreferences } from "./readingPreferences";

const SIZE_NAMES: MessageKey[] = [
  "readingSettings.size.smallest", "readingSettings.size.small", "readingSettings.size.standard",
  "readingSettings.size.large", "readingSettings.size.xlarge", "readingSettings.size.largest",
];

/** Every choice's words, spelled out so the catalog check sees each key in use. */
const CHOICE_NAMES = {
  lineSpacing: { legend: "readingSettings.lineSpacing.label", compact: "readingSettings.lineSpacing.compact", normal: "readingSettings.lineSpacing.normal", roomy: "readingSettings.lineSpacing.roomy" },
  lineWidth: { legend: "readingSettings.lineWidth.label", narrow: "readingSettings.lineWidth.narrow", normal: "readingSettings.lineWidth.normal", wide: "readingSettings.lineWidth.wide" },
  typeface: { legend: "readingSettings.typeface.label", sans: "readingSettings.typeface.sans", serif: "readingSettings.typeface.serif" },
  colours: { legend: "readingSettings.colours.label", auto: "readingSettings.colours.auto", light: "readingSettings.colours.light", dark: "readingSettings.colours.dark" },
} as const satisfies Record<string, Record<string, MessageKey>>;

/** One setting with a few named choices: native radios drawn as a row of segments. */
function Choice<K extends "lineSpacing" | "lineWidth" | "typeface" | "colours">({ name, value, options, onChange }: {
  name: K;
  value: ReadingPreferences[K];
  options: readonly ReadingPreferences[K][];
  onChange: (value: ReadingPreferences[K]) => void;
}) {
  const t = useT(), group = useId();
  return (
    <fieldset className={`cc-read-choice is-${name}`}>
      <legend>{t(CHOICE_NAMES[name].legend)}</legend>
      <div>
        {options.map((option) => (
          <label key={option} className={`cc-read-option is-${option}`}>
            <input type="radio" name={group} value={option} checked={value === option} onChange={() => onChange(option)} />
            <span>{t((CHOICE_NAMES[name] as Record<string, MessageKey>)[option]!)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The header's Text button and its panel: text size in six steps, line spacing, line width,
 * typeface and colours, with one reset. Every change shows at once in the lesson behind the panel.
 * A popover under the button; a sheet along the bottom edge of a narrow window.
 */
export function ReadingSettings({ value, onChange }: { value: ReadingPreferences; onChange: (next: ReadingPreferences) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const title = useId(), sizeLabel = useId();
  const set = <K extends keyof ReadingPreferences>(key: K, next: ReadingPreferences[K]) => onChange({ ...value, [key]: next });
  const step = (by: number) => set("textSize", Math.min(6, Math.max(1, value.textSize + by)) as ReadingPreferences["textSize"]);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`cc-read-toggle${open ? " is-open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("readingSettings.title")}
        data-testid="reading-settings"
        onClick={() => setOpen((now) => !now)}
      >
        {/* i18n-ignore: the letter A drawn at two sizes is the control's icon, not a word */}
        <span aria-hidden="true" className="cc-read-glyph" lang="en" dir="ltr"><span>A</span><span>A</span></span>
        <span className="cc-read-toggle-word">{t("readingSettings.toggle")}</span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} labelledBy={title} width={320} className="cc-read-panel">
        <div className="cc-read-head">
          <h2 id={title}>{t("readingSettings.title")}</h2>
          <button type="button" className="cc-read-close" aria-label={t("readingSettings.close")} onClick={() => setOpen(false)}>
            <Icon name="x" size={20} />
          </button>
        </div>
        <div className="cc-read-size">
          <div className="cc-read-size-top">
            <span id={sizeLabel}>{t("readingSettings.size.label")}</span>
            <span aria-hidden="true">{t(SIZE_NAMES[value.textSize - 1]!)}</span>
          </div>
          <div className="cc-read-size-row">
            <button type="button" className="cc-read-step is-smaller" aria-label={t("readingSettings.size.smaller")} disabled={value.textSize <= 1} onClick={() => step(-1)}>
              {/* i18n-ignore: the letter A as the control's icon */}
              <span aria-hidden="true" lang="en" dir="ltr">A</span>
            </button>
            <input
              type="range"
              min={1}
              max={6}
              step={1}
              value={value.textSize}
              aria-labelledby={sizeLabel}
              aria-valuetext={t(SIZE_NAMES[value.textSize - 1]!)}
              onChange={(event) => set("textSize", Number(event.target.value) as ReadingPreferences["textSize"])}
            />
            <button type="button" className="cc-read-step is-larger" aria-label={t("readingSettings.size.larger")} disabled={value.textSize >= 6} onClick={() => step(1)}>
              {/* i18n-ignore: the letter A as the control's icon */}
              <span aria-hidden="true" lang="en" dir="ltr">A</span>
            </button>
          </div>
        </div>
        <Choice name="lineSpacing" value={value.lineSpacing} options={["compact", "normal", "roomy"]} onChange={(next) => set("lineSpacing", next)} />
        <Choice name="lineWidth" value={value.lineWidth} options={["narrow", "normal", "wide"]} onChange={(next) => set("lineWidth", next)} />
        <Choice name="typeface" value={value.typeface} options={["sans", "serif"]} onChange={(next) => set("typeface", next)} />
        <Choice name="colours" value={value.colours} options={["auto", "light", "dark"]} onChange={(next) => set("colours", next)} />
        <div className="cc-read-foot">
          <p>{t("readingSettings.scope")}</p>
          <button type="button" className="cc-read-reset" disabled={sameReading(value, STANDARD_READING)} onClick={() => onChange(STANDARD_READING)}>
            {t("readingSettings.reset")}
          </button>
        </div>
      </Popover>
    </>
  );
}
