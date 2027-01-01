import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import {
  POPUP_CLOSED,
  placePopup,
  rectAnchor,
  usePopupPlacement,
  type PopupPosition,
} from "./usePopupPlacement";
import { addDaysIso, localIsoDate, parseIsoDate } from "../types/documents";
import { useI18n } from "../i18n";

interface PickerFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  invalid?: boolean;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
}

function usePopoverLifecycle(
  open: boolean,
  onClose: (restoreFocus?: boolean) => void,
  inputRef: React.RefObject<HTMLInputElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(".date-time-pop")) return;
      onClose(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      }
    };
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", pointer);
      document.removeEventListener("keydown", key, true);
    };
  }, [open, onClose]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onViewportChange = () => onCloseRef.current(false);
    window.addEventListener("resize", onViewportChange);
    return () => window.removeEventListener("resize", onViewportChange);
  }, [open, inputRef]);
}

function anchorPosition(input: HTMLInputElement | null, width: number, height: number): PopupPosition {
  return input ? placePopup(rectAnchor(input.getBoundingClientRect()), width, height) : POPUP_CLOSED;
}

interface CalendarProps {
  value: string;
  onChange: (iso: string) => void;
  onClose: (restoreFocus?: boolean) => void;
  min?: string;
  max?: string;
  style?: CSSProperties;
  popoverRef?: RefObject<HTMLDivElement | null>;
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const WEEKDAY_FULL = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"];

export function DatePopover({ value, onChange, onClose, min, max, style, popoverRef }: CalendarProps) {
  const { t } = useI18n();
  const todayIso = localIsoDate();
  const initial = parseIsoDate(value) ? value : todayIso;
  const [viewYear, setViewYear] = useState(Number(initial.slice(0, 4)));
  const [viewMonth, setViewMonth] = useState(Number(initial.slice(5, 7)) - 1);
  const [focusDate, setFocusDate] = useState(initial);
  const gridRef = useRef<HTMLDivElement>(null);
  const cells = useMemo(() => {
    const first = new Date(viewYear, viewMonth, 1);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(viewYear, viewMonth, 1 - offset);
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
      const iso = localIsoDate(date);
      return {
        iso,
        day: date.getDate(),
        outside: date.getMonth() !== viewMonth,
        disabled: (Boolean(min) && iso < min!) || (Boolean(max) && iso > max!),
        today: iso === todayIso,
      };
    });
  }, [viewYear, viewMonth, min, max, todayIso]);
  const canMove = (delta: number) => {
    const monthDate = new Date(viewYear, viewMonth + delta, 1);
    const last = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0);
    const monthStart = localIsoDate(monthDate);
    const monthEnd = localIsoDate(last);
    if (max && monthStart > max) return false;
    if (min && monthEnd < min) return false;
    return true;
  };
  const moveMonth = (delta: number) => {
    if (!canMove(delta)) return;
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };
  const choose = (iso: string) => {
    onChange(iso);
    onClose(true);
  };
  const moveFocus = (deltaDays: number) => {
    let next = addDaysIso(deltaDays, new Date(`${focusDate}T12:00:00`));
    for (let tries = 0; tries < 400; tries += 1) {
      if ((!min || next >= min) && (!max || next <= max)) break;
      next = addDaysIso(deltaDays, new Date(`${next}T12:00:00`));
    }
    if ((min && next < min) || (max && next > max)) return;
    const date = new Date(`${next}T12:00:00`);
    setFocusDate(next);
    setViewYear(date.getFullYear());
    setViewMonth(date.getMonth());
  };
  useEffect(() => {
    gridRef.current?.querySelector<HTMLButtonElement>("button[tabindex='0']")?.focus({ preventScroll: true });
  }, [value]);
  const handleGridKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const deltas: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key in deltas) {
      event.preventDefault();
      moveFocus(deltas[event.key]);
    }
  };
  const monthLabel = t(`${viewMonth + 1} 月`);
  const title = t("{year} 年 {month}", { year: viewYear, month: monthLabel });
  return createPortal(
    <div className="popover date-time-pop is-date" role="dialog" aria-label={t("选择日期")} ref={popoverRef} style={style}>
      <div className="dt-head">
        <button className="dt-nav" type="button" aria-label={t("上个月")} disabled={!canMove(-1)} onClick={() => moveMonth(-1)}>
          <Icon name="ic-tabler-chevron-left-outline" />
        </button>
        <span className="dt-title" role="status" aria-live="polite">{title}</span>
        <button className="dt-nav" type="button" aria-label={t("下个月")} disabled={!canMove(1)} onClick={() => moveMonth(1)}>
          <Icon name="ic-tabler-chevron-right-outline" />
        </button>
      </div>
      <div className="dt-weekdays" aria-hidden="true">{WEEKDAYS.map((day) => <span key={day}>{t(day)}</span>)}</div>
      <div className="dt-grid" ref={gridRef} role="group" aria-label={t("{title}日期", { title })} onKeyDown={handleGridKey}>
        {cells.map((cell) => (
          <button
            key={cell.iso}
            type="button"
            className={`dt-day${cell.outside ? " is-outside" : ""}${cell.today ? " is-today" : ""}${cell.iso === value ? " is-selected" : ""}`}
            tabIndex={cell.iso === focusDate && !cell.disabled ? 0 : -1}
            aria-pressed={cell.iso === value}
            aria-current={cell.today ? "date" : undefined}
            aria-label={t("{year}年{month}月{day}日 {weekday}", {
              year: Number(cell.iso.slice(0, 4)),
              month: Number(cell.iso.slice(5, 7)),
              day: cell.day,
              weekday: t(WEEKDAY_FULL[(new Date(`${cell.iso}T12:00:00`).getDay() + 6) % 7]),
            })}
            disabled={cell.disabled}
            onFocus={() => setFocusDate(cell.iso)}
            onClick={() => choose(cell.iso)}
          >
            {cell.day}
          </button>
        ))}
      </div>
      <div className="dt-foot">
        <button className="dt-link" type="button" disabled={!value} onClick={() => { onChange(""); onClose(true); }}>{t("清除")}</button>
        <button className="dt-link" type="button" disabled={(Boolean(min) && todayIso < min!) || (Boolean(max) && todayIso > max!)} onClick={() => choose(todayIso)}>{t("今天")}</button>
      </div>
    </div>,
    document.body,
  );
}

