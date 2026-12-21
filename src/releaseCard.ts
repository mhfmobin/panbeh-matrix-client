/** The one release with its own what's-new card (ui/ReleaseCard.tsx) instead of the plain list. */
export const CARD_VERSION = "1.0.0";
/** Where the card's big button goes. ponytail: the landing page is on claude.ai for now; point this at its own site once hosted. */
export const CARD_URL = "https://claude.ai/artifact/6PMFpccGcoo14AdwugSJvo";
/** Exactly this release, with or without the tag's leading "v": the only one a brand-new install gets the card on. */
export const hasCard = (version: string) => version.replace(/^v/, "") === CARD_VERSION;
/** The card, once, for anyone crossing into 1.x: running a release 1.0.0 or later (not a pre-release build) while the last version opened was before 1.0 (or unknown). Skipping 1.0.0 still gets it. */
export const showsCard = (version: string, seen: string | null) => {
  const m = /^v?(\d+)\.\d+\.\d+$/.exec(version);
  return !!m && +m[1] >= 1 && (seen === null || +(seen.match(/\d+/)?.[0] ?? 0) < 1);
};
