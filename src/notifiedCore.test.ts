import { test } from "node:test";
import assert from "node:assert/strict";
import { addNotified, loadNotified } from "./notifiedCore.ts";

const ME = "@me:x";
const fakeStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
/** What decide (notify.ts) alerts for: the batch's newest not notified yet. */
const fresh = (evs: string[], seen: Set<string>) => evs.filter((id) => !seen.has(id)).at(-1);

test("a replayed batch stays silent, a new message in it alerts", () => {
  const store = fakeStore();
  addNotified(store, ME, loadNotified(store, ME), ["$a", "$b"]);
  const seen = loadNotified(store, ME); // restarted
  assert.equal(fresh(["$a", "$b"], seen), undefined);
  assert.equal(fresh(["$a", "$b", "$c"], seen), "$c");
  assert.equal(loadNotified(store, "@other:x").size, 0); // another account in the same chat still alerts
});

test("keeps the newest 500", () => {
  const store = fakeStore(), seen = loadNotified(store, ME);
  for (let i = 0; i < 600; i++) addNotified(store, ME, seen, ["$" + i]);
  const again = loadNotified(store, ME);
  assert.equal(again.size, 500);
  assert.ok(again.has("$599") && again.has("$100") && !again.has("$99"));
});

test("bad or blocked storage: notifications go on", () => {
  for (const bad of ["{oops", "{}", "null", "5"]) assert.equal(loadNotified({ getItem: () => bad }, ME).size, 0);
  assert.equal(loadNotified({ getItem: () => { throw new Error("blocked"); } }, ME).size, 0);
  const seen = new Set<string>();
  addNotified({ setItem: () => { throw new Error("full"); } }, ME, seen, ["$a"]);
  assert.ok(seen.has("$a"));
});
