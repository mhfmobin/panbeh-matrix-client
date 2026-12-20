// Guards for matrix-js-sdk internals Panbeh relies on: they aren't public API, so an upgrade could drop them silently.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RustCrypto } from "matrix-js-sdk/lib/rust-crypto/rust-crypto.js";

test("scheduleMessage: the crypto backend (client.getCrypto()) can still encrypt an event", () => {
  assert.equal(typeof RustCrypto.prototype.encryptEvent, "function");
});

test("historyCache liveRun: linking a timeline to an older one drops its back token (the older one's is the run's)", async () => {
  const { EventTimeline } = await import("matrix-js-sdk");
  const set = {} as ConstructorParameters<typeof EventTimeline>[0];
  const live = new EventTimeline(set), older = new EventTimeline(set);
  live.setPaginationToken("t1", EventTimeline.BACKWARDS);
  live.setNeighbouringTimeline(older, EventTimeline.BACKWARDS);
  assert.equal(live.getPaginationToken(EventTimeline.BACKWARDS), null);
});

test("peekJson: a slow /sync body doesn't count against the SDK's request timeout", async () => {
  const http = await import("node:http");
  const { MatrixHttpApi, Method } = await import("matrix-js-sdk/lib/http-api/index.js");
  const { TypedEventEmitter } = await import("matrix-js-sdk/lib/models/typed-event-emitter.js");
  const { peekJson } = await import("./logic.ts");
  // headers at once, the body over 300 ms: a big catch-up on a slow link
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"next_batch":"s2","pad":"');
    setTimeout(() => res.end('"}'), 300);
  });
  await new Promise<void>((r) => srv.listen(0, r));
  try {
    let peeked: unknown;
    const api = new MatrixHttpApi(new TypedEventEmitter(), {
      baseUrl: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, prefix: "", onlyData: true,
      fetchFn: (input, init) => peekJson(fetch(input, init), (b) => { peeked = b; }),
    });
    const body = await api.authedRequest<{ next_batch: string }>(Method.Get, "/sync", { since: "s1" }, undefined, { localTimeoutMs: 100 });
    assert.equal(body.next_batch, "s2");
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual((peeked as { next_batch: string }).next_batch, "s2");
  } finally { srv.close(); }
});

test("cleanRecoveryKey: a right key typed with Persian digits or pasted from a Farsi app still decodes", async () => {
  const { encodeRecoveryKey, decodeRecoveryKey } = await import("matrix-js-sdk/lib/crypto-api/index.js");
  const { cleanRecoveryKey } = await import("./logic.ts");
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = encodeRecoveryKey(raw)!;
  const fa = key.replace(/[0-9]/g, (d) => String.fromCharCode(0x6f0 + +d)), ar = key.replace(/[0-9]/g, (d) => String.fromCharCode(0x660 + +d));
  for (const typed of [key, fa, ar, key.replace(" ", "\n"), key.replaceAll(" ", " "), `‏${key}‏`, key.replace(" ", "‌")]) {
    assert.deepEqual(decodeRecoveryKey(cleanRecoveryKey(typed)), raw);
  }
});

test("sendQueue: a refused un-react forgets the id in Relations, or the SDK won't count the reaction again", async () => {
  const { Relations } = await import("matrix-js-sdk/lib/models/relations.js");
  const client = {} as ConstructorParameters<typeof Relations>[2];
  assert.ok((new Relations("m.annotation", "m.reaction", client) as unknown as { relationEventIds: unknown }).relationEventIds instanceof Set);
});

test("chainOf: timelines the SDK linked in a circle are walked once (it froze the app for good)", async () => {
  const { EventTimeline } = await import("matrix-js-sdk");
  const { chainOf } = await import("./logic.ts");
  const set = {} as ConstructorParameters<typeof EventTimeline>[0];
  const [a, b, c] = [1, 2, 3].map(() => new EventTimeline(set));
  const link = (x: typeof a, y: typeof a) => { x.setNeighbouringTimeline(y, EventTimeline.FORWARDS); y.setNeighbouringTimeline(x, EventTimeline.BACKWARDS); };
  link(a, b); link(b, c);
  assert.deepEqual(chainOf(b).map((t) => [a, b, c].indexOf(t)), [0, 1, 2]);
  link(c, a); // round
  assert.deepEqual(chainOf(b).map((t) => [a, b, c].indexOf(t)).sort(), [0, 1, 2]);
});

test("holdDecryption: the crypto backend still decrypts through decryptEvent", () => {
  assert.equal(typeof RustCrypto.prototype.decryptEvent, "function");
});
