// Ambient declarations. Nothing here binds an identifier at run time, so
// esbuild still replaces it with the value from `define` in the build config.

/** Build-time flag from esbuild.config.mjs: `true` only in development builds. */
declare const __MWR_DEV: boolean;
