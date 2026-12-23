/* oxlint-disable t3code/no-untranslated-copy -- p2code is the owner's English-only build */
import { useSyncExternalStore } from "react";

import {
  readP2codeUpdateChoiceState,
  respondToP2codeUpdateChoice,
  subscribeP2codeUpdateChoiceHost,
} from "../../p2codeUpdateChoice";
import { DialogWindow } from "../DialogWindow";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/** Asks whether an update should also build the Android APK. */
export function P2codeUpdateDialogHost() {
  const { request, open } = useSyncExternalStore(
    subscribeP2codeUpdateChoiceHost,
    readP2codeUpdateChoiceState,
    readP2codeUpdateChoiceState,
  );

  const respond = (choice: boolean | { readonly android: boolean }) => {
    if (request !== null) respondToP2codeUpdateChoice(request.id, choice);
  };

  return (
    <DialogWindow open={open} onWindowClosed={() => respond(false)}>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next) respond(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Update p2code?</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line">
              {`${(request?.changes ?? []).map((change) => `• ${change}`).join("\n")}\n\nThis syncs, builds and installs in the background. T3 Code restarts when the install finishes. Build Android also builds the phone APK afterwards and sends it over Taildrop.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter key={request?.id}>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button variant="outline" onClick={() => respond({ android: true })}>
              Update and build Android
            </Button>
            <Button onClick={() => respond(true)}>Update</Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </DialogWindow>
  );
}
