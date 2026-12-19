import { hasRightToLeft, parseMarkdown, plainText, type Block, type Inline } from "./lesson-markdown.js";
import { mathSpoken, parseTex } from "./lesson-math-text.js";
import { mathTranslator, speechAnnouncements, speechLocale, type SpeechLocale } from "./lesson-speech-i18n.js";

export type DisplayKind = "word" | "formula" | "code";
export interface DisplayToken {
  kind: DisplayKind;
  text: string;
}
export interface SpokenWord {
  text: string;
  displayIndex: number;
}
export interface LessonSpeechScript {
  locale: SpeechLocale;
  display: DisplayToken[];
  spoken: SpokenWord[];
  script: string;
}

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);
const FORMULA_TRAIL = /^[.,;:!?)\]]+/;

/** Same rule as the lesson renderer: in left-to-right text, punctuation after an inline formula stays with the formula. */
function visibleInlineText(nodes: readonly Inline[], index: number, isolate: boolean) {
  const node = nodes[index];
  if (!node || node.kind !== "text") return "";
  const previous = nodes[index - 1];
  if (previous?.kind === "math" && !previous.display && !isolate) {
    return node.text.slice(FORMULA_TRAIL.exec(node.text)?.[0]?.length ?? 0);
  }
  return node.text;
}

function speakFormula(tex: string, locale: SpeechLocale) {
  return mathSpoken(parseTex(tex), mathTranslator(locale).t);
}

/** Display tokens in reading order: prose words, each formula as one unit, each code span or block as one unit. */
export function displayTokens(markdown: string): DisplayToken[] {
  const tokens: DisplayToken[] = [];
  const walkInline = (nodes: readonly Inline[], isolate: boolean) => {
    nodes.forEach((node, index) => {
      if (node.kind === "text") for (const word of wordsOf(visibleInlineText(nodes, index, isolate))) tokens.push({ kind: "word", text: word });
      else if (node.kind === "code") tokens.push({ kind: "code", text: node.text });
      else if (node.kind === "math") tokens.push({ kind: "formula", text: node.tex });
      else if (node.kind === "strong" || node.kind === "em" || node.kind === "del") walkInline(node.children, isolate);
      else if (node.kind === "link") for (const word of wordsOf(node.label)) tokens.push({ kind: "word", text: word });
    });
  };
  const walk = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      if (block.kind === "paragraph" || block.kind === "heading") walkInline(block.inline, hasRightToLeft(plainText(block.inline)));
      else if (block.kind === "code") tokens.push({ kind: "code", text: block.code });
      else if (block.kind === "math") tokens.push({ kind: "formula", text: block.tex });
      else if (block.kind === "list") for (const item of block.items) walk(item);
      else if (block.kind === "quote") walk(block.blocks);
      else if (block.kind === "table") {
        for (const cell of block.header) walkInline(cell, hasRightToLeft(plainText(cell)));
        for (const row of block.rows) for (const cell of row) walkInline(cell, hasRightToLeft(plainText(cell)));
      }
    }
  };
  walk(parseMarkdown(markdown));
  return tokens;
}

function pushSpoken(spoken: SpokenWord[], text: string, displayIndex: number) {
  for (const word of wordsOf(text)) spoken.push({ text: word, displayIndex });
}

/**
 * Spoken script from the learner lesson Markdown. Prose is read as prose. A formula uses the
 * same spoken form as the screen reader. Code is announced and not spelled out. Tables are
 * read row by row.
 */
export function lessonSpeechScript(markdown: string, localeValue: unknown): LessonSpeechScript {
  const locale = speechLocale(localeValue);
  const say = speechAnnouncements(locale);
  const display: DisplayToken[] = [];
  const spoken: SpokenWord[] = [];
  let tableOpen = false;
  let row = 0;

  const addDisplay = (token: DisplayToken) => {
    display.push(token);
    return display.length - 1;
  };
  const walkInline = (nodes: readonly Inline[], isolate: boolean) => {
    nodes.forEach((node, nodeIndex) => {
      if (node.kind === "text") {
        for (const word of wordsOf(visibleInlineText(nodes, nodeIndex, isolate))) {
          const index = addDisplay({ kind: "word", text: word });
          spoken.push({ text: word, displayIndex: index });
        }
      } else if (node.kind === "code") {
        const index = addDisplay({ kind: "code", text: node.text });
        pushSpoken(spoken, say.code, index);
      } else if (node.kind === "math") {
        const index = addDisplay({ kind: "formula", text: node.tex });
        pushSpoken(spoken, speakFormula(node.tex, locale), index);
      } else if (node.kind === "strong" || node.kind === "em" || node.kind === "del") walkInline(node.children, isolate);
      else if (node.kind === "link") {
        for (const word of wordsOf(node.label)) {
          const index = addDisplay({ kind: "word", text: word });
          spoken.push({ text: word, displayIndex: index });
        }
      }
    });
  };
  const walk = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      if (block.kind === "paragraph" || block.kind === "heading") walkInline(block.inline, hasRightToLeft(plainText(block.inline)));
      else if (block.kind === "code") {
        const index = addDisplay({ kind: "code", text: block.code });
        pushSpoken(spoken, say.code, index);
      } else if (block.kind === "math") {
        const index = addDisplay({ kind: "formula", text: block.tex });
        pushSpoken(spoken, speakFormula(block.tex, locale), index);
      } else if (block.kind === "list") for (const item of block.items) walk(item);
      else if (block.kind === "quote") walk(block.blocks);
      else if (block.kind === "table") {
        tableOpen = true;
        row = 0;
        const speakRow = (cells: Inline[][], number: number) => {
          const start = display.length;
          const index = start;
          if (number === 1 && tableOpen) pushSpoken(spoken, say.table, index);
          pushSpoken(spoken, say.row(number), index);
          for (const cell of cells) walkInline(cell, hasRightToLeft(plainText(cell)));
        };
        speakRow(block.header, ++row);
        for (const cells of block.rows) speakRow(cells, ++row);
        tableOpen = false;
      }
    }
  };
  walk(parseMarkdown(markdown));
  return { locale, display, spoken, script: spoken.map((word) => word.text).join(" ") };
}

/** Times for each spoken word from SSML marks. Missing marks are spaced across the recording. */
export function timeSpokenWords(spoken: readonly SpokenWord[], marks: readonly { name: string; timeMs: number }[], durationMs: number) {
  const byName = new Map(marks.map((mark) => [mark.name, mark.timeMs]));
  return spoken.map((word, index) => {
    const start = byName.get(`w${index}`) ?? Math.round((index / Math.max(1, spoken.length)) * durationMs);
    const next = byName.get(`w${index + 1}`) ?? durationMs;
    return { ...word, startMs: start, endMs: Math.max(start + 1, next) };
  });
}

export function displayTimings(
  display: readonly DisplayToken[],
  words: readonly { displayIndex: number; startMs: number; endMs: number }[],
) {
  return display.map((token, index) => {
    const owned = words.filter((word) => word.displayIndex === index);
    return {
      ...token,
      startMs: owned[0]?.startMs ?? 0,
      endMs: owned.at(-1)?.endMs ?? owned[0]?.endMs ?? 0,
    };
  });
}
