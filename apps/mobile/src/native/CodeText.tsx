import { Text } from "react-native";

import { withTokenStarts } from "../lib/highlights";
import type { CodeTextProps } from "./CodeText.types";

export const CODE_TEXT_HIGHLIGHTS_WHILE_STREAMING = false;

export function CodeText(props: CodeTextProps) {
  return (
    <Text selectable={props.selectable} className={props.className} style={props.textStyle}>
      {props.prefix}
      {(props.lines ? withTokenStarts(props.lines) : undefined)?.flatMap((line, lineIndex) => {
        const separator = lineIndex > 0 ? "\n" : "";
        return [
          separator,
          ...line.map(({ token, start }) => {
            return (
              <Text key={start} style={token.color ? { color: token.color } : undefined}>
                {token.content}
              </Text>
            );
          }),
        ];
      }) ?? props.code}
    </Text>
  );
}
