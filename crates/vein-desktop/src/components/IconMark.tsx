import type { ReactNode } from "react";

/**
 * Brand mark for the startup lockup. The supplied artwork is not
 * a currentColor icon: in-app brand positions use the monochrome artwork —
 * ink black on light surfaces and the white reversed cut on dark surfaces.
 * The color variant is kept only as a brand asset, not used in the app or
 * the client icon (which is the black mark on a white plate).
 */
export function brandMark(className?: string): ReactNode {
  return (
    <span className={`vein-logo vein-logo--adaptive${className ? ` ${className}` : ""}`} aria-hidden="true">
      <img className="vein-logo-on-light" src="/brand/vein-logo-black.svg" alt="" draggable={false} />
      <img className="vein-logo-on-dark" src="/brand/vein-logo-white.svg" alt="" draggable={false} />
    </span>
  );
}
