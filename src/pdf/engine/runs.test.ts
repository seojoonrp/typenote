import { describe, expect, it } from "vitest";
import { lineAt, wordAt } from "./layout";
import { allBold, boldRanges, boldRuns, normalizeBold, setBold, spliceBold, textChange, tidyRanges } from "./runs";

describe("bold ranges", () => {
  it("tidies: sorted, merged, clipped", () => {
    expect(tidyRanges([[5, 9], [0, 2], [2, 3], [8, 30], [4, 4]], 12)).toEqual([[0, 3], [5, 12]]);
  });

  it("reads a box's bold parts from its ranges or its weight", () => {
    expect(boldRanges({ text: "abc", weight: "semibold" })).toEqual([[0, 3]]);
    expect(boldRanges({ text: "abc", weight: "regular" })).toEqual([]);
    expect(boldRanges({ text: "abc", weight: "regular", bold: [[1, 2]] })).toEqual([[1, 2]]);
  });

  it("all bold ignores line breaks and needs at least one character", () => {
    const r = tidyRanges([[0, 2], [3, 5]], 5);
    expect(allBold("ab\ncd", r, 0, 5)).toBe(true);
    expect(allBold("ab\ncd", r, 2, 3)).toBe(false);
    expect(allBold("ab\ncd", [[0, 2]], 0, 5)).toBe(false);
    expect(allBold("ab\ncd", [[0, 2]], 1, 2)).toBe(true);
  });

  it("turns a stretch on and off", () => {
    expect(setBold([[0, 2]], 1, 5, true)).toEqual([[0, 5]]);
    expect(setBold([[0, 6]], 2, 4, false)).toEqual([[0, 2], [4, 6]]);
    expect(setBold([[0, 2], [4, 6]], 0, 6, false)).toEqual([]);
  });

  it("follows typed changes", () => {
    // typing bold inside plain text, plain inside bold
    expect(spliceBold([], 2, 0, 3, true)).toEqual([[2, 5]]);
    expect(spliceBold([[0, 6]], 2, 0, 2, false)).toEqual([[0, 2], [4, 8]]);
    // typing at the end of a bold stretch extends it
    expect(spliceBold([[0, 3]], 3, 0, 1, true)).toEqual([[0, 4]]);
    // deleting across a boundary
    expect(spliceBold([[2, 6]], 1, 3, 0, false)).toEqual([[1, 3]]);
    // replacing a selection
    expect(spliceBold([[0, 2], [5, 8]], 1, 5, 2, false)).toEqual([[0, 1], [3, 5]]);
  });

  it("stores one weight when the text is all one weight", () => {
    expect(normalizeBold("ab\ncd", [[0, 2], [3, 5]], "regular")).toEqual({ weight: "semibold" });
    expect(normalizeBold("ab\ncd", [[2, 3]], "semibold")).toEqual({ weight: "regular" });
    expect(normalizeBold("ab\ncd", [[0, 2]], "regular")).toEqual({ weight: "regular", bold: [[0, 2]] });
    expect(normalizeBold("", [], "semibold")).toEqual({ weight: "semibold" });
  });

  it("finds what a typed change replaced, using the caret for repeated characters", () => {
    expect(textChange("abc", "abXc", 3)).toEqual({ start: 2, removed: 0, inserted: 1 });
    expect(textChange("aaa", "aaaa", 2)).toEqual({ start: 1, removed: 0, inserted: 1 });
    expect(textChange("aaa", "aaaa", 4)).toEqual({ start: 3, removed: 0, inserted: 1 });
    expect(textChange("ab가", "ab각", 3)).toEqual({ start: 2, removed: 1, inserted: 1 }); // IME composition
    expect(textChange("abcd", "ad", 1)).toEqual({ start: 1, removed: 2, inserted: 0 });
    expect(textChange("hello", "hello", 2)).toEqual({ start: 2, removed: 0, inserted: 0 });
  });

  it("splits text into runs of one weight", () => {
    expect(boldRuns("ab\ncd", [[1, 4]])).toEqual([
      { text: "a", start: 0, bold: false },
      { text: "b\nc", start: 1, bold: true },
      { text: "d", start: 4, bold: false },
    ]);
    expect(boldRuns("ab", [])).toEqual([{ text: "ab", start: 0, bold: false }]);
  });
});

describe("word and line under a text offset", () => {
  it("selects words, runs of spaces and runs of symbols", () => {
    const t = "한글 word, 12\n둘째";
    expect(wordAt(t, 1)).toEqual([0, 2]);
    expect(wordAt(t, 4)).toEqual([3, 7]);
    expect(wordAt(t, 7)).toEqual([7, 8]);
    expect(wordAt(t, 2)).toEqual([2, 3]);
    expect(wordAt(t, 11)).toEqual([9, 11]); // at the line's end: the word before
    expect(wordAt(t, t.length)).toEqual([12, 14]);
    expect(wordAt("", 0)).toEqual([0, 0]);
  });

  it("selects the line without its break", () => {
    expect(lineAt("ab\ncd\n", 0)).toEqual([0, 2]);
    expect(lineAt("ab\ncd\n", 2)).toEqual([0, 2]);
    expect(lineAt("ab\ncd\n", 4)).toEqual([3, 5]);
    expect(lineAt("ab\ncd\n", 6)).toEqual([6, 6]);
    expect(lineAt("\nab", 0)).toEqual([0, 0]);
  });
});
