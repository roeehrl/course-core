import React, { createContext, useContext, useMemo, useRef } from "react";
import { Platform, Text, View, type TextStyle } from "react-native";
import { styles } from "./ui";
import { colors } from "../theme/colors";
import { InlineReference } from "./InlineReference";
import { MathFormula } from "./MathFormula";
import { MarkdownTable } from "./MarkdownTable";
import { CodeBlock } from "./CodeBlock";
import { hasRightToLeft, latinRuns, parseMarkdown, plainText, splitClosingQuestion, textDirection, type Block, type Inline } from "./markdown";

export interface MarkdownOptions {
  /** A reply still arriving: unfinished constructs are closed or held back, never shown raw. */
  streaming?: boolean;
  /** `reply`: a companion reply in the chat type (16/26, 18/30 in the focus view; headings 16/26
   * 600; paragraphs 8 apart). `lesson` (default): course text. */
  variant?: "lesson" | "reply";
  /**
   * The reply ends by asking the learner something (final design §3.3, G2): its closing question
   * is set at weight 600, followed inline by `tag` ("Your turn") when it is the learner's turn.
   */
  closingQuestion?: { tag?: React.ReactNode };
  /** The streaming caret after the last character (M6): `live` pulses while frames arrive,
   * `still` once they stop. */
  caret?: "live" | "still";
  /** Lesson listen mode: tap a word to seek only while this is active. */
  listen?: LessonListenMarks;
}

/** Word highlight and tap-to-seek while a reading part is being listened to. */
export interface LessonListenMarks {
  active: boolean;
  current: number;
  onTap: (index: number) => void;
}

/** Non-executable prose renderer for course text and companion replies: Markdown blocks and
 * emphasis, tables, code blocks (with their language and Copy on the web) and TeX math
 * (markdown.ts, mathText.ts). HTML and remote embeds always show as the text they are. With
 * `streaming`, a reply still arriving is drawn the same way, with unfinished constructs closed or
 * held back instead of shown raw. */
const ListenContext = createContext<{ marks: LessonListenMarks; cursor: { index: number } } | null>(null);

export function MarkdownContent({ markdown, streaming = false, variant = "lesson", closingQuestion, caret, listen }: { markdown: string } & MarkdownOptions) {
  const blocks = useMemo(() => parseMarkdown(markdown, { streaming }), [markdown, streaming]);
  const last = blocks.length - 1;
  const ending = blocks[last];
  // The caret and the question's emphasis go into the last paragraph or heading; after any other
  // block the caret is a line of its own.
  const inlineEnd = ending?.kind === "paragraph" || ending?.kind === "heading";
  const cursor = useRef({ index: 0 });
  cursor.current.index = 0;
  const listenValue = listen?.active ? { marks: listen, cursor: cursor.current } : null;
  return (
    <RenderContext.Provider value={variant}>
    <ListenContext.Provider value={listenValue}>
      <View style={{ gap: variant === "reply" ? 8 : 14 }}>
        {blocks.map((block, index) => (
          <BlockView
            key={index}
            block={block}
            depth={0}
            {...(index === last && inlineEnd ? { end: { question: closingQuestion, caret } } : {})}
          />
        ))}
        {caret && !inlineEnd && (
          <Text>
            <Caret state={caret} />
          </Text>
        )}
      </View>
    </ListenContext.Provider>
    </RenderContext.Provider>
  );
}

function useListenToken() {
  const listen = useContext(ListenContext);
  if (!listen) return null;
  const index = listen.cursor.index++;
  return { index, current: listen.marks.current === index, onTap: listen.marks.onTap };
}

