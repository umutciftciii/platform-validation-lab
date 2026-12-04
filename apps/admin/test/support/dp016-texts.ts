// DP-016 (ADR-036): the CMS media library. The asset fields' hint and the article cover's hint
// said uploads would arrive with the media library, the image-and-text section and the
// link-preview refusal named registered site images only; they name the library now. The approved English change, word for word:
// [before, now]. New texts: the library's own module (content.media.*), its tab in Content and the
// size hint of a library file chosen in a field.
export const DP016_CHANGED: Readonly<Record<string, readonly [before: string, now: string]>> = {
  "content.editor.fields.assetChoose": [
    "Choose a registered site asset (uploads arrive with the media library).",
    "Choose a registered site file or a file of the site's media library.",
  ],
  "content.contract.article.coverImageHint": [
    "Optional. A registered site image; uploads arrive with the media library.",
    "Optional. A registered site image or a file of the site's media library.",
  ],
  "content.contract.section.splitDescription": [
    "Heading and text next to a registered site image. As the first section it is the page heading.",
    "Heading and text next to a site image or a file of the site's media library. As the first section it is the page heading.",
  ],
  "content.api.rules.ogImage": [
    "Choose one of the registered site images.",
    "Choose a registered site image or a WebP image of the site's media library.",
  ],
};

export const dp016Added = (k: string): boolean =>
  k.startsWith("content.media.") ||
  k === "content.pages.tabs.media" ||
  k === "content.editor.fields.assetChosenLibrary";
