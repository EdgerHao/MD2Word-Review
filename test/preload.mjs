// Preloaded before every test file: maps the `obsidian` import to the stub in
// ./stubs, so modules that import it can be loaded in plain Node.
import { registerHooks } from "node:module";

// The sources read a build-time flag that esbuild normally replaces. In the
// test run it is simply false: no debug hooks.
globalThis.__MWR_DEV = false;

const stub = new URL("./stubs/obsidian.ts", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "obsidian") return { url: stub, format: "module-typescript", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