function ListenUnit({ children, unit, block = false }: { children: React.ReactNode; unit: "word" | "formula" | "code"; block?: boolean }) {
  const token = useListenToken();
  if (!token) return <>{children}</>;
  const mark = dataProp({ listenWord: String(token.index), listenUnit: unit, listenCurrent: token.current ? "true" : "false" });
  const current = token.current ? { textDecorationLine: "underline" as const, backgroundColor: colors.surface2, fontWeight: "700" as const } : undefined;
  if (block) {
    return (
      <View
        {...mark}
        {...({
          onClick: (event: { target?: { closest?: (selector: string) => unknown } }) => {
            if (event.target?.closest?.("button,a")) return;
            token.onTap(token.index);
          },
        } as object)}
        style={current}
      >
        {children}
      </View>
    );
  }
  return (
    <Text
      onPress={() => token.onTap(token.index)}
      accessibilityRole="button"
      {...mark}
      style={current}
    >
      {children}
    </Text>
  );
}

const RenderContext = createContext<"lesson" | "reply">("lesson");
/** Web: a size the stylesheet can change (the focus view sets reading type, §2.2). */
const cssSize = (property: string, fallback: number) =>
  (Platform.OS === "web" ? `var(${property}, ${fallback}px)` : fallback) as unknown as number;
/** Lesson text: the reading size the learner chose (readingPreferences.ts sets the properties on the
 * page; .connected-prose passes them on). Outside a lesson's prose it stays 16/25. */
const lessonText = (): TextStyle => ({ color: colors.ink, fontSize: cssSize("--cc-lesson-size", 16), lineHeight: cssSize("--cc-lesson-line", 25) });
const scaled = (property: string, fallback: number, factor: number, native: number) =>
  (Platform.OS === "web" ? `calc(var(${property}, ${fallback}px) * ${factor})` : native) as unknown as number;
const replyText = (): TextStyle => ({ color: colors.ink, fontSize: cssSize("--cc-prose-size", 16), lineHeight: cssSize("--cc-prose-line", 26) });
const headingStyle = (level: number, variant: "lesson" | "reply"): TextStyle =>
  variant === "reply"
    ? { color: colors.ink, fontSize: cssSize("--cc-prose-size", 16), lineHeight: cssSize("--cc-prose-line", 26), fontWeight: "600" }
    : level <= 2
      ? { color: colors.ink, fontSize: scaled("--cc-lesson-size", 16, 1.25, 20), lineHeight: scaled("--cc-lesson-size", 16, 1.75, 28), fontWeight: "700" }
      : level === 3
        ? { color: colors.ink, fontSize: scaled("--cc-lesson-size", 16, 1.125, 18), lineHeight: scaled("--cc-lesson-size", 16, 1.625, 26), fontWeight: "600" }
        : { color: colors.ink, fontSize: cssSize("--cc-lesson-size", 16), lineHeight: scaled("--cc-lesson-size", 16, 1.5, 24), fontWeight: "700" };
const BULLETS = ["•", "◦", "▪"];
/** `dir` on a react-native-web element (an HTML attribute; native ignores it). */
const dirProp = (dir: "rtl" | "ltr" | undefined) => (dir ? ({ dir } as object) : {});
/** `data-*` attributes on a react-native-web element. */
const dataProp = (data: Record<string, string>) => ({ dataSet: data } as object);
const blockText = (blocks: readonly Block[]): string =>
  blocks
    .map((block) =>
      block.kind === "paragraph" || block.kind === "heading" ? plainText(block.inline)
      : block.kind === "list" ? block.items.map(blockText).join(" ")
      : block.kind === "quote" ? blockText(block.blocks)
      : "",
    )
    .join(" ");

/** The streaming caret (M6): 2 × 18 px, drawn by the stylesheet (markdown.css). */
function Caret({ state }: { state: "live" | "still" }) {
  return <Text aria-hidden {...dataProp({ ccCaret: state })} />;
}

type BlockEnd = { question?: { tag?: React.ReactNode }; caret?: "live" | "still" };

