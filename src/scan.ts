/** What a scanned QR code is, and when it counts as a new one. Pure: no SDK, no DOM. */

const MATRIX = [77, 65, 84, 82, 73, 88]; // "MATRIX"
/** A device verification code: "MATRIX", then a version byte. An uppercase `MATRIX:…` link has a colon there. */
export const isVerifyCode = (bytes: ArrayLike<number>) => bytes.length > 6 && bytes[6] !== 58 && MATRIX.every((b, i) => bytes[i] === b);

/** The camera sees a code several times a second: `fresh` is true for its first sighting, and again only once it has been out of
 *  view for `gapMs`. `hold`: nobody is looking (a sheet is open), so that time isn't "out of view". */
export function repeatGate(gapMs = 1000) {
  let last: string | null = null, at = 0;
  return {
    fresh(text: string, now: number) {
      const isNew = text !== last || now - at > gapMs;
      last = text;
      at = now;
      return isNew;
    },
    hold(now: number) { at = now; },
  };
}
