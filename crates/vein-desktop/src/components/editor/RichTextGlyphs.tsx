import type { CSSProperties } from "react";

/** Toolbar glyphs that are typographic or custom line work rather than sprite icons. */

export function UnderlineGlyph() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 4v8a5 5 0 0 0 10 0V4" />
      <path d="M5 20h14" />
    </svg>
  );
}

export function TextStyleGlyph() {
  return (
    <span className="rt-glyph rt-glyph-style" aria-hidden="true">
      T<span className="rt-glyph-raise">2</span>
    </span>
  );
}

export function TextColorGlyph({ color }: { color: string | null }) {
  const style = { "--rt-current-color": color || "var(--ink)" } as CSSProperties;
  return (
    <span className="rt-glyph rt-glyph-text-color" aria-hidden="true" style={style}>
      A
    </span>
  );
}

export function BackgroundColorGlyph({ color }: { color: string | null }) {
  const style = { "--rt-current-color": color || "transparent" } as CSSProperties;
  return (
    <span className="rt-glyph rt-glyph-marker" aria-hidden="true" style={style}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="m9 11-6 5v4h9l3-3" />
        <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
      </svg>
    </span>
  );
}

export function IndentGlyph() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M3 12h4M3 18h18" />
      <path d="m8 9 3 3-3 3" />
    </svg>
  );
}

export function LineHeightGlyph() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 4v16" />
      <path d="m4 7 3-3 3 3M4 17l3 3 3-3" />
      <path d="M13 6h8M13 12h8M13 18h8" />
    </svg>
  );
}