function BlockView({ block, depth, end }: { block: Block; depth: number; end?: BlockEnd }) {
  const variant = useContext(RenderContext);
  const listening = Boolean(useContext(ListenContext));
  switch (block.kind) {
    case "paragraph": {
      const rtl = hasRightToLeft(plainText(block.inline));
      // Each block takes its direction from its first strong letter (RTL-2), in a reply.
      const dir = variant === "reply" ? dirProp(textDirection(plainText(block.inline))) : {};
      const split = end?.question ? splitClosingQuestion(block.inline) : undefined;
      return (
        <Text selectable {...dir} style={variant === "reply" ? [styles.body, replyText()] : [styles.body, lessonText()]}>
          {split && split.question.length ? (
            <>
              {renderInline(split.lead, "p", rtl, listening)}
              <Text {...dataProp({ ccQuestion: "" })} style={{ fontWeight: "600", color: colors.ink }}>{renderInline(split.question, "q", rtl, listening)}</Text>
            </>
          ) : (
            renderInline(block.inline, "p", rtl, listening)
          )}
          {end?.caret && <Caret state={end.caret} />}
          {end?.question?.tag}
        </Text>
      );
    }
    case "heading":
      return (
        <Text
          accessibilityRole="header"
          {...({ "aria-level": Math.min(block.level + 2, 6) } as object)}
          {...(variant === "reply" ? dirProp(textDirection(plainText(block.inline))) : {})}
          selectable
          style={headingStyle(block.level, variant)}
        >
          {renderInline(block.inline, "h", hasRightToLeft(plainText(block.inline)), listening)}
          {end?.caret && <Caret state={end.caret} />}
        </Text>
      );
    case "code":
      return (
        <ListenUnit unit="code" block>
          <CodeBlock language={block.language} code={block.code} />
        </ListenUnit>
      );
    case "list":
      return (
        <View role="list" {...dirProp(textDirection(blockText([block])))} style={{ gap: 8 }}>
          {block.items.map((item, index) => (
            <View key={index} role="listitem" style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
              <Text
                aria-hidden
                style={[
                  styles.body,
                  variant === "reply" ? replyText() : lessonText(),
                  block.ordered
                    ? { minWidth: 22, color: colors.ink, fontWeight: "600", fontVariant: ["tabular-nums"] }
                    : { width: 14, color: colors.accent, fontWeight: "700", textAlign: "center" },
                ]}
              >
                {block.ordered ? `${block.start + index}.` : BULLETS[Math.min(depth, BULLETS.length - 1)]}
              </Text>
              <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
                {item.map((child, childIndex) => (
                  <BlockView key={childIndex} block={child} depth={child.kind === "list" ? depth + 1 : depth} />
                ))}
              </View>
            </View>
          ))}
        </View>
      );
    case "quote":
      return (
        <View
          {...({ role: "blockquote" } as object)}
          {...dirProp(textDirection(blockText(block.blocks)))}
          // A 2 px rule at the start marks a quotation (the only rule allowed, §3.3).
          style={{ borderStartWidth: 2, borderColor: colors.line, paddingStart: 14, gap: variant === "reply" ? 8 : 10 }}
        >
          {block.blocks.map((child, index) => (
            <BlockView key={index} block={child} depth={depth} />
          ))}
        </View>
      );
    case "table":
      return <MarkdownTable align={block.align} header={block.header} rows={block.rows} renderInline={(nodes, key) => renderInline(nodes, key, hasRightToLeft(plainText(nodes)), listening)} />;
    case "math":
      return (
        <ListenUnit unit="formula">
          <MathFormula tex={block.tex} display />
        </ListenUnit>
      );
    case "rule":
      return <View role="separator" style={{ height: 1, backgroundColor: colors.line, marginVertical: 4 }} />;
    case "pending":
      return <Pending />;
  }
}

/** Something still being written (a formula or table row): a quiet mark until it completes. */
function Pending() {
  return (
    <Text aria-hidden style={{ color: colors.inkMuted, letterSpacing: 2 }}>
      {"…"}
    </Text>
  );
}

/** Inline nodes as nested text. In text that mixes right-to-left letters, each Latin run (and
 * every code span and formula) is isolated left to right, so mixed Hebrew and English keeps its
 * word order and punctuation. */
