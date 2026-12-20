// While a chat is opening (the finger down on it, until it has slid in) it has the phone to itself: decrypting other
// chats' messages and loading the saved sync took most of the time between the tap and the slide.
let room: string | null = null, timer: ReturnType<typeof setTimeout> | undefined, waiting: (() => void)[] = [];

/** null: it's open, or wasn't opened after all. max: ms after which nothing waits any longer, whatever happened to it. */
export function setOpening(roomId: string | null, max = 2000) {
  clearTimeout(timer);
  room = roomId;
  if (roomId) { timer = setTimeout(() => setOpening(null), max); return; }
  const go = waiting;
  waiting = [];
  go.forEach((f) => f());
}
/** Resolves when no chat is opening; at once for the one that is. */
export const calm = (roomId?: string): Promise<void> => (!room || room === roomId ? Promise.resolve() : new Promise((r) => { waiting.push(r); }));
