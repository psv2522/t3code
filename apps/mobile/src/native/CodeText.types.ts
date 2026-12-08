import type { HighlightedLines } from "../lib/highlights";

export interface CodeTextStyle {
  readonly color?: string | undefined;
  readonly fontFamily?: string | undefined;
  readonly fontSize?: number | undefined;
  readonly lineHeight?: number | undefined;
}

export interface CodeTextProps {
  readonly code: string;
  readonly lines: HighlightedLines | null;
  /** Plain text drawn before the code, in the base color. */
  readonly prefix?: string;
  readonly className?: string;
  readonly textStyle?: CodeTextStyle;
  readonly wrap: boolean;
  readonly selectable: boolean;
}
