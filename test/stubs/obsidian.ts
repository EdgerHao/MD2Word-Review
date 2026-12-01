// A stand-in for the `obsidian` module, for the Node test run. It provides only
// what the sources import from it: the CodeMirror facet the editor logic reads,
// and two DOM helpers. Everything that needs the real Obsidian runtime (panels,
// modals, CodeMirror decorations on screen) is verified by loading the plugin
// in Obsidian, not by the test suite. The reading-mode post-processor does run
// here, against a lightweight DOM; see test/reading-dom.test.mjs.
import { Facet } from "@codemirror/state";

/** No-ops here: drawing an icon and its tooltip needs the real runtime. */
export const setIcon = (): void => {};
export const setTooltip = (): void => {};

/** True in an editor that is in Live Preview mode. */
export const editorLivePreviewField = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});
