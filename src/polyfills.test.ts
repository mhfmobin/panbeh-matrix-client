import { test } from "node:test";
import assert from "node:assert/strict";

test("Promise.withResolvers is filled in where it's missing", async () => {
  const P = Promise as unknown as { withResolvers?: () => { promise: Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void } };
  delete P.withResolvers;
  await import("./polyfills.ts");
  const a = P.withResolvers!(), b = P.withResolvers!();
  a.resolve(1);
  b.reject(new Error("no"));
  assert.equal(await a.promise, 1);
  await assert.rejects(b.promise, /no/);
});