interface TimeProps {
  value: string;
  defaultValue?: string;
  onChange: (value: string) => void;
  onClose: (restoreFocus?: boolean) => void;
  style?: CSSProperties;
  popoverRef?: RefObject<HTMLDivElement | null>;
}

const pad2 = (value: number) => String(value).padStart(2, "0");
const parseTime = (value: string): { hour: number; minute: number } | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? { hour, minute } : null;
};

export function TimePopover({ value, defaultValue = "", onChange, onClose, style, popoverRef }: TimeProps) {
  const { t } = useI18n();
  const current = parseTime(value);
  const now = new Date();
  const [hour, setHour] = useState(current?.hour ?? now.getHours());
  const [minute, setMinute] = useState(current?.minute ?? now.getMinutes());
  const [readout, setReadout] = useState(`${pad2(current?.hour ?? now.getHours())}:${pad2(current?.minute ?? now.getMinutes())}`);
  const hoursRef = useRef<HTMLDivElement>(null);
  const minutesRef = useRef<HTMLDivElement>(null);
  const focusSelected = () => {
    window.requestAnimationFrame(() => {
      for (const [column, selected, kind] of [
        [hoursRef.current, hour, "hour"],
        [minutesRef.current, minute, "minute"],
      ] as const) {
        if (!column) continue;
        const target = column.querySelector<HTMLElement>(`[data-dt-value="${selected}"]`);
        if (target) column.scrollTop = Math.max(0, target.offsetTop - column.clientHeight / 2 + target.offsetHeight / 2);
        const button = kind === "hour"
          ? column.querySelector<HTMLElement>(`[data-dt-value="${selected}"]`)
          : null;
        if (button) button.tabIndex = 0;
      }
    });
  };
  useEffect(() => {
    focusSelected();
    hoursRef.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus({ preventScroll: true });
    const onScroll = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest(".date-time-pop")) onClose(false);
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, []);
  const commit = (nextHour: number, nextMinute: number) => {
    setHour(nextHour);
    setMinute(nextMinute);
    const next = `${pad2(nextHour)}:${pad2(nextMinute)}`;
    setReadout(next);
    onChange(next);
  };
  const columnKey = (event: ReactKeyboardEvent<HTMLButtonElement>, column: "hour" | "minute", valueNumber: number) => {
    const max = column === "hour" ? 23 : 59;
    let next = valueNumber;
    if (event.key === "ArrowDown") next = Math.min(max, valueNumber + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, valueNumber - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = max;
    else return;
    event.preventDefault();
    const nextHour = column === "hour" ? next : hour;
    const nextMinute = column === "minute" ? next : minute;
    commit(nextHour, nextMinute);
    focusSelected();
  };
  const renderColumn = (column: "hour" | "minute") => {
    const selected = column === "hour" ? hour : minute;
    const max = column === "hour" ? 24 : 60;
    return Array.from({ length: max }, (_, valueNumber) => (
      <button
        key={valueNumber}
        className="dt-time-option"
        type="button"
        role="option"
        data-dt-col={column}
        data-dt-value={valueNumber}
        aria-selected={valueNumber === selected}
        tabIndex={valueNumber === selected ? 0 : -1}
        onClick={() => {
          commit(column === "hour" ? valueNumber : hour, column === "minute" ? valueNumber : minute);
          focusSelected();
        }}
        onKeyDown={(event) => columnKey(event, column, valueNumber)}
      >
        {pad2(valueNumber)}
      </button>
    ));
  };
  const resetValue = parseTime(defaultValue);
  const isDefault = !defaultValue || value.trim() === defaultValue;
  const setNow = () => {
    const date = new Date();
    commit(date.getHours(), date.getMinutes());
    focusSelected();
  };
  return createPortal(
    <div className="popover date-time-pop is-time" role="dialog" aria-label={t("选择时间")} ref={popoverRef} style={style}>
      <div className="dt-head dt-time-head">
        <div className="dt-time-meta">
          <span className="dt-time-title">
            <Icon name="ic-tabler-clock-outline" />
            <span>{t("选择时间")}</span>
          </span>
          <span className="dt-time-hint">{t("24 小时制")}</span>
        </div>
        <span className="dt-time-readout" aria-live="polite">{readout}</span>
      </div>
      <div className="dt-time-units" aria-hidden="true"><span>{t("小时")}</span><span>{t("分钟")}</span></div>
      <div className="dt-time-columns">
        <span className="dt-time-lens" aria-hidden="true" />
        <div className="dt-time-col" ref={hoursRef} role="listbox" aria-label={t("小时")}>{renderColumn("hour")}</div>
        <div className="dt-time-col" ref={minutesRef} role="listbox" aria-label={t("分钟")}>{renderColumn("minute")}</div>
      </div>
      <div className="dt-foot">
        <button
          className="dt-link"
          type="button"
          disabled={isDefault}
          onClick={() => {
            if (resetValue) commit(resetValue.hour, resetValue.minute);
            else onChange("");
            window.requestAnimationFrame(focusSelected);
          }}
        >
          {t("重置")}
        </button>
        <button className="dt-link" type="button" onClick={setNow}>{t("现在")}</button>
        <button className="page-action is-primary dt-done" type="button" onClick={() => onClose(true)}>{t("完成")}</button>
      </div>
    </div>,
    document.body,
  );
}

export function DateInput({ id, value, onChange, placeholder, min, max, disabled, required, invalid, ariaLabel, ariaDescribedBy, className, inputRef: providedRef }: PickerFieldProps) {
  const { t } = useI18n();
  const placeholderText = placeholder ?? t("选择日期");
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<PopupPosition>(POPUP_CLOSED);
  const fallbackRef = useRef<HTMLInputElement>(null);
  const inputRef = providedRef ?? fallbackRef;
  const { ref: popoverRef, style: popoverStyle } = usePopupPlacement<HTMLDivElement>(open ? position : POPUP_CLOSED);
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  };
  usePopoverLifecycle(open, close, inputRef);
  const show = () => {
    if (disabled) return;
    setPosition(anchorPosition(inputRef.current, 304, 314));
    setOpen(true);
  };
  return (
    <span className={`date-time-control${className ? ` ${className}` : ""}`}>
      <input
        ref={inputRef}
        id={id}
        className="date-time-input"
        type="text"
        inputMode="none"
        readOnly
        value={value}
        placeholder={placeholderText}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-invalid={invalid}
        aria-required={required}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
            event.preventDefault();
            if (open) close(false);
            else show();
          }
        }}
      />
      <Icon name="ic-tabler-calendar-outline" className="icon date-time-icon" />
      {open ? (
        <DatePopover
          value={value}
          onChange={onChange}
          onClose={close}
          min={min}
          max={max}
          popoverRef={popoverRef}
          style={popoverStyle}
        />
      ) : null}
    </span>
  );
}

