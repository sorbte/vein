import { useEffect, useState } from "react";
import { useI18n } from "../i18n";

const MESSAGE_COUNT = 3;

/**
 * Centered startup screen. It is shown only while the shell is preparing its
 * initial view, not as fake slow loading. The approved lockup pairs the
 * animated logo-loading asset on the left with one left-aligned wordmark,
 * status and comet-tail progress column on the right; `<picture>` selects the
 * still first frame under prefers-reduced-motion.
 */
export function LaunchScreen({ slow = false }: { slow?: boolean }) {
  const { t } = useI18n();
  const [messageIndex, setMessageIndex] = useState(0);
  useEffect(() => {
    document.body.classList.add("launch-body");
    return () => document.body.classList.remove("launch-body");
  }, []);
  useEffect(() => {
    if (slow) return;
    const timer = window.setInterval(() => setMessageIndex((index) => (index + 1) % MESSAGE_COUNT), 1900);
    return () => window.clearInterval(timer);
  }, [slow]);
  const messages = [
    t("正在打开你的知识脉络…"),
    t("正在读取本地知识库…"),
    t("正在整理索引与连接…"),
  ];
  const message = slow
    ? t("知识库有点大，正在整理本地索引与连接…")
    : messages[messageIndex % messages.length];
  return (
    <main className="launch-screen" aria-labelledby="launchName">
      <div className="launch-center">
        <div className="launch-unit">
          <div className="launch-mark-wrap" aria-hidden="true">
            <picture className="launch-art">
              <source srcSet="/brand/vein-logo-loading-still.svg" media="(prefers-reduced-motion: reduce)" />
              <img src="/brand/vein-logo-loading.svg" alt="" width={812} height={812} draggable={false} />
            </picture>
          </div>
          <div className="launch-copy">
            <div className="launch-wordmark" id="launchName">{t("知脉")}</div>
            <div className="launch-latin" lang="en">VEIN</div>
            <div className="launch-progress" role="progressbar" aria-label={t("正在启动知脉")}>
              <svg className="launch-trail" viewBox="0 0 244 22" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <path d="M -72 24 Q 122 -12 316 24" />
              </svg>
              <span className="launch-comet" aria-hidden="true" />
              <span className="launch-comet launch-comet-late" aria-hidden="true" />
            </div>
            <p className="launch-message" id="launchMessage" role="status" aria-live="polite">{message}</p>
          </div>
        </div>
      </div>
      <p className="launch-foot">{t("所有笔记保存在这台设备上 · 本地优先 · Markdown 是唯一真源")}</p>
    </main>
  );
}
