import "./rich-text-state";
import "./rich-text-commands";
import "./rich-text-events";
import "./rich-text-color-picker";

/**
 * The approved rich-text wireframe implements its DOM-range algorithms as a
 * self-contained browser controller. PaperEditor attaches a small core adapter
 * to this namespace so formatting commands can share that implementation.
 */
export interface RichTextApi {
  [key: string]: any;
}

export function getRichText(): RichTextApi {
  const host = window as unknown as { VeinRichText?: RichTextApi };
  return host.VeinRichText ?? {};
}
