// WebViews and browsers before Chrome 119 lack Promise.withResolvers, which matrix-js-sdk calls (sync, sending,
// uploads, verification): without it a failed request there stops syncing for good. Imported before the SDK in main.tsx.
(Promise as { withResolvers?: unknown }).withResolvers ??= function (this: PromiseConstructor) {
  let resolve, reject;
  const promise = new this((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
