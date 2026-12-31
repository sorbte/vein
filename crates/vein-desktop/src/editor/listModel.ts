import type { Block } from "../data/workspace";

/**
 * A bullet or numbered list is ONE block with many editable items, like tasks.
 * Ordering belongs to the list block, so Enter continues the same <ol>/<ul>
 * and Markdown/HTML export a single list. Older in-memory notes may still
 * carry the single-`html` list shape; listItemsOf() reads those without
 * rewriting the note just by opening it.
 */
export interface ListItemModel {
  id: string;
  html: string;
  /** Visual nesting depth for the ordered/unordered list (0–3). */
  depth?: number;
}

export type ListBlockModel = Extract<Block, { type: "list" }> & {
  items?: ListItemModel[];
  /** First number of an ordered list (1-based). Only meaningful when ordered. */
  start?: number;
};

let listItemSequence = 0;

export function nextListItemId(prefix = "li"): string {
  listItemSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${listItemSequence}`;
}

export function isListBlock(block: Block | null | undefined): block is ListBlockModel {
  return Boolean(block && block.type === "list");
}

/** Ordered-list starting number; older blocks without `start` begin at 1. */
export function listStart(block: Block | ListBlockModel | null | undefined): number {
  const start = Number((block as ListBlockModel | null | undefined)?.start);
  return Number.isInteger(start) && start >= 1 ? start : 1;
}

export function listItemsOf(block: Block | null | undefined): ListItemModel[] {
  if (!block || block.type !== "list") return [];
  const items = (block as ListBlockModel).items;
  if (Array.isArray(items) && items.length) return items;
  if (Array.isArray(items) && !block.html) return items;
  return [{ id: `${block.id}-item-1`, html: block.html || "" }];
}

/**
 * Materialise the item array on a list block. Legacy single-html blocks get
 * the same fallback id listItemsOf() exposes, so an already focused item keeps
 * its DOM identity across the migration.
 */
export function ensureListItems(block: ListBlockModel): ListItemModel[] {
  if (!Array.isArray(block.items) || block.items.length === 0) {
    const legacy = !Array.isArray(block.items);
    block.items = [{ id: legacy ? `${block.id}-item-1` : nextListItemId("li"), html: block.html || "" }];
  }
  return block.items;
}

/** Derived `html` kept on list blocks for search, word count and older readers. */
export function listHtml(block: Block | ListBlockModel): string {
  if (block.type !== "list") return "";
  return listItemsOf(block)
    .map((item) => item.html || "")
    .join("<br>");
}

export function withListItems(
  block: ListBlockModel,
  items: ListItemModel[],
  extra: { ordered?: boolean; start?: number } = {},
): ListBlockModel {
  const ordered = extra.ordered ?? Boolean(block.ordered);
  const next: ListBlockModel = {
    ...block,
    ordered,
    items: items.map((item) => ({ ...item })),
    html: items.map((item) => item.html || "").join("<br>"),
  };
  if (!ordered) delete next.start;
  if (extra.start !== undefined) next.start = Math.max(1, Math.trunc(extra.start));
  return next;
}

export function listItemHasContent(editable: HTMLElement | null): boolean {
  if (!editable) return false;
  return Boolean((editable.textContent ?? "").replace(/[\s\u200b\ufeff]+/g, "").length);
}

/**
 * Splits serialized inline HTML on real `<br>` breaks. A lone placeholder
 * `<br>` (an untouched/cleared empty paragraph) maps to ONE empty item, never
 * to two empty list items.
 */
export function listSourceParts(sourceHtml: string): string[] {
  const html = String(sourceHtml || "");
  if (/^(?:\s|<br\s*\/?>)*$/i.test(html)) return [""];
  return html.split(/<br\s*\/?>/i);
}

/**
 * Visual starting numbers for every list block. Consecutive same-kind list
 * blocks (the legacy seed stores one block per list item) continue numbering
 * from the previous list unless a block carries an explicit `start` after a
 * split. Unordered lists ignore this value.
 */
export function listDisplayStarts(blocks: Block[]): Map<string, number> {
  const starts = new Map<string, number>();
  let previousKind = "";
  let nextOrdered = 1;
  for (const block of blocks) {
    if (block.type !== "list") {
      previousKind = "";
      nextOrdered = 1;
      continue;
    }
    const kind = block.ordered ? "ol" : "ul";
    const items = listItemsOf(block);
    if (block.ordered) {
      const explicit = Number((block as ListBlockModel).start);
      const hasExplicit = Number.isInteger(explicit) && explicit >= 1;
      const start = hasExplicit ? explicit : previousKind === kind ? nextOrdered : 1;
      starts.set(block.id, start);
      nextOrdered = start + Math.max(1, items.length);
    } else {
      starts.set(block.id, 1);
      nextOrdered = 1;
    }
    previousKind = kind;
  }
  return starts;
}
