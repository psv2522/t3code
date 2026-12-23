import { isListScrolling } from "../../ui/uikit.ts";

interface PrewarmMessage {
  readonly id: string;
  readonly text: string;
}

const MESSAGES_ABOVE = 32;
const MESSAGES_BELOW = 4;
// Above the window size, or preparing never ends; below the native renderer's 128 cached documents.
const MESSAGES_REMEMBERED = 64;
const SCROLLING_GAP_MS = 24;

/** Prepares the messages around the last one shown, one per task, so scrolling meets ready rows. */
export function createMessagePrewarmer() {
  let messages: ReadonlyArray<PrewarmMessage> = [];
  let settings: ReadonlyArray<unknown> = [];
  let prepare: (text: string) => void = () => {};
  let shownId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const prepared = new Map<string, string>();

  const nextMessage = () => {
    const found = messages.findIndex((message) => message.id === shownId);
    const shown = found < 0 ? messages.length : found;
    const last = Math.min(messages.length - 1, shown + MESSAGES_BELOW);
    for (let index = last; index >= Math.max(0, shown - MESSAGES_ABOVE); index -= 1) {
      const message = messages[index]!;
      if (prepared.get(message.id) !== message.text) return message;
    }
    return undefined;
  };
  const run = () => {
    timer = undefined;
    const message = nextMessage();
    if (message === undefined) return;
    prepared.delete(message.id);
    prepared.set(message.id, message.text);
    if (prepared.size > MESSAGES_REMEMBERED) prepared.delete(prepared.keys().next().value!);
    prepare(message.text);
    schedule();
  };
  const schedule = () => {
    timer ??= setTimeout(run, isListScrolling() ? SCROLLING_GAP_MS : 0);
  };

  return {
    /** `nextSettings` is everything besides the text that changes how a message is prepared. */
    update: (
      nextMessages: ReadonlyArray<PrewarmMessage>,
      nextSettings: ReadonlyArray<unknown>,
      nextPrepare: (text: string) => void,
    ) => {
      if (
        settings.length !== nextSettings.length ||
        settings.some((value, index) => value !== nextSettings[index])
      ) {
        prepared.clear();
      }
      messages = nextMessages;
      settings = nextSettings;
      prepare = nextPrepare;
      schedule();
    },
    shown: (id: string) => {
      shownId = id;
      if (messages.length > 0) schedule();
    },
    stop: () => {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
