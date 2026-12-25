import {
  createElement,
  useRef,
  type CSSProperties,
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type UIEvent,
} from "react";

export type EditableTag =
  | "div"
  | "p"
  | "h1"
  | "h2"
  | "h3"
  | "span"
  | "blockquote"
  | "code"
  | "li"
  | "th"
  | "td";

interface EditableProps {
  as?: EditableTag;
  initialHtml: string;
  editable: boolean;
  className?: string;
  placeholder?: string;
  sanitize?: (html: string) => string;
  onInput?: (html: string, plainText: string) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onPaste?: (event: ClipboardEvent<HTMLElement>) => void;
  onMouseDown?: (event: MouseEvent<HTMLElement>) => void;
  onScroll?: (event: UIEvent<HTMLElement>) => void;
  ariaLabel?: string;
  spellCheck?: boolean;
  blockId?: string;
  row?: number;
  col?: number;
  extraAttributes?: Record<string, string | undefined>;
  style?: CSSProperties;
  children?: ReactNode;
}

/**
 * A single uncontrolled contentEditable surface. React owns composition and
 * surrounding layout, while WebView2 owns the caret and IME composition.
 * The initial HTML is written once per keyed mount; ordinary typing never
 * re-writes innerHTML, so the caret never jumps. Structural edits remount the
 * surface through a parent-controlled key, which is when initialHtml is read
 * again.
 */
export function Editable({
  as = "div",
  initialHtml,
  editable,
  className,
  placeholder,
  sanitize,
  onInput,
  onFocus,
  onBlur,
  onClick,
  onKeyDown,
  onPaste,
  onMouseDown,
  onScroll,
  ariaLabel,
  spellCheck = false,
  blockId,
  row,
  col,
  extraAttributes,
  style,
}: EditableProps) {
  const ref = useRef<HTMLElement>(null);
  const initial = useRef(initialHtml);

  const syncEmptyState = (node: HTMLElement) => {
    const visible = (node.textContent ?? "").replaceAll("\u200b", "").replaceAll("\ufeff", "");
    node.setAttribute("data-empty", visible.length === 0 ? "true" : "false");
  };

  const initialized = useRef(false);
  const attachNode = (node: HTMLElement | null) => {
    if (!node) return;
    ref.current = node;
    if (initialized.current) return;
    initialized.current = true;
    node.innerHTML = initial.current || "";
    syncEmptyState(node);
  };

  const handleInput = () => {
    const node = ref.current;
    if (!node || !onInput) return;
    syncEmptyState(node);
    const raw = node.innerHTML;
    const html = sanitize ? sanitize(raw) : raw;
    onInput(html, node.textContent ?? "");
  };

  const isTextSurface = as === "h1" || as === "h2" || as === "h3";
  const attributes: Record<string, unknown> = {
    ref: attachNode,
    className,
    contentEditable: editable,
    suppressContentEditableWarning: true,
    spellCheck,
    "data-placeholder": placeholder,
    "data-id": blockId,
    "data-editable": "true",
    "data-row": row,
    "data-col": col,
    "data-table-cell": row !== undefined && col !== undefined ? `${row}-${col}` : undefined,
    role: isTextSurface ? "textbox" : undefined,
    "aria-label": ariaLabel,
    onInput: editable ? handleInput : undefined,
    onFocus,
    onBlur,
    onClick,
    onKeyDown: editable ? onKeyDown : undefined,
    onPaste: editable ? onPaste : undefined,
    onMouseDown,
    onScroll,
    style,
    ...(extraAttributes ?? {}),
  };

  return createElement(as, attributes, null);
}
