// The chat search's word highlight (Message.tsx, VoiceText.tsx): one shared Highlight per bubble colour, to which each
// text adds its own ranges and from which it takes exactly those away.
const marks: Record<string, Highlight> = {}; // "search" for others' bubbles, "search-mine" on the accent ones

/** The highlight for text inside `el`'s bubble, or null where the browser has none. */
export function searchHighlight(el: Element): Highlight | null {
  if (typeof Highlight === "undefined" || !CSS.highlights) return null;
  const name = el.closest(".msg.mine") ? "search-mine" : "search";
  return marks[name] ??= (CSS.highlights.set(name, new Highlight()), CSS.highlights.get(name) as Highlight);
}
