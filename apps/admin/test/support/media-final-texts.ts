// MEDIA-FINAL (DP-452..456, ADR-036): media versions. New texts only — no existing English text
// changes: the field notice that a newer version of the chosen library file exists and its button.
// The library's own new texts are content.media.* (covered by dp016Added).
export const mediaFinalAdded = (k: string): boolean =>
  k === "content.editor.fields.newerVersion" || k === "content.editor.fields.useNewerVersion";
