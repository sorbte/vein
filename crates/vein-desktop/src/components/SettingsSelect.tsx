import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Icon } from "./Icon";
import {
  POPUP_CLOSED,
  placePopup,
  rectAnchor,
  usePopupPlacement,
  type PopupPosition,
} from "./usePopupPlacement";
import { t, useI18n } from "../i18n";

export interface SettingsSelectOption {
  value: string;
  label: string;
  hint?: string;
}

interface SettingsSelectProps {
  id: string;
  labelId: string;
  options: SettingsSelectOption[];
  /** Single: the current value. Multiple: the list of selected values. */
  value: string | string[];
  /** Single: the newly chosen value. Multiple: the option to toggle. */
  onChange: (value: string) => void;
  multiple?: boolean;
  allLabel?: string;
  emptyLabel?: string;
  /** Values currently awaiting an asynchronous write; only those rows lock. */
  pendingValues?: readonly string[];
  /** Optional summary for multi-select triggers; defaults to a count summary. */
  formatSummary?: (
    selectedOptions: SettingsSelectOption[],
    options: SettingsSelectOption[],
  ) => string;
}

const OPTION_MARQUEE_MIN_REVEAL = 8;
const OPTION_MARQUEE_PX_PER_MS = 0.03;

/**
 * Settings-row combobox matching the design's `.settings-select`: one width
 * for trigger and listbox, optional single check or multi checkbox boxes,
 * selected-value / count summaries, keyboard listbox navigation and a 30px/s
 * hover marquee for overflowing single-line labels.
 */
