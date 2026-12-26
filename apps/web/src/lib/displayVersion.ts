/**
 * The version customers see. Deliberately separate from package.json's
 * version (__APP_VERSION__), which is internal: change this by hand when the
 * product's public version changes. Mobile has its own copy in
 * apps/mobile/src/lib/appVersion.ts; keep the two equal.
 */
export const DISPLAY_VERSION = '1.0.0';

/** What a bug report carries: the public version plus the exact commit. */
export const REPORT_VERSION = __APP_GIT_SHA__
  ? `${DISPLAY_VERSION} (${__APP_GIT_SHA__})`
  : DISPLAY_VERSION;
