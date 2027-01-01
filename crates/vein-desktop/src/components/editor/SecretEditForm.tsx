import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "../Icon";
import { usePopupPlacement, type PopupPosition } from "../usePopupPlacement";
import { isComposingKeyboardEvent } from "../../editor/dom";
import { writeClipboard } from "../../editor/markdown";
import {
  secretErrorMessage,
  type SecretTokenPayload,
} from "../../editor/secretMarkdown";
import { decryptSecret } from "../../lib/secrets";
import { useI18n } from "../../i18n";

interface SecretEditFormProps {
  position: PopupPosition;
  block: SecretTokenPayload;
  /** Re-encrypts the value and updates the field; throws a user-facing message. */
  onSave: (plaintext: string) => Promise<void>;
  onClose: (restoreFocus: boolean) => void;
  /** Keeps the popup open while the re-encryption request is in flight. */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * Anchored edit / copy popup. The plaintext lives only in this form state and
 * is never written into the Markdown; saving hands it back to the parent,
 * which calls `updateSecret` and swaps the ciphertext payload in place.
 */
export function SecretEditForm({
  position,
  block,
  onSave,
  onClose,
  onBusyChange,
}: SecretEditFormProps) {
  const { t } = useI18n();
  const { ref: formRef, style } = usePopupPlacement<HTMLDivElement>(position);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    setLoading(true);
    setLoadError("");
    setSaveError("");
    setCopied(false);
    decryptSecret(block)
      .then((plaintext) => {
        if (!active) return;
        setValue(plaintext);
        setLoading(false);
      })
      .catch((caught) => {
        if (!active) return;
        setLoadError(t("无法解密：{error}", { error: secretErrorMessage(caught) }));
        setLoading(false);
      });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [block]);

  useEffect(() => {
    if (loading || loadError) return;
    const frame = window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus({ preventScroll: true });
      const end = textarea.value.length;
      try {
        textarea.setSelectionRange(end, end);
      } catch {
        // Selection APIs are unavailable on some embedded webviews.
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loading, loadError]);

  const error = loadError || saveError;
  const locked = loading || Boolean(loadError) || saving;

  const copyValue = async () => {
    if (locked) return;
    setSaveError("");
    const ok = await writeClipboard(value);
    if (!mountedRef.current) return;
    if (ok) {
      setCopied(true);
    } else {
      setSaveError(t("复制失败：无法访问剪贴板"));
    }
  };

  const save = async () => {
    if (locked) return;
    setSaveError("");
    setSaving(true);
    onBusyChange?.(true);
    try {
      await onSave(value);
      if (mountedRef.current) {
        setSaving(false);
        onBusyChange?.(false);
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      setSaving(false);
      onBusyChange?.(false);
      setSaveError(t("保存失败：{error}", { error: secretErrorMessage(caught) }));
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isComposingKeyboardEvent(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!saving) onClose(true);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
  };

  return createPortal(
    <div
      className="popover secret-popover secret-edit-popover"
      id="secretEditPopover"
      role="dialog"
      aria-labelledby="secretEditTitle"
      data-secret-edit-scope
      ref={formRef}
      style={style}
      aria-busy={loading || undefined}
      onKeyDown={handleKeyDown}
    >
      <div className="secret-pop-head">
        <strong className="secret-pop-title" id="secretEditTitle">
          {t("编辑加密内容")}
        </strong>
      </div>
      <p className="secret-pop-status" role="status" aria-live="polite" hidden={!loading}>
        {t("正在解密…")}
      </p>
      <textarea
        className="secret-pop-textarea"
        id="secretEditPlaintext"
        ref={textareaRef}
        aria-label={t("加密内容")}
        placeholder={loading ? t("正在解密…") : t("输入要加密保存的内容…")}
        spellCheck={false}
        value={value}
        disabled={locked}
        aria-invalid={error ? true : undefined}
        aria-describedby="secretEditError"
        onChange={(event) => {
          setValue(event.target.value);
          setCopied(false);
          if (saveError) setSaveError("");
        }}
      />
      <p
        className="secret-pop-error"
        id="secretEditError"
        role="alert"
        hidden={!error}
      >
        {error}
      </p>
      <div className="secret-pop-actions">
        <button
          className="page-action secret-pop-copy"
          id="secretEditCopy"
          type="button"
          aria-label={copied ? t("已复制加密内容") : t("复制加密内容")}
          title={copied ? t("已复制") : t("复制加密内容")}
          disabled={locked}
          onClick={() => void copyValue()}
        >
          <Icon name={copied ? "ic-tabler-check-outline" : "ic-tabler-copy-outline"} />
          <span aria-live="polite">{copied ? t("已复制") : t("复制")}</span>
        </button>
        <button
          className="page-action"
          id="secretEditCancel"
          type="button"
          disabled={saving}
          onClick={() => onClose(true)}
        >
          {t("取消")}
        </button>
        <button
          className="page-action is-primary"
          id="secretEditSave"
          type="button"
          disabled={locked}
          onClick={() => void save()}
        >
          {saving ? t("保存中…") : t("保存")}
        </button>
      </div>
    </div>,
    document.body,
  );
}