export function SettingsSelect({
  id,
  labelId,
  options,
  value,
  onChange,
  multiple = false,
  allLabel = "全部",
  emptyLabel = "未选择",
  pendingValues = [],
  formatSummary,
}: SettingsSelectProps) {
  // Subscribe so option labels, hints and summaries follow live language changes.
  useI18n();
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<{ position: PopupPosition; width: number }>({
    position: POPUP_CLOSED,
    width: 200,
  });
  const [marquee, setMarquee] = useState<{ value: string; range: number; duration: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const multipleUserScrollRef = useRef(false);
  const { ref: menuRef, style: menuStyle } = usePopupPlacement<HTMLDivElement>(
    open ? placement.position : POPUP_CLOSED,
  );

  const selectedValues = Array.isArray(value) ? value : [value];
  const currentValue = Array.isArray(value) ? (value[0] ?? "") : value;
  const selectedOption = options.find((option) => option.value === currentValue);
  const selectedCount = options.filter((option) => selectedValues.includes(option.value)).length;
  const selectedOptions = options.filter((option) => selectedValues.includes(option.value));
  const pending = new Set(pendingValues);
  const summary = multiple
    ? formatSummary
      ? formatSummary(selectedOptions, options)
      : options.length === 0 || selectedCount === 0
        ? t(emptyLabel)
        : selectedCount === options.length
          ? t("{all}（{count} 项）", { all: t(allLabel), count: selectedCount })
          : t("已选 {count} 项", { count: selectedCount })
    : selectedOption
      ? t(selectedOption.label)
      : currentValue;
  const viewportMax = typeof window === "undefined" ? 200 : Math.max(200, window.innerWidth - 16);
  // The trigger stays the compact 200px settings control (long summaries use
  // ellipsis + title). Menus with right-hand hints need their own 240px floor
  // so every hint stays readable without widening the trigger.
  const menuMinWidth = options.some((option) => Boolean(option.hint)) ? 240 : 200;
  const menuWidth = Math.min(viewportMax, Math.max(menuMinWidth, placement.width));
  const valueId = id.endsWith("Select") ? `${id.slice(0, -"Select".length)}Value` : `${id}Value`;
  const menuId = `${id}Menu`;

  const show = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(200, rect.width), Math.max(200, window.innerWidth - 16));
    const estimatedHeight = Math.min(320, options.length * 36 + 20);
    // The estimate avoids a jump on first paint; the hook settles to the real menu box.
    setPlacement({
      position: placePopup(rectAnchor(rect), width, estimatedHeight, { gap: 6 }),
      width: rect.width,
    });
    setOpen(true);
  };

  const close = (restoreFocus = false) => {
    setOpen(false);
    setMarquee(null);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (!menu) return;
    const selected =
      menu.querySelector<HTMLElement>('.info-select-option[aria-selected="true"]:not(:disabled)') ??
      menu.querySelector<HTMLElement>(".info-select-option:not(:disabled)");
    selected?.focus({ preventScroll: true });
  }, [menuRef, open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(`[data-settings-select="${id}"]`)) return;
      setOpen(false);
      setMarquee(null);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [id, open]);

  useEffect(() => {
    if (!open) return;
    multipleUserScrollRef.current = false;
    const scroller = rootRef.current?.closest<HTMLElement>(".settings-content");
    const handleScroll = () => {
      // In multi-select mode, layout shifts from a selection (for example an
      // inline status notice appearing above) must not close the checkbox
      // menu. Only a user-initiated wheel/touch scroll dismisses it.
      if (multiple && !multipleUserScrollRef.current) return;
      setOpen(false);
      setMarquee(null);
      triggerRef.current?.focus({ preventScroll: true });
    };
    const markUserScroll = () => {
      multipleUserScrollRef.current = true;
    };
    const handleResize = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(Math.max(200, rect.width), Math.max(200, window.innerWidth - 16));
      const estimatedHeight = Math.min(320, options.length * 36 + 20);
      setPlacement({
        position: placePopup(rectAnchor(rect), width, estimatedHeight, { gap: 6 }),
        width: rect.width,
      });
    };
    scroller?.addEventListener("scroll", handleScroll, { passive: true });
    scroller?.addEventListener("wheel", markUserScroll, { passive: true });
    scroller?.addEventListener("touchmove", markUserScroll, { passive: true });
    window.addEventListener("resize", handleResize);
    return () => {
      scroller?.removeEventListener("scroll", handleScroll);
      scroller?.removeEventListener("wheel", markUserScroll);
      scroller?.removeEventListener("touchmove", markUserScroll);
      window.removeEventListener("resize", handleResize);
    };
  }, [open, options.length, multiple]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(".info-select-option:not(:disabled)"));
    if (!items.length) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches(".info-select-option")) active.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = current < 0 ? 0 : current;
    if (event.key === "ArrowDown") next = (next + 1) % items.length;
    else if (event.key === "ArrowUp") next = (next - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else next = items.length - 1;
    items[next].focus({ preventScroll: true });
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (open) {
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(".info-select-option:not(:disabled)") ?? []);
      const target = event.key === "ArrowDown" ? items[0] : items[items.length - 1];
      target?.focus({ preventScroll: true });
      return;
    }
    show();
  };

  const choose = (option: SettingsSelectOption) => {
    if (multiple) {
      setMarquee(null);
      onChange(option.value);
      return;
    }
    if (option.value !== currentValue) onChange(option.value);
    close(true);
  };

  const handleOptionPointerEnter = (
    event: ReactPointerEvent<HTMLButtonElement>,
    option: SettingsSelectOption,
  ) => {
    if (event.pointerType === "touch") return;
    if (marquee?.value === option.value) return;
    const text = event.currentTarget.querySelector<HTMLElement>(".info-select-option-text");
    if (!text) return;
    const range = text.scrollWidth - text.clientWidth;
    if (range <= OPTION_MARQUEE_MIN_REVEAL) {
      if (marquee) setMarquee(null);
      return;
    }
    setMarquee({
      value: option.value,
      range,
      duration: Math.round(range / OPTION_MARQUEE_PX_PER_MS),
    });
  };

  const handleOptionPointerLeave = (option: SettingsSelectOption) => {
    setMarquee((current) => (current?.value === option.value ? null : current));
  };

  return (
    <div
      className={`info-select settings-select${multiple ? " settings-select-multi" : ""}`}
      ref={rootRef}
      data-settings-select={id}
    >
      <button
        ref={triggerRef}
        className="info-select-trigger"
        id={`${id}Trigger`}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-labelledby={`${labelId} ${valueId}`}
        data-info-select-for={id}
        title={summary}
        onClick={() => (open ? close() : show())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="info-select-value" id={valueId} aria-live={multiple ? "polite" : undefined}>
          {summary}
        </span>
        <Icon name="ic-tabler-chevron-down-outline" className="icon info-select-chevron" />
      </button>
      {multiple ? (
        <select
          id={id}
          className="info-select-native"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          value={selectedValues}
          onChange={() => undefined}
          data-all-label={allLabel}
          data-empty-label={emptyLabel}
        >
          {options.map((option) => (
            <option value={option.value} key={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      ) : (
        <select
          id={id}
          className="info-select-native"
          tabIndex={-1}
          aria-hidden="true"
          value={currentValue}
          onChange={() => undefined}
        >
          {options.map((option) => (
            <option value={option.value} data-hint={option.hint} key={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      )}
      <div
        className={`popover info-select-menu${multiple ? " is-multi" : ""}`}
        id={menuId}
        role="listbox"
        aria-labelledby={`${labelId} ${valueId}`}
        aria-multiselectable={multiple ? true : undefined}
        hidden={!open}
        ref={menuRef}
        style={{ ...menuStyle, width: menuWidth }}
        onKeyDown={handleMenuKeyDown}
      >
        {options.map((option) => {
          const selected = multiple ? selectedValues.includes(option.value) : option.value === currentValue;
          const pendingOption = pending.has(option.value);
          const activeMarquee = marquee?.value === option.value ? marquee : null;
          const textStyle = activeMarquee
            ? ({
                "--note-marquee-range": `${activeMarquee.range}px`,
                "--note-marquee-duration": `${activeMarquee.duration}ms`,
              } as CSSProperties)
            : undefined;
          return (
            <button
              className={`info-select-option${pendingOption ? " is-pending" : ""}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={selected}
              aria-busy={pendingOption || undefined}
              disabled={pendingOption}
              data-info-select-value={option.value}
              key={option.value}
              onClick={() => choose(option)}
              onPointerEnter={(event) => handleOptionPointerEnter(event, option)}
              onPointerLeave={() => handleOptionPointerLeave(option)}
            >
              {multiple ? (
                <span className="info-select-box" aria-hidden="true">
                  <Icon name="ic-tabler-check-outline" />
                </span>
              ) : null}
              <span
                className="info-select-option-text"
                data-marquee={activeMarquee ? "" : undefined}
                style={textStyle}
              >
                <span className="info-select-option-travel">{t(option.label)}</span>
              </span>
              {option.hint ? <span className="info-select-option-hint">{t(option.hint)}</span> : null}
              {!multiple && selected ? (
                <Icon name="ic-tabler-check-outline" className="icon info-select-check" />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
