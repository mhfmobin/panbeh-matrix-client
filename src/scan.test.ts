import assert from "node:assert/strict";
import { test } from "node:test";
import { isVerifyCode, repeatGate } from "./scan.ts";
import { parseMatrixLink } from "./uri.ts";

const bytes = (s: string) => [...s].map((c) => c.charCodeAt(0));

test("verification codes and links never pass for each other", () => {
  const code = "MATRIX\x02\x00\x00abc";
  assert.equal(isVerifyCode(bytes(code)), true);
  assert.equal(parseMatrixLink(code), null);
  for (const s of ["https://matrix.to/#/@a:x.org", "matrix:u/a:x.org", "MATRIX:u/a:x.org", "MATRIX", ""])
    assert.equal(isVerifyCode(bytes(s)), false, s);
});

test("a code is reported once until it has been out of view for a second", () => {
  const g = repeatGate(1000);
  assert.equal(g.fresh("a", 0), true);
  assert.equal(g.fresh("a", 900), false);
  assert.equal(g.fresh("a", 1800), false); // still in view: the second counts from the last sighting
  assert.equal(g.fresh("a", 2900), true);
  assert.equal(g.fresh("b", 2950), true); // another code is always new
});

test("time under the sheet doesn't count as out of view", () => {
  const g = repeatGate(1000);
  g.fresh("a", 0);
  g.hold(9000); // paused until now
  assert.equal(g.fresh("a", 9100), false);
});