function renderInline(nodes: readonly Inline[], key: string, isolate: boolean, listening = false): React.ReactNode[] {
  // Punctuation right after an inline formula is drawn with it, so it never wraps onto a line of
  // its own. In right-to-left text it stays outside, where the sentence direction places it.
  const trailing = nodes.map((node, index) => {
    const next = nodes[index + 1];
    return node.kind === "math" && !node.display && !isolate && next?.kind === "text" ? (/^[.,;:!?)\]]+/.exec(next.text)?.[0] ?? "") : "";
  });
  return nodes.map((node, index) => {
    const id = `${key}.${index}`;
    switch (node.kind) {
      case "text": {
        const text = node.text.slice(trailing[index - 1]?.length ?? 0);
        if (listening) {
          const pieces = text.split(/(\s+)/);
          return (
            <React.Fragment key={id}>
              {pieces.map((piece, part) =>
                piece.trim() ? (
                  <ListenUnit key={part} unit="word">{piece}</ListenUnit>
                ) : (
                  piece
                ),
              )}
            </React.Fragment>
          );
        }
        const runs = latinRuns(text);
        const single = (run: { text: string; latin: boolean } | undefined) => Boolean(run?.latin && !/\s/.test(run.text) && run.text.length <= 30);
        return isolate ? (
          <React.Fragment key={id}>
            {runs.map((run, part) => {
              if (!run.latin) {
                // A Hebrew prefix and its maqaf ("ב-", "כש-") stay on the line of the single term
                // they attach to: the line broke after the hyphen ("ב-" | "forward").
                const prefix = single(runs[part + 1]) ? /[\u05D0-\u05EA]+[-\u05BE]$/.exec(run.text)?.[0] : undefined;
                return prefix ? run.text.slice(0, -prefix.length) : run.text;
              }
              const before = single(run) ? /[\u05D0-\u05EA]+[-\u05BE]$/.exec(runs[part - 1]?.text ?? "")?.[0] : undefined;
              // A single term ("fine-tuning") never breaks at its hyphen inside right-to-left text;
              // a long one may, rather than run out of its box.
              const term = (
                <Text key={part} {...dirProp("ltr")} style={single(run) ? ({ whiteSpace: "nowrap" } as object) : undefined}>
                  {run.text}
                </Text>
              );
              return before ? (
                <Text key={part} style={{ whiteSpace: "nowrap" } as object}>
                  {before}
                  {term}
                </Text>
              ) : (
                term
              );
            })}
          </React.Fragment>
        ) : (
          text
        );
      }
      case "code":
        return (
          <ListenUnit key={id} unit="code">
            <Text
              {...dirProp("ltr")}
              style={{ fontFamily: "monospace", fontSize: (Platform.OS === "web" ? "0.875em" : 14) as unknown as number, writingDirection: "ltr", color: colors.ink, backgroundColor: colors.surface2, borderRadius: 4, paddingHorizontal: 3 }}
            >
              {node.text}
            </Text>
          </ListenUnit>
        );
      case "strong":
        return (
          <Text key={id} style={{ fontWeight: "700", color: colors.ink }}>
            {renderInline(node.children, id, isolate, listening)}
          </Text>
        );
      case "em":
        return (
          <Text key={id} style={{ fontStyle: "italic" }}>
            {renderInline(node.children, id, isolate, listening)}
          </Text>
        );
      case "del":
        return (
          <Text key={id} style={{ textDecorationLine: "line-through" }}>
            {renderInline(node.children, id, isolate, listening)}
          </Text>
        );
      case "link": {
        if (!listening) return <InlineReference key={id} label={node.label} href={node.href} />;
        const pieces = node.label.split(/(\s+)/);
        return (
          <React.Fragment key={id}>
            {pieces.map((piece, part) =>
              piece.trim() ? <ListenUnit key={part} unit="word">{piece}</ListenUnit> : piece,
            )}
          </React.Fragment>
        );
      }
      case "math":
        return (
          <ListenUnit key={id} unit="formula">
            <MathFormula tex={node.tex} display={node.display} rtl={isolate} {...(trailing[index] ? { trailing: trailing[index] } : {})} />
          </ListenUnit>
        );
      case "break":
        return "\n";
      case "pending":
        return <Pending key={id} />;
    }
  });
}
