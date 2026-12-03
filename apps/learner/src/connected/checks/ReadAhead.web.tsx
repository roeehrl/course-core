import React, { useId, useRef } from "react";
import { MarkdownContent } from "../../components/MarkdownContent";
import { courseContentAttributes } from "../../domain/contentLanguage";
import { useT } from "../../i18n";

import type { ReadingPreview } from "../../client/apiClient";
import { textDirection } from "../../components/ui";

export function ReadAhead({ preview }: { preview: ReadingPreview }) {
  const t = useT();
  const heading = useId();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  return (
    <details ref={disclosure} className="connected-resources">
      <summary ref={trigger} className="connected-resources-title">{t("readAhead.open", { title: preview.title })}</summary>
      <p>{t("readAhead.pending")}</p>
      <article aria-labelledby={heading}>
        <h3 id={heading} {...courseContentAttributes()}>{preview.title}</h3>
        {preview.blocks.map(block => (
          <div key={block.id} className="connected-prose" dir={textDirection(block.markdown) ?? "auto"}>
            <MarkdownContent markdown={block.markdown} />
          </div>
        ))}
      </article>
      <button type="button" className="cc-ui-text-button" onClick={() => {
        if (disclosure.current) disclosure.current.open = false;
        trigger.current?.focus();
        trigger.current?.scrollIntoView?.({ block: "center" });
      }}>{t("readAhead.back")}</button>
    </details>
  );
}
