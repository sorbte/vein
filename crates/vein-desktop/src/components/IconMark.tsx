import type { ReactNode } from "react";

/**
 * In-app brand marks keep the supplied blue → violet folded-ribbon artwork on
 * light and dark surfaces alike. Both theme image slots remain for layout
 * compatibility and resolve to the same color master; the client icon places
 * that mark on a white rounded plate.
 */
export function brandMark(className?: string): ReactNode {
  return (
    <span className={`vein-logo vein-logo--adaptive${className ? ` ${className}` : ""}`} aria-hidden="true">
      <img className="vein-logo-on-light" src="/brand/vein-logo-color.svg" alt="" draggable={false} />
      <img className="vein-logo-on-dark" src="/brand/vein-logo-color.svg" alt="" draggable={false} />
    </span>
  );
}
