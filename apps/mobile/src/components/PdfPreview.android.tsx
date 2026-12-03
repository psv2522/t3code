import { requireNativeView, requireNativeModule } from "expo";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AsyncResult } from "effect/reactivity";
import { msg, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { FilePreviewLoading, FilePreviewNotice } from "../features/files/FilePreviewFeedback";
import { beginForegroundHandoff } from "../lib/foreground-handoff";
import { pdfInitialPage, preparePdfPreview } from "../lib/pdfPreview";
import { m } from "../i18n/messages";
import { ControlPill } from "./ui/ControlPill";

const NativePdfView = requireNativeView<{
  readonly uri: string;
  readonly initialPage: number;
  readonly onError: () => void;
  readonly onUnsupported: () => void;
  readonly style: { readonly flex: number; readonly width: "100%" };
}>("T3PdfRenderer");

const preparedPdfAtom = Atom.family((uri: string) =>
  Atom.make(
    // The downloaded copy lives as long as a viewer reads it; Retry refreshes the atom,
    // which closes the scope and discards the copy before downloading again. Acquisition
    // stays interruptible so closing the viewer aborts the download.
    Effect.acquireRelease(
      Effect.tryPromise({
        try: (signal) => {
          const prepared = preparePdfPreview(uri, signal);
          // An interrupt can land after the copy exists but before acquireRelease owns it.
          signal.addEventListener("abort", () => {
            void prepared.then(
              (file) => file?.dispose(),
              () => undefined,
            );
          });
          return prepared;
        },
        catch: (cause) =>
          cause instanceof Error
            ? (errorDisplayMessage(cause, m) ?? cause.message)
            : m(msg("The PDF could not be loaded.")),
      }).pipe(
        Effect.filterOrElse(
          (file) => file !== null,
          () => Effect.interrupt,
        ),
        Effect.interruptible,
      ),
      (file) => Effect.sync(file.dispose),
    ),
  ).pipe(Atom.withLabel(`android-pdf-preview:${uri}`)),
);

export function PdfPreview(props: { readonly uri: string }) {
  return <PdfPreviewSession key={props.uri} uri={props.uri} />;
}

function PdfPreviewSession(props: { readonly uri: string }) {
  const gt = useGT();
  const atom = preparedPdfAtom(props.uri);
  const prepared = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  // A render failure belongs to the downloaded copy that failed; Retry replaces it.
  const [unrenderable, setUnrenderable] = useState<unknown>(null);
  const file = prepared._tag === "Success" && !prepared.waiting ? prepared.value : null;
  const [unsupported, setUnsupported] = useState<unknown>(null);
  const [handoffFailed, setHandoffFailed] = useState(false);
  const error =
    file !== null && unrenderable === file
      ? gt`The PDF could not be rendered. It may be damaged.`
      : prepared._tag === "Failure" && !prepared.waiting
        ? Option.getOrElse(AsyncResult.error(prepared), () => gt`The PDF could not be loaded.`)
        : null;
  const localUri = file?.uri ?? null;

  if (error) {
    return (
      <View className="flex-1 gap-4 bg-card">
        <FilePreviewNotice title={gt`Could not load PDF`}>{error}</FilePreviewNotice>
        <View className="items-center">
          <ControlPill label={gt`Try again`} variant="pill" onPress={refresh} />
        </View>
      </View>
    );
  }
  if (localUri === null)
    return <FilePreviewLoading message={gt`Loading PDF...`} background="card" />;

  if (unsupported === file) {
    return (
      <View className="flex-1 gap-4 bg-card">
        <FilePreviewNotice title={gt`Can't preview this PDF`}>
          {handoffFailed
            ? gt`No app could open this PDF.`
            : gt`This PDF is protected or uses features the built-in viewer can't show.`}
        </FilePreviewNotice>
        <View className="items-center">
          <ControlPill
            label={gt`Open in another app`}
            variant="pill"
            onPress={() => {
              const endHandoff = beginForegroundHandoff();
              void requireNativeModule<{ openFile(uri: string, mimeType: string): Promise<void> }>(
                "T3NativeControls",
              )
                .openFile(localUri, "application/pdf")
                .catch(() => setHandoffFailed(true))
                .finally(endHandoff);
            }}
          />
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-card">
      <NativePdfView
        uri={localUri}
        initialPage={pdfInitialPage(props.uri) - 1}
        onError={() => setUnrenderable(file)}
        onUnsupported={() => setUnsupported(file)}
        style={{ flex: 1, width: "100%" }}
      />
    </View>
  );
}
