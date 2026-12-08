import { T, useGT } from "gt-react-native";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { TERMINAL_PALETTES, terminalOutputSpans } from "@t3tools/shared/terminalOutput";
import type React from "react";
import { memo, useRef } from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { clamp, useAnimatedStyle, useSharedValue } from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

const FOLLOW_SLACK = 8;
const OUTPUT_CHUNK_LINES = 40;

function outputChunks(text: string): ReadonlyArray<string> {
  const chunks: Array<string> = [];
  let start = 0;
  let lines = 0;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    lines += 1;
    if (lines < OUTPUT_CHUNK_LINES) continue;
    chunks.push(text.slice(start, index));
    start = index + 1;
    lines = 0;
  }
  if (start < text.length || chunks.length === 0) chunks.push(text.slice(start));
  return chunks;
}

// Output lines reset SGR state, so each chunk parses alone and only the growing tail re-lays out.
const CommandOutputChunk = memo(function CommandOutputChunk(props: {
  readonly text: string;
  readonly themeAppearance: "light" | "dark";
  readonly normalLeading: boolean;
}) {
  const spans = terminalOutputSpans(props.text, TERMINAL_PALETTES[props.themeAppearance]);
  return (
    <Text
      selectable
      className={cn("font-mono text-2xs text-foreground-muted", props.normalLeading && "leading-normal")}
    >
      {spans.map((span, index) =>
        span.style === null ? (
          span.text
        ) : (
          // Spans are rebuilt from scratch on every update and never reorder.
          // oxlint-disable-next-line react/no-array-index-key
          <Text key={index} style={span.style}>
            {span.text}
          </Text>
        ),
      )}
    </Text>
  );
});

export function useCommandOutputStreaming(environmentId: EnvironmentId): boolean {
  return (
    useServerConfigs().get(environmentId)?.environment.capabilities.commandOutputStreaming === true
  );
}

/** Mount only while useCommandOutputStreaming holds; unmount to stop subscriptions for collapsed rows or other threads. */
export function ThreadCommandOutput(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly resizeLabel?: string;
  readonly themeAppearance: "light" | "dark";
}) {
  const gt = useGT();
  const { data, error } = useEnvironmentQuery(
    orchestrationEnvironment.v2.commandOutput({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, itemId: props.itemId },
    }),
  );
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const followRef = useRef(true);
  const text = data?.output.text ?? "";
  if (text.length === 0) {
    const message = error
      ? gt`Couldn't load output: ${{ error }}`
      : data === null
        ? gt`Loading output…`
        : data.running
          ? null
          : gt`No output.`;
    return message === null ? null : (
      <Text className="pt-1.5 font-mono text-2xs leading-normal text-foreground-muted">
        {message}
      </Text>
    );
  }
  const output = (
    <ScrollView
      ref={scrollRef}
      nestedScrollEnabled
      directionalLockEnabled
      showsVerticalScrollIndicator
      className={props.resizeLabel ? "shrink" : "max-h-60"}
      onLayout={() => {
        if (followRef.current) scrollRef.current?.scrollToEnd({ animated: false });
      }}
      contentContainerStyle={{ paddingRight: 8 }}
      scrollEventThrottle={100}
      onScroll={(event) => {
        const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
        followRef.current =
          contentSize.height - contentOffset.y - layoutMeasurement.height <= FOLLOW_SLACK;
      }}
      onContentSizeChange={() => {
        if (followRef.current) scrollRef.current?.scrollToEnd({ animated: false });
      }}
    >
      {data?.output.truncated ? (
        <Text className="pb-0.5 text-3xs text-foreground-muted">
          <T>Earlier output not shown</T>
        </Text>
      ) : null}
      {outputChunks(text).map((chunk, index) => (
        // Chunks only grow at the end; a head cut shifts them all, which redraws once.
        // oxlint-disable-next-line react/no-array-index-key
        <CommandOutputChunk
          key={index}
          text={chunk}
          themeAppearance={props.themeAppearance}
          normalLeading={!props.resizeLabel}
        />
      ))}
    </ScrollView>
  );
  return props.resizeLabel ? (
    <ResizableOutput label={props.resizeLabel}>{output}</ResizableOutput>
  ) : (
    <View className="pt-1.5">{output}</View>
  );
}

function ResizableOutput({ label, children }: { label: string; children: React.ReactNode }) {
  const gt = useGT();
  const max = Math.max(64, Math.floor(useWindowDimensions().height * 0.5));
  const height = useSharedValue(64);
  const start = useSharedValue(0);
  const gesture = usePanGesture({
    onBegin: () => {
      start.set(Math.min(height.value, max));
    },
    onUpdate: (event) => {
      height.set(clamp(start.value + event.translationY, 32, max));
    },
  });
  const style = useAnimatedStyle(() => ({ maxHeight: Math.min(max, height.value) }));
  return (
    <View className="border-t border-border-subtle pt-1.5">
      <Animated.View className="pl-3" style={style}>
        {children}
      </Animated.View>
      <GestureDetector gesture={gesture}>
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={[gt`Resize command output`, label].join(", ")}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) => {
            const delta = event.nativeEvent.actionName === "increment" ? 32 : -32;
            height.set(clamp(Math.min(height.value, max) + delta, 32, max));
          }}
          className="-mt-8 h-14 w-24 self-center items-center justify-end pb-2"
        >
          <View className="h-1 w-9 rounded-full bg-foreground-muted/40" />
        </View>
      </GestureDetector>
    </View>
  );
}
