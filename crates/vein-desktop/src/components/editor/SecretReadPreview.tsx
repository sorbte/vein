import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../Icon";
import { usePopupPlacement, type PopupPosition } from "../usePopupPlacement";
import { writeClipboard } from "../../editor/markdown";
import { decryptSecret, type SecretBlockWire } from "../../lib/secrets";
import { secretErrorMessage } from "../../editor/secretMarkdown";

interface SecretReadPreviewProps {
  position: PopupPosition;
  block: SecretBlockWire;
  onPointerEnter: () => void;
  onPointerLeave: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

/**
 * Read-mode hover card for an inline encrypted field. The plaintext is decrypted
 * on demand and exists only in this component's local state; closing the card
 * unmounts it. The copy icon writes that plaintext to the clipboard and reports
 * its own success/failure without touching the note.
 */
export function SecretReadPreview({
  position,
  block,
  onPointerEnter,
  onPointerLeave,
}: SecretReadPreviewProps) {
  const { ref, style } = usePopupPlacement<HTMLDivElement>(position);
  const mountedRef = useRef(true);
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [copyError, setCopyError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    setValue("");
    setLoading(true);
    setLoadError("");
    setCopyError("");
    setCopied(false);
    decryptSecret(block)
      .then((plaintext) => {
        if (!active) return;
        setValue(plaintext);
        setLoading(false);
      })
      .catch((caught) => {
        if (!active) return;
        setLoadError(`无法解密：${secretErrorMessage(caught)}`);
        setLoading(false);
      });
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, [block]);

  const copyValue = async () => {
    if (loading || loadError || !value) return;
    setCopyError("");
    const ok = await writeClipboard(value);
    if (!mountedRef.current) return;
    if (ok) {
      setCopied(true);
    } else {
      setCopyError("复制失败：无法访问剪贴板");
    }
  };

  return createPortal(
    <div
      className="popover secret-popover secret-read-popover"
      id="secretReadPopover"
      role="dialog"
      aria-labelledby="secretReadTitle"
      ref={ref}
      style={style}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="secret-read-head">
        <strong className="secret-read-title" id="secretReadTitle">
          加密内容
        </strong>
        <button
          className="secret-read-copy"
          id="secretReadCopy"
          type="button"
          aria-label={copied ? "已复制加密明文" : "复制明文"}
          title={copied ? "已复制" : "复制明文"}
          disabled={loading || Boolean(loadError) || !value}
          onClick={() => void copyValue()}
        >
          <Icon name={copied ? "ic-tabler-check-outline" : "ic-tabler-copy-outline"} />
          <span className="secret-read-copy-label" id="secretReadCopyLabel" hidden={!copied}>
            {copied ? "已复制" : ""}
          </span>
        </button>
      </div>
      <div className="secret-read-text" id="secretReadText">
        {loading ? (
          <span className="secret-read-status" role="status" aria-live="polite">
            正在解密…
          </span>
        ) : loadError ? (
          <span className="secret-read-error" role="alert">
            {loadError}
          </span>
        ) : (
          value
        )}
      </div>
      {copyError ? (
        <p className="secret-pop-error" role="alert">
          {copyError}
        </p>
      ) : null}
    </div>,
    document.body,
  );
}
