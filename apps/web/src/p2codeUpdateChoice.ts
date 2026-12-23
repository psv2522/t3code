import type { P2codeStartOptions } from "@t3tools/client-runtime/p2codeUpdate";

export type P2codeUpdateChoice = boolean | P2codeStartOptions;

export interface P2codeUpdateChoiceRequest {
  /** Names this request, so an answer reaches only the request whose changes were on screen. */
  readonly id: number;
  readonly changes: ReadonlyArray<string>;
}

/** `open` goes false on an answer while `request` stays, so the closing dialog keeps its text. */
export interface P2codeUpdateChoiceState {
  readonly request: P2codeUpdateChoiceRequest | null;
  readonly open: boolean;
}

let state: P2codeUpdateChoiceState = { request: null, open: false };
let resolvePending: ((choice: P2codeUpdateChoice) => void) | null = null;
let lastRequestId = 0;
const listeners = new Set<() => void>();

function publish(next: P2codeUpdateChoiceState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function readP2codeUpdateChoiceState(): P2codeUpdateChoiceState {
  return state;
}

/** Only the dialog host subscribes; when it unmounts, an open question resolves as cancelled. */
export function subscribeP2codeUpdateChoiceHost(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    if (state.request !== null) respondToP2codeUpdateChoice(state.request.id, false);
  };
}

/** Answers the request `requestId` names. An answer to one that was since replaced is dropped. */
export function respondToP2codeUpdateChoice(requestId: number, choice: P2codeUpdateChoice): void {
  if (state.request?.id !== requestId) return;
  const resolve = resolvePending;
  resolvePending = null;
  if (state.open) publish({ ...state, open: false });
  resolve?.(choice);
}

export function requestP2codeUpdateChoice(
  changes: ReadonlyArray<string>,
): Promise<P2codeUpdateChoice> {
  if (listeners.size === 0) return Promise.resolve(false);
  resolvePending?.(false);
  const request = { id: ++lastRequestId, changes };
  return new Promise((resolve) => {
    resolvePending = resolve;
    publish({ request, open: true });
  });
}
