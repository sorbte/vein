import type { SVGProps } from "react";

interface IconProps {
  name: string;
  className?: string;
  size?: number;
  title?: string;
}

/**
 * All icons come from the design system's local symbol sprite. Keeping a
 * single sprite preserves the original Tabler/Vein outlines without shipping
 * an icon font or external network dependency.
 */
export function Icon({ name, className = "icon", size, title }: IconProps) {
  const props: SVGProps<SVGSVGElement> = {
    className,
    width: size,
    height: size,
    "aria-hidden": title ? undefined : true,
    role: title ? "img" : undefined,
    focusable: "false",
  };
  return (
    <svg {...props}>
      {title ? <title>{title}</title> : null}
      <use href={`/icons.svg#${name}`} />
    </svg>
  );
}

export function CheckIcon({ className = "icon" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12l5 5l10 -10" />
    </svg>
  );
}

export function TabCloseIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M7 7l10 10M17 7L7 17" />
    </svg>
  );
}
