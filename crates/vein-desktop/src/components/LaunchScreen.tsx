import { useEffect, useState } from "react";
import { brandMark } from "./IconMark";

const MESSAGES = ["正在打开你的知识脉络…", "正在读取本地知识库…", "正在整理索引与连接…"];

/**
 * Centered startup screen from design/vein-editor/launch.html. It is shown
 * only while the shell is preparing its initial view, not as fake slow loading.
 */
export function LaunchScreen({ slow = false }: { slow?: boolean }) {
  const [messageIndex, setMessageIndex] = useState(0);
  useEffect(() => {
    document.body.classList.add("launch-body");
    return () => document.body.classList.remove("launch-body");
  }, []);
  useEffect(() => {
    if (slow) return;
    const timer = window.setInterval(() => setMessageIndex((index) => (index + 1) % MESSAGES.length), 1900);
    return () => window.clearInterval(timer);
  }, [slow]);
  const message = slow ? "知识库有点大，正在整理本地索引与连接…" : MESSAGES[messageIndex];
  return (
    <main className="launch-screen" aria-labelledby="launchName">
      <div className="launch-center">
        <div className="launch-mark-wrap" aria-hidden="true">
          {brandMark("launch-mark")}
        </div>
        <div className="launch-wordmark" id="launchName">知脉</div>
        <div className="launch-latin" lang="en">VEIN</div>
        <div className="launch-progress" role="progressbar" aria-label="正在启动知脉" aria-valuetext={message} />
        <p className="launch-message" id="launchMessage" role="status" aria-live="polite">{message}</p>
      </div>
      <p className="launch-foot">所有笔记保存在这台设备上 · 本地优先 · Markdown 是唯一真源</p>
    </main>
  );
}
