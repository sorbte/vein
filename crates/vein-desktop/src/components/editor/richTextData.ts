export const RICH_TEXT_COLORS = [
  "#17181a", "#3f464f", "#59616c", "#737d89", "#98a0a8", "#c4c9d0", "#e1e5e9", "#feffff",
  "#7f1d1d", "#b91c1c", "#dc2626", "#c2410c", "#ea580c", "#d97706", "#b45309", "#a16207",
  "#166534", "#15803d", "#0f766e", "#0d9488", "#0e7490", "#0369a1", "#075985", "#1e40af",
  "#1d4ed8", "#4338ca", "#4f46e5", "#6d28d9", "#7c3aed", "#a21caf", "#be185d", "#9d174d",
] as const;

export const RICH_BACKGROUND_COLORS = [
  "#f8fafc", "#e2e8f0", "#cbd5e1", "#f1f5f9", "#e7e5e4", "#d6d3d1", "#f5f3ef", "#e7e2d8",
  "#fee2e2", "#ffedd5", "#fef3c7", "#fef9c3", "#dcfce7", "#d1fae5", "#ccfbf1", "#cffafe",
  "#dbeafe", "#e0e7ff", "#ede9fe", "#f3e8ff", "#fae8ff", "#fce7f3", "#ffe4e6", "#ffedd5",
  "#fecaca", "#fed7aa", "#fde68a", "#bbf7d0", "#a7f3d0", "#99f6e4", "#a5f3fc", "#bfdbfe",
  "#fca5a5", "#fdba74", "#fcd34d", "#86efac", "#6ee7b7", "#5eead4", "#67e8f9", "#93c5fd",
] as const;

export const RICH_LINE_HEIGHTS: readonly { value: number | null; label: string }[] = [
  { value: null, label: "默认" },
  { value: 1, label: "1.0" },
  { value: 1.15, label: "1.15" },
  { value: 1.5, label: "1.5" },
  { value: 1.75, label: "1.75" },
  { value: 2, label: "2.0" },
  { value: 2.5, label: "2.5" },
  { value: 3, label: "3.0" },
];

export const RICH_LIST_CARDS: readonly {
  style: "classic" | "chinese" | "outline";
  label: string;
  rows: readonly [string, "top" | "one" | "two", number][];
}[] = [
  {
    style: "classic",
    label: "数字编号",
    rows: [["1.", "top", 74], ["a.", "one", 62], ["b.", "one", 68], ["i.", "two", 46], ["2.", "top", 66]],
  },
  {
    style: "chinese",
    label: "中文编号",
    rows: [["一、", "top", 70], ["（一）", "one", 58], ["（二）", "one", 66], ["1.", "two", 48], ["二、", "top", 64]],
  },
  {
    style: "outline",
    label: "多级大纲",
    rows: [["1.", "top", 70], ["1.1", "one", 58], ["1.2", "one", 58], ["1.2.1", "two", 38], ["2.", "top", 64]],
  },
];

export function richHexToRgb(value: string): [number, number, number] {
  const clean = value.replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16) || 0,
    Number.parseInt(clean.slice(2, 4), 16) || 0,
    Number.parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

export function richColorIsLight(value: string): boolean {
  const [red, green, blue] = richHexToRgb(value);
  return (0.299 * red + 0.587 * green + 0.114 * blue) / 255 > 0.62;
}
