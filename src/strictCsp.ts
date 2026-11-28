// SAST M-7: index.html allows inline scripts only for Capacitor's bridge, which old Android WebViews (no
// DOCUMENT_START_SCRIPT, before Chromium 101) paste into the page ahead of everything else. It has run by now, so the
// rest of the session gets the strict policy, as nginx and desktop send it: a policy added later only narrows.
// Imported first in main.tsx; csp.test.ts checks the replace still matches index.html.
const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content");
const strict = meta?.replace("script-src 'self' 'unsafe-inline'", "script-src 'self'");
if (strict && strict !== meta) document.head.append(Object.assign(document.createElement("meta"), { httpEquiv: "Content-Security-Policy", content: strict }));
