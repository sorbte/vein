import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { Icon } from "./Icon";
import {
  NOTE_BODY_SIZE_MAX,
  NOTE_BODY_SIZE_MIN,
  type NotePageWidth,
  type NoteParagraphSpacing,
  type NoteStyle,
  type NoteStyleField,
  type NoteStylePatch,
} from "../lib/noteStyle";

interface UtilityPaneProps {
  noteStyle: NoteStyle;
  /** Fields explicitly overridden for this note; only those can follow global again. */
  localOverrides?: NoteStylePatch;
  onChange: (patch: NoteStylePatch) => void;
  onResetField?: (field: NoteStyleField) => void;
  hidden?: boolean;
}

/**
 * 附加功能：仅当前笔记的阅读样式。 Mirrors design/vein-editor #utilityPane:
 * only style controls, no tabs/info/global actions/close button. Global
 * defaults live in Settings → 外观.
 */
export function UtilityPane({
  noteStyle,
  localOverrides,
  onChange,
  onResetField,
  hidden = false,
}: UtilityPaneProps) {
  const canReset = (field: NoteStyleField): boolean =>
    Boolean(onResetField) && localOverrides?.[field] !== undefined;
  const resetField = (field: NoteStyleField): void => {
    if (!onResetField || !canReset(field)) return;
    onResetField(field);
    // The reset button disappears once the field follows global again. Put
    // keyboard focus on the control that now reflects the inherited value.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const focusSelector: Record<NoteStyleField, string> = {
          pageWidth: ".utility-width-options .utility-width-option.is-selected",
          bodySize: "#utilityFontSize",
          paragraphSpacing: "#utilitySpacingControl .segmented-btn.is-selected",
          autospace: "#utilityAutospace",
        };
        document
          .querySelector<HTMLElement>(focusSelector[field])
          ?.focus({ preventScroll: true });
      });
    });
  };
  const followGlobalButton = (field: NoteStyleField, label: string) =>
    canReset(field) ? (
      <button
        className="utility-follow-btn"
        type="button"
        data-follow-global={field}
        aria-label={`${label}：清除单篇设置，跟随全局`}
        title={`清除${label}的单篇设置，重新跟随全局`}
        onClick={() => resetField(field)}
      >
        跟随全局
      </button>
    ) : null;

  const moveChoice = (
    event: KeyboardEvent<HTMLButtonElement>,
    current: string,
    options: readonly string[],
    choose: (next: string) => void,
  ) => {
    const index = options.indexOf(current);
    let nextIndex = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % options.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + options.length) % options.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = options.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const group = event.currentTarget.closest('[role="radiogroup"]');
    const next = options[nextIndex];
    choose(next);
    window.requestAnimationFrame(() => {
      group
        ?.querySelector<HTMLButtonElement>(`[data-utility-choice="${next}"]`)
        ?.focus();
    });
  };

  const widthOptions: readonly NotePageWidth[] = ["standard", "wide"];
  const spacingOptions: readonly NoteParagraphSpacing[] = ["normal", "relaxed"];
  const ticks: ReactNode[] = [];
  for (let i = 0; i < 7; i += 1) ticks.push(<span key={i} />);

  return (
    <div className="rail-card utility-pane" id="utilityPane" hidden={hidden}>
      <header className="utility-head">
        <div className="utility-heading">
          <Icon name="ic-vein-sliders" />
          <h2 className="utility-title">附加功能</h2>
        </div>
      </header>

      <div className="utility-body">
        <section className="utility-panel" id="utilityStyle" aria-label="样式设置">
          <div className="utility-scope">
            <div className="utility-section-top">
              <h3 className="utility-section-title">文档样式</h3>
              <span className="utility-badge">仅当前笔记</span>
            </div>
            <p className="utility-helper">调整只影响这篇笔记的显示，不改动正文。</p>
          </div>

          <div className="utility-field">
            <div className="utility-field-head">
              <span className="utility-label" id="utilityWidthLabel">页面宽度</span>
              {followGlobalButton("pageWidth", "页面宽度")}
            </div>
            <div className="utility-width-options" role="radiogroup" aria-labelledby="utilityWidthLabel">
              {widthOptions.map((mode) => {
                const selected = noteStyle.pageWidth === mode;
                return (
                  <button
                    className={`utility-width-option${selected ? " is-selected" : ""}`}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-width-mode={mode}
                    data-utility-choice={mode}
                    tabIndex={selected ? 0 : -1}
                    title={
                      mode === "standard"
                        ? "标宽：适合长文阅读的行宽"
                        : "超宽：自适应铺满可用纸面宽度"
                    }
                    key={mode}
                    onClick={() => onChange({ pageWidth: mode })}
                    onKeyDown={(event) =>
                      moveChoice(event, noteStyle.pageWidth, widthOptions, (next) =>
                        onChange({ pageWidth: next as NotePageWidth }),
                      )
                    }
                  >
                    <span className="utility-width-art" aria-hidden="true">
                      <span />
                      <span />
                      <span />
                    </span>
                    <span className="utility-width-name">{mode === "standard" ? "标宽" : "超宽"}</span>
                    <span className="utility-width-mark" aria-hidden="true">
                      <Icon name="ic-tabler-check-outline" />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="utility-field">
            <div className="utility-field-head">
              <label className="utility-label" htmlFor="utilityFontSize">正文大小</label>
              {followGlobalButton("bodySize", "正文大小")}
            </div>
            <div className="utility-size-box">
              <div className="utility-range-area">
                <input
                  className="utility-range"
                  id="utilityFontSize"
                  type="range"
                  min={NOTE_BODY_SIZE_MIN}
                  max={NOTE_BODY_SIZE_MAX}
                  step="1"
                  value={noteStyle.bodySize}
                  aria-label="正文字号"
                  aria-valuetext={`${noteStyle.bodySize} 像素`}
                  onChange={(event) => onChange({ bodySize: Number(event.currentTarget.value) })}
                />
                <div className="utility-range-ticks" aria-hidden="true">
                  {ticks}
                </div>
              </div>
              <output className="utility-size-value" id="utilityFontSizeValue" htmlFor="utilityFontSize">
                {noteStyle.bodySize}px
              </output>
            </div>
          </div>

          <div className="utility-field">
            <div className="utility-field-head">
              <span className="utility-label" id="utilitySpacingLabel">段间距</span>
              {followGlobalButton("paragraphSpacing", "段间距")}
            </div>
            <div
              className="segmented utility-spacing-control"
              id="utilitySpacingControl"
              role="radiogroup"
              aria-labelledby="utilitySpacingLabel"
              style={{
                "--segment-count": 2,
                "--segment-index": noteStyle.paragraphSpacing === "relaxed" ? 1 : 0,
              } as CSSProperties}
            >
              <span className="segment-indicator" aria-hidden="true" />
              {spacingOptions.map((spacing) => {
                const selected = noteStyle.paragraphSpacing === spacing;
                return (
                  <button
                    className={`segmented-btn${selected ? " is-selected" : ""}`}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-paragraph-spacing={spacing}
                    data-utility-choice={spacing}
                    tabIndex={selected ? 0 : -1}
                    key={spacing}
                    onClick={() => onChange({ paragraphSpacing: spacing })}
                    onKeyDown={(event) =>
                      moveChoice(event, noteStyle.paragraphSpacing, spacingOptions, (next) =>
                        onChange({ paragraphSpacing: next as NoteParagraphSpacing }),
                      )
                    }
                  >
                    {spacing === "normal" ? "常规" : "宽松"}
                  </button>
                );
              })}
            </div>
            <p className="utility-hint">宽松会在段落、列表与引用之间多留 8&nbsp;px。</p>
          </div>

          <div className="utility-field utility-autospace-row">
            <div className="utility-switch-copy">
              <div className="utility-field-head">
                <span className="utility-label" id="utilityAutospaceLabel">中英文自动间距</span>
                {followGlobalButton("autospace", "中英文自动间距")}
              </div>
              <p className="utility-hint" id="utilityAutospaceHint">
                在中文与英文、数字之间留出细小空隙，不改动原文。例：
                <span
                  className={`utility-autospace-sample${noteStyle.autospace ? " is-on" : ""}`}
                  id="utilityAutospaceSample"
                >
                  在Vein写10分钟
                </span>
              </p>
            </div>
            <button
              className="switch"
              id="utilityAutospace"
              type="button"
              role="switch"
              aria-checked={noteStyle.autospace}
              aria-labelledby="utilityAutospaceLabel"
              aria-describedby="utilityAutospaceHint"
              onClick={() => onChange({ autospace: !noteStyle.autospace })}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
