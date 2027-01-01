import { useEffect, useRef, useState, type FormEvent } from "react";
import { Icon } from "./Icon";
import { FOLDER_NAME_MAX_CHARS, folderCreateErrorText, folderNameProblem } from "../lib/folders";
import { t } from "../i18n";

interface FolderCreateModalProps {
  /** Visible folder labels plus the built-in labels; duplicates are rejected. */
  existingLabels: readonly string[];
  onClose: () => void;
  /** Resolves after the folder exists in state/backend; reject to keep the dialog open. */
  onCreate: (name: string) => Promise<void>;
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * "新建文件夹" dialog: folder names are library groupings only, never disk
 * directories. Validation mirrors the core write-side rules so the user sees
 * syntax and duplicate problems under the input before submitting.
 */
export function FolderCreateModal({ existingLabels, onClose, onCreate }: FolderCreateModalProps) {
  const [name, setName] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const busyRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  busyRef.current = busy;

  const trimmed = name.trim();
  const problem = folderNameProblem(name, existingLabels);
  const error = problem || submitError;
  const canSubmit = trimmed.length > 0 && !problem && !busy;

  useEffect(() => {
    const active = document.activeElement;
    // Programmatic opens (or a click that did not move focus) leave <body> as
    // the active element; in that case restore to the sidebar trigger below.
    const previousFocus =
      active instanceof HTMLElement && active !== document.body && active !== document.documentElement
        ? active
        : null;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])"),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === dialog)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
      const fallback = document.getElementById("workspaceNewFolderBtn");
      const restore = previousFocus?.isConnected ? previousFocus : fallback;
      restore?.focus({ preventScroll: true });
    };
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busyRef.current || trimmed.length === 0 || problem) return;
    busyRef.current = true;
    setBusy(true);
    setSubmitError("");
    try {
      await onCreate(trimmed);
      busyRef.current = false;
      setBusy(false);
      onCloseRef.current();
    } catch (caught) {
      busyRef.current = false;
      setBusy(false);
      setSubmitError(folderCreateErrorText(errorText(caught), trimmed));
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  return (
    <div
      className="app-modal-backdrop"
      id="newFolderModal"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busyRef.current) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="app-modal folder-create-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="newFolderTitle"
        aria-describedby="newFolderDesc"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="folder-create-head">
          <span className="folder-create-icon" aria-hidden="true">
            <Icon name="ic-tabler-folder-plus" />
          </span>
          <h1 className="folder-create-title" id="newFolderTitle">{t("新建文件夹")}</h1>
          <button
            className="modal-close-btn"
            type="button"
            aria-label={t("关闭新建文件夹")}
            title={t("关闭 (Esc)")}
            disabled={busy}
            onClick={onClose}
          >
            <Icon name="ic-tabler-x-outline" />
          </button>
        </header>
        <form className="folder-create-form" id="newFolderForm" noValidate onSubmit={submit}>
          <label className="info-field folder-create-field" htmlFor="newFolderName">
            <span className="info-field-label">{t("文件夹名称")}</span>
            <input
              ref={inputRef}
              id="newFolderName"
              name="folderName"
              type="text"
              maxLength={FOLDER_NAME_MAX_CHARS}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("例如：读书笔记")}
              aria-describedby="newFolderDesc newFolderError"
              aria-invalid={error ? true : undefined}
              value={name}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value);
                setSubmitError("");
              }}
            />
          </label>
          <p className="folder-create-desc" id="newFolderDesc">
            {t("仅用于书库分组，不会在磁盘创建目录；")}
            <br />
            {t("最多 {max} 个字符，不能包含", { max: FOLDER_NAME_MAX_CHARS })}{" "}
            <code className="inline-code">/</code> {t("或")}{" "}
            <code className="inline-code">{"\\"}</code>{t("。")}
          </p>
          <p className="folder-create-error" id="newFolderError" role="alert" hidden={!error}>{error}</p>
          <div className="folder-create-actions">
            <button
              className="page-action"
              id="newFolderCancel"
              type="button"
              disabled={busy}
              onClick={onClose}
            >
              {t("取消")}
            </button>
            <button
              className={`page-action is-primary${busy ? " is-busy" : ""}`}
              id="newFolderConfirm"
              type="submit"
              disabled={!canSubmit}
              aria-busy={busy}
            >
              <span>{busy ? t("正在创建…") : t("创建文件夹")}</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
