export type NoteViewKind = "existing" | "new";
export type NoteViewMode = "read" | "edit";

export interface NoteViewDefaults {
  mode: NoteViewMode;
  contextOpen: boolean;
  utilityOpen: boolean;
  utilityRestoreContext: boolean;
}

/**
 * Presentation defaults when a note becomes the active editor note:
 * existing notes open read-only with the right context rail closed; only a
 * newly created note (including a blank new tab) opens in edit mode. The
 * context rail stays closed in both cases until the user opens it.
 */
export function noteViewDefaults(kind: NoteViewKind): NoteViewDefaults {
  return {
    mode: kind === "new" ? "edit" : "read",
    contextOpen: false,
    utilityOpen: false,
    utilityRestoreContext: false,
  };
}