export function TimeInput({ id, value, onChange, placeholder, defaultValue = "", disabled, required, invalid, ariaLabel, ariaDescribedBy, className }: PickerFieldProps & { defaultValue?: string }) {
  const { t } = useI18n();
  const placeholderText = placeholder ?? t("选择时间");
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<PopupPosition>(POPUP_CLOSED);
  const inputRef = useRef<HTMLInputElement>(null);
  const { ref: popoverRef, style: popoverStyle } = usePopupPlacement<HTMLDivElement>(open ? position : POPUP_CLOSED);
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  };
  usePopoverLifecycle(open, close, inputRef);
  const show = () => {
    if (disabled) return;
    setPosition(anchorPosition(inputRef.current, 288, 307));
    setOpen(true);
  };
  return (
    <span className={`date-time-control${className ? ` ${className}` : ""}`}>
      <input
        ref={inputRef}
        id={id}
        className="date-time-input"
        type="text"
        inputMode="none"
        readOnly
        value={value}
        placeholder={placeholderText}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-invalid={invalid}
        aria-required={required}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
            event.preventDefault();
            if (open) close(false);
            else show();
          }
        }}
      />
      <Icon name="ic-tabler-clock-outline" className="icon date-time-icon" />
      {open ? (
        <TimePopover
          value={value}
          defaultValue={defaultValue}
          onChange={onChange}
          onClose={close}
          popoverRef={popoverRef}
          style={popoverStyle}
        />
      ) : null}
    </span>
  );
}
