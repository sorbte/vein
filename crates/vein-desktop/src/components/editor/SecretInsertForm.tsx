import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { usePopupPlacement, type PopupPosition } from "../usePopupPlacement";
import { isComposingKeyboardEvent } from "../../editor/dom";
import {
  cleanSecretLabelText,
  SECRET_LABEL_MAX_CHARS,
  secretErrorMessage,
} from "../../editor/secretMarkdown";
import { useI18n } from "../../i18n";

interface SecretInsertFormProps {
  position: PopupPosition;
  initialDisplay: string;
  /** Creates the secret and inserts the field; throws a user-facing message. */
  onSubmit: (display: string, secret: string) => Promise<void>;
  onClose: (restoreFocus: boolean) => void;
  /** Mirrors the display field into the live draft placeholder. */
  onDisplayChange?: (display: string) => void;
  /** Lets the parent avoid dismissing the popup while encryption is running. */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * Anchored insert popup for an inline encrypted field. The parent owns the
 * saved range and the Tauri call; this form only collects and validates the
 * display text and secret, and reports failures inline.
 */
export function SecretInsertForm({
  position,
  initialDisplay,
  onSubmit,
  onClose,
  onDisplayChange,
  onBusyChange,
}: SecretInsertFormProps) {
  const { t } = useI18n();
  const { ref: formRef, style } = usePopupPlacement<HTMLDivElement>(position);
  const displayRef = useRef<HTMLInputElement>(null);
  const secretRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  const [display, setDisplay] = useState(initialDisplay);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      const input = displayRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      if (initialDisplay) input.select();
    });
    return () => {
      mountedRef.current = false;
      window.cancelAnimationFrame(frame);
    };
  }, [initialDisplay]);

  const submit = async () => {
    if (submitting) return;
    // Empty display text is a valid encrypted field (the clickable placeholder
    // area and ciphertext reference are preserved). Only the content that is
    // actually encrypted must be present.
    const cleaned = cleanSecretLabelText(display);
    // Validate the un-trimmed code-point count against the same 160-character
    // contract as the keystore/MCP; empty remains valid.
    if (Array.from(cleaned).length > SECRET_LABEL_MAX_CHARS) {
      setError(t("显示文本最多 {count} 个字符", { count: SECRET_LABEL_MAX_CHARS }));
      displayRef.current?.focus({ preventScroll: true });
      return;
    }
    const label = cleaned.trim();
    if (!secret) {
      setError(t("请输入要加密保存的内容"));
      secretRef.current?.focus({ preventScroll: true });
      return;
    }
    setError("");
    setSubmitting(true);
    onBusyChange?.(true);
    try {
      await onSubmit(label, secret);
      if (mountedRef.current) {
        setSubmitting(false);
        onBusyChange?.(false);
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      setSubmitting(false);
      onBusyChange?.(false);
      setError(t("加密失败：{error}", { error: secretErrorMessage(caught) }));
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isComposingKeyboardEvent(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!submitting) onClose(true);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void submit();
      return;
    }
    if (event.key === "Enter" && event.target === displayRef.current) {
      // The single-line display field moves to the secret body instead of
      // submitting before the user has entered anything to encrypt.
      event.preventDefault();
      event.stopPropagation();
      secretRef.current?.focus({ preventScroll: true });
    }
  };

  return createPortal(
    <div
      className="popover secret-popover secret-insert-popover"
      id="secretInsertPopover"
      role="dialog"
      aria-labelledby="secretInsertTitle"
      data-secret-insert-scope
      ref={formRef}
      style={style}
      onKeyDown={handleKeyDown}
    >
      <div className="secret-pop-head">
        <strong className="secret-pop-title" id="secretInsertTitle">
          {t("插入加密内容")}
        </strong>
        <p className="secret-pop-hint" id="secretInsertHint">
          {t("选中文字会成为显示文本；未选中时可自定义显示文本。")}
        </p>
      </div>
      <label className="secret-pop-field" htmlFor="secretInsertDisplay">
        <span className="secret-pop-label">{t("显示文本")}</span>
        <input
          className="secret-pop-input"
          id="secretInsertDisplay"
          ref={displayRef}
          type="text"
          placeholder={t("输入自定义显示文本…")}
          autoComplete="off"
          spellCheck={false}
          value={display}
          maxLength={SECRET_LABEL_MAX_CHARS}
          aria-invalid={error ? true : undefined}
          aria-describedby="secretInsertHint secretInsertError"
          onChange={(event) => {
            const next = event.target.value;
            setDisplay(next);
            onDisplayChange?.(next);
            if (error) setError("");
          }}
        />
      </label>
      <label className="secret-pop-field" htmlFor="secretInsertPlaintext">
        <span className="secret-pop-label">{t("加密内容")}</span>
        <textarea
          className="secret-pop-textarea"
          id="secretInsertPlaintext"
          ref={secretRef}
          placeholder={t("输入要加密保存的内容…")}
          spellCheck={false}
          value={secret}
          disabled={submitting}
          aria-invalid={error ? true : undefined}
          aria-describedby="secretInsertHint secretInsertError"
          onChange={(event) => {
            setSecret(event.target.value);
            if (error) setError("");
          }}
        />
      </label>
      <p
        className="secret-pop-error"
        id="secretInsertError"
        role="alert"
        hidden={!error}
      >
        {error}
      </p>
      <div className="secret-pop-actions">
        <button
          className="page-action"
          id="secretInsertCancel"
          type="button"
          disabled={submitting}
          onClick={() => onClose(true)}
        >
          {t("取消")}
        </button>
        <button
          className="page-action is-primary"
          id="secretInsertConfirm"
          type="button"
          disabled={submitting}
          onClick={() => void submit()}
        >
          {submitting ? t("加密中…") : t("加密并插入")}
        </button>
      </div>
    </div>,
    document.body,
  );
}
