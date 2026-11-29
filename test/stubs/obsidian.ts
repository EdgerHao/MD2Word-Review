// A stand-in for the `obsidian` module, for the Node test run. It provides only
// what the pure editor logic imports; everything that needs the real Obsidian
// runtime (panels, modals, the DOM helpers) is covered by the in-app checks.
import { Facet } from "@codemirror/state";

// DOM helpers that modules import at load time. The tests never render a
// widget, so these are never called.
export const setIcon = (): void => {};
export const setTooltip = (): void => {};

/** True in an editor that is in Live Preview mode. */
export const editorLivePreviewField = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});
