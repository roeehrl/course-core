import React, { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReadingSettings } from "../src/connected/ReadingSettings.web";
import { STANDARD_READING, applyReading, parseReading, storeReading, storedReading, type ReadingPreferences } from "../src/connected/readingPreferences";

const root = document.documentElement;
afterEach(() => {
  applyReading(STANDARD_READING);
  storeReading(null);
});

describe("reading preferences", () => {
  it("accepts only a complete, valid set", () => {
    expect(parseReading(STANDARD_READING)).toEqual(STANDARD_READING);
    for (const bad of [null, "x", {}, { ...STANDARD_READING, textSize: 7 }, { ...STANDARD_READING, textSize: 2.5 }, { ...STANDARD_READING, typeface: "comic" }, { ...STANDARD_READING, colours: undefined }])
      expect(parseReading(bad)).toBeNull();
  });

  it("the standard settings set nothing on the page", () => {
    applyReading({ textSize: 5, lineSpacing: "roomy", lineWidth: "wide", typeface: "serif", colours: "dark" });
    applyReading(STANDARD_READING);
    expect(root.getAttribute("style") ?? "").toBe("");
    expect(root.dataset.theme).toBeUndefined();
    expect(root.dataset.readingTypeface).toBeUndefined();
  });

  it("sets the reading, companion and chat sizes together, the width, the typeface and the colours", () => {
    applyReading({ textSize: 5, lineSpacing: "roomy", lineWidth: "narrow", typeface: "serif", colours: "light" });
    expect(root.style.getPropertyValue("--text-reading")).toBe("24px/47px");
    expect(root.style.getPropertyValue("--text-bubble-reading-size")).toBe("23px");
    expect(root.style.getPropertyValue("--text-chat-size")).toBe("20px");
    expect(root.style.getPropertyValue("--reading-measure")).toBe("54ch");
    expect(root.dataset.readingTypeface).toBe("serif");
    expect(root.dataset.theme).toBe("light");
  });

  it("keeps a choice on the device and ignores a damaged one", () => {
    const chosen: ReadingPreferences = { ...STANDARD_READING, textSize: 4 };
    storeReading(chosen);
    expect(storedReading()).toEqual(chosen);
    localStorage.setItem("course-core.reading", "{not json");
    expect(storedReading()).toBeNull();
  });
});

function Harness() {
  const [value, setValue] = useState(STANDARD_READING);
  return (
    <>
      <ReadingSettings value={value} onChange={setValue} />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  );
}
const value = () => JSON.parse(screen.getByTestId("value").textContent!) as ReadingPreferences;

describe("the reading settings panel", () => {
  it("opens from the Text button as a named dialog and closes on Escape, back on the button", () => {
    render(<Harness />);
    const toggle = screen.getByRole("button", { name: "Reading settings" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const panel = screen.getByRole("dialog", { name: "Reading settings" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it("changes the size by button and slider within six steps, names it, and resets", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Reading settings" }));
    const panel = within(screen.getByRole("dialog"));
    const slider = panel.getByRole("slider", { name: "Text size" });
    expect(slider).toHaveAttribute("aria-valuetext", "Standard");
    expect(panel.getByRole("button", { name: "Reset" })).toBeDisabled();
    fireEvent.click(panel.getByRole("button", { name: "Larger text" }));
    expect(value().textSize).toBe(4);
    expect(slider).toHaveAttribute("aria-valuetext", "Large");
    fireEvent.change(slider, { target: { value: "6" } });
    expect(panel.getByRole("button", { name: "Larger text" })).toBeDisabled();
    fireEvent.change(slider, { target: { value: "1" } });
    expect(panel.getByRole("button", { name: "Smaller text" })).toBeDisabled();
    fireEvent.click(panel.getByRole("button", { name: "Reset" }));
    expect(value()).toEqual(STANDARD_READING);
  });

  it("offers each other setting as a labelled group of radios", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Reading settings" }));
    const panel = within(screen.getByRole("dialog"));
    for (const [group, option, key, expected] of [
      ["Line spacing", "Roomy", "lineSpacing", "roomy"], ["Line width", "Narrow", "lineWidth", "narrow"],
      ["Typeface", "Serif", "typeface", "serif"], ["Colours", "Dark", "colours", "dark"],
    ] as const) {
      fireEvent.click(within(panel.getByRole("group", { name: group })).getByRole("radio", { name: option }));
      expect(value()[key]).toBe(expected);
    }
  });
});
