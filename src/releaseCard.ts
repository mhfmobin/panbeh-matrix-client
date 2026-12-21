/** The one release with its own what's-new card (ui/ReleaseCard.tsx) instead of the plain list. */
export const CARD_VERSION = "1.0.0";
/** Where the card's big button goes. ponytail: the landing page is on claude.ai for now; point this at its own site once hosted. */
export const CARD_URL = "https://claude.ai/artifact/6PMFpccGcoo14AdwugSJvo";
/** Exactly this release, with or without the tag's leading "v". Someone who skips it gets the plain list of notes instead. */
export const hasCard = (version: string) => version.replace(/^v/, "") === CARD_VERSION;
