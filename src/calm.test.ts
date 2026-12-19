import { test } from "node:test";
import assert from "node:assert/strict";
import { calm, setOpening } from "./calm.ts";

const state = async (p: Promise<void>) => { let done = false; void p.then(() => { done = true; }); await new Promise((r) => setTimeout(r, 5)); return done; };
test("calm: other chats' work waits while a chat opens, its own doesn't, and all of it goes on after", async () => {
  assert.equal(await state(calm()), true);
  setOpening("!a");
  const other = calm("!b"), any = calm(), own = calm("!a");
  assert.equal(await state(own), true);
  assert.equal(await state(other), false);
  assert.equal(await state(any), false);
  setOpening(null);
  assert.equal(await state(other), true);
  assert.equal(await state(any), true);
});
test("calm: an opening that never says it ended doesn't hold things for long", async () => {
  setOpening("!a", 20);
  const p = calm("!b");
  assert.equal(await state(p), false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(await state(p), true);
});
