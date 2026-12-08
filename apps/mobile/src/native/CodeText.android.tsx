import { requireNativeView } from "expo";
import { useMemo } from "react";
import { PixelRatio, processColor, StyleSheet, type ViewStyle } from "react-native";
import { useResolveClassNames } from "uniwind";

import type { HighlightedLines } from "../lib/highlights";
import type { CodeTextProps } from "./CodeText.types";

interface NativeCodeTextProps {
  readonly text: string;
  readonly runs: ReadonlyArray<number>;
  readonly textColor: number;
  readonly selectionColor: number;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly wrap: boolean;
  readonly selectable: boolean;
  readonly style: ViewStyle;
}

const NativeCodeText = requireNativeView<NativeCodeTextProps>("T3CodeText");

// Monospace advance as a share of the font size, for the first frame before native measures.
const MONOSPACE_ADVANCE = 0.6;

export const CODE_TEXT_HIGHLIGHTS_WHILE_STREAMING = true;

const nativeColors = new Map<string, number>();

function nativeColor(color: string) {
  let value = nativeColors.get(color);
  if (value === undefined) {
    const processed = processColor(color);
    value = typeof processed === "number" ? processed : 0;
    nativeColors.set(color, value);
  }
  return value;
}

function spannedCode(code: string, lines: HighlightedLines | null, prefix: string) {
  const source: HighlightedLines =
    lines ?? code.split("\n").map((content) => [{ content, color: null, fontStyle: null }]);
  const parts = [prefix];
  const runs: number[] = [];
  let length = prefix.length;
  let lineStart = 0;
  let longestLine = 0;
  source.forEach((line, index) => {
    if (index > 0) {
      longestLine = Math.max(longestLine, length - lineStart);
      parts.push("\n");
      length += 1;
      lineStart = length;
    }
    for (const token of line) {
      const start = length;
      parts.push(token.content);
      length += token.content.length;
      if (!token.color) continue;
      const color = nativeColor(token.color);
      const last = runs.length - 3;
      if (last >= 0 && runs[last + 1] === start && runs[last + 2] === color) {
        runs[last + 1] = length;
      } else {
        runs.push(start, length, color);
      }
    }
  });
  longestLine = Math.max(longestLine, length - lineStart);
  return { text: parts.join(""), runs, lineCount: Math.max(source.length, 1), longestLine };
}

/** One native Spannable instead of a React Text per token; it sizes itself after measuring. */
export function CodeText(props: CodeTextProps) {
  const resolved =
    StyleSheet.flatten(useResolveClassNames(props.className ?? "text-foreground")) ?? {};
  const selection = StyleSheet.flatten(useResolveClassNames("text-focus/32")) ?? {};
  const color = props.textStyle?.color ?? resolved.color;
  const fontFamily = props.textStyle?.fontFamily ?? resolved.fontFamily;
  const fontSize =
    props.textStyle?.fontSize ?? (typeof resolved.fontSize === "number" ? resolved.fontSize : 12);
  const lineHeight =
    props.textStyle?.lineHeight ??
    (typeof resolved.lineHeight === "number" ? resolved.lineHeight : fontSize * 1.5);
  const { text, runs, lineCount, longestLine } = useMemo(
    () => spannedCode(props.code, props.lines, props.prefix ?? ""),
    [props.code, props.lines, props.prefix],
  );
  const scale = PixelRatio.getFontScale();
  return (
    <NativeCodeText
      // Each mode keeps its own shadow node: a measured width must not outlive line wrapping.
      key={props.wrap ? "wrap" : "line"}
      text={text}
      runs={runs}
      textColor={nativeColor(typeof color === "string" ? color : "black")}
      selectionColor={nativeColor(
        typeof selection.color === "string" ? selection.color : "transparent",
      )}
      fontFamily={typeof fontFamily === "string" ? fontFamily : "monospace"}
      fontSize={fontSize}
      lineHeight={lineHeight}
      wrap={props.wrap}
      selectable={props.selectable}
      style={
        props.wrap
          ? { height: lineCount * lineHeight * scale }
          : {
              width: longestLine * fontSize * MONOSPACE_ADVANCE * scale,
              height: lineCount * lineHeight * scale,
            }
      }
    />
  );
}
