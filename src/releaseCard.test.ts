import { test } from "node:test";
import assert from "node:assert/strict";
import { hasCard, showsCard } from "./releaseCard.ts";

test("only 1.0.0 gets the card", () => {
  assert.ok(hasCard("v1.0.0") && hasCard("1.0.0"));
  for (const v of ["dev", "v0.12.2", "v1.0.1", "v1.1.0", "v1.0.0-rc1", "0.1.0-57"]) assert.ok(!hasCard(v), v);
});

test("the card shows once to whoever crosses into 1.x", () => {
  assert.ok(showsCard("v1.0.0", null) && showsCard("1.0.0", "0.12.2"));
  assert.ok(showsCard("v1.0.1", "0.12.2") && showsCard("v1.2.0", "v0.1.0-57") && showsCard("v1.0.1", null));
  for (const [v, seen] of [["v1.0.1", "1.0.0"], ["v1.0.1", "v1.0.0"], ["v0.12.2", "0.12.1"], ["0.1.0-57", null], ["dev", null], ["v1.0.0-rc1", "0.12.2"]] as const) assert.ok(!showsCard(v, seen), v + " from " + seen);
});
