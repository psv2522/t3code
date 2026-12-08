import { useGT } from "gt-react-native";
import { View } from "react-native";

import { RenderErrorBoundary, RenderFailureView } from "../../components/RenderErrorBoundary";
import { PaneContext } from "../../components/ui/Pane";
import { WorkspaceSlotOptionsContext } from "../../native/v5-workspace-context";
import { InspectorCloseContext, useInspectorBarSlot } from "./inspector-bar-store";
import type { InspectorContent, InspectorPane } from "./inspector-panes";

// AppBar draws the bar inline on Android; the slot keeps a pane's options off the thread's route.
function PaneContent(props: {
  readonly pane: InspectorPane;
  readonly resetKeys: ReadonlyArray<unknown> | undefined;
}) {
  const gt = useGT();
  const { slot } = useInspectorBarSlot();
  return (
    <WorkspaceSlotOptionsContext value={slot}>
      <RenderErrorBoundary
        resetKeys={props.resetKeys}
        renderFallback={(fallback) => (
          <RenderFailureView {...fallback} title={gt`The inspector couldn't be displayed`} />
        )}
      >
        {props.pane.render()}
      </RenderErrorBoundary>
    </WorkspaceSlotOptionsContext>
  );
}

/** Only the shown pane stays mounted: a hidden one would keep rendering live diffs and terminals. */
export function InspectorPanes(props: {
  readonly content: InspectorContent | undefined;
  readonly onClose: () => void;
}) {
  const panes = props.content?.panes.filter((pane) => pane.key === props.content?.active) ?? [];
  return (
    <InspectorCloseContext value={props.onClose}>
      <PaneContext value="inspector">
        <View className="flex-1">
          {panes.map((pane) => (
            <View key={pane.key} style={{ position: "absolute", inset: 0 }}>
              <PaneContent pane={pane} resetKeys={props.content?.resetKeys} />
            </View>
          ))}
        </View>
      </PaneContext>
    </InspectorCloseContext>
  );
}
