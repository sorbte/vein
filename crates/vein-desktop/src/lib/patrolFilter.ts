import type { ReviewCategory } from "../components/Dialogs";

export interface PatrolFilterPlan {
  category: ReviewCategory | null;
  toast: string;
}

/**
 * Translate the notification target chosen by the runtime into the matching
 * library filter. Broken-link patrol findings must land on 断链/引用 rather
 * than the broader 仅显示评审 view, which can otherwise look unchanged.
 */
export function patrolFilterPlan(target: string | null | undefined): PatrolFilterPlan {
  switch (target) {
    case "patrol:review":
    case "review_due":
      return { category: "due", toast: "已在书库中筛选待复核笔记" };
    case "patrol:expired":
    case "expired":
      return { category: "expired", toast: "已在书库中筛选已过期笔记" };
    case "patrol:link":
    case "broken_link":
      return { category: "link", toast: "已在书库中筛选断链/引用笔记" };
    default:
      // Index-health and other runtime findings have no review subcategory;
      // fall back to the complete review view instead of leaving the tree flat.
      return { category: null, toast: "已在书库中筛选评审相关笔记" };
  }
}
