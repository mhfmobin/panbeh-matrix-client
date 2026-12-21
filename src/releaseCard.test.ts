import { test } from "node:test";
import assert from "node:assert/strict";
import { hasCard } from "./releaseCard.ts";

test("only 1.0.0 gets the card", () => {
  assert.ok(hasCard("v1.0.0") && hasCard("1.0.0"));
  for (const v of ["dev", "v0.12.2", "v1.0.1", "v1.1.0", "v1.0.0-rc1", "0.1.0-57"]) assert.ok(!hasCard(v), v);
});
