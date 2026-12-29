/**
 * Whether a contenteditable surface should be marked empty. Zero-width
 * characters are caret helpers and do not count as visible content; a lone
 * `<br>` also yields empty `textContent`. Programmatic DOM edits (inserting or
 * removing a wikilink) must resync `data-empty` so the placeholder hint never
 * paints over real content.
 */
export function editableEmptyState(text: string | null | undefined): "true" | "false" {
  return (text ?? "").replaceAll("\u200b", "").replaceAll("\ufeff", "").length === 0
    ? "true"
    : "false";
}

export function syncEditableEmptyState(
  node: Pick<HTMLElement, "textContent" | "setAttribute">,
): void {
  node.setAttribute("data-empty", editableEmptyState(node.textContent));
}
