import { useEffect, useState } from "react";

const MESSAGES = ["正在打开你的知识脉络…", "正在读取本地知识库…", "正在整理索引与连接…"];

/**
 * Centered startup screen. It is shown only while the shell is preparing its
 * initial view, not as fake slow loading.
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
          <span className="launch-mark"><LaunchLogo /></span>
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

/** Approved 2026-12-30 launch artwork: inline color mark with an outline-clipped sheen. */
function LaunchLogo() {
  return (
    <svg className="launch-logo" viewBox="271 324 754 628" focusable="false" aria-hidden="true"><defs>
<clipPath id="outline"><path d="M634.5 660.1C651.6 636.1 666.0 609.6 679.8 583.4C690.3 563.3 700.3 542.4 715.0 524.9C723.3 515.2 733.9 507.3 744.8 500.9C760.0 491.9 776.6 485.7 794.1 483.4C806.8 481.8 821.0 481.3 833.9 482.4C852.4 484.0 875.5 488.7 891.4 476.2C900.4 469.2 915.9 447.1 914.2 435.2C913.5 429.9 905.5 421.8 903.1 415.9C892.6 389.8 904.2 359.4 929.0 346.7C972.1 324.5 1020.4 365.6 1006.0 411.8C1000.1 430.8 982.7 446.6 962.8 449.3C956.6 450.1 949.9 448.4 944.0 450.8C935.9 454.1 930.0 463.6 925.4 470.7C900.7 508.8 898.1 554.4 880.2 595.2C867.9 623.2 852.4 649.5 836.9 675.8C817.9 708.0 799.0 740.3 779.7 772.4C764.0 798.3 749.9 826.2 731.2 850.1C707.2 880.6 679.9 900.8 640.7 906.1C606.1 910.7 572.9 899.7 546.1 877.9C513.0 851.1 486.0 796.5 463.6 759.7C436.3 714.8 410.3 668.9 382.4 624.3C360.9 590.1 340.5 555.1 319.9 520.4C311.0 505.4 299.0 489.4 292.2 473.5C290.2 468.8 289.6 463.2 290.7 458.2C294.4 440.6 320.7 441.9 334.1 440.1C344.9 438.6 355.7 437.5 366.6 436.6C413.0 432.6 462.5 438.5 500.3 467.9C529.7 490.7 546.7 526.8 565.3 558.2C578.2 580.1 591.2 602.0 605.7 622.9C614.4 635.5 623.4 649.7 634.5 660.1Z"/></clipPath>
<linearGradient id="body" gradientUnits="userSpaceOnUse" x1="1014.5" y1="463.0" x2="616.2" y2="519.0"><stop offset="0.000" stopColor="#2a7dfc"/><stop offset="0.125" stopColor="#2c7bfc"/><stop offset="0.250" stopColor="#2d78fc"/><stop offset="0.375" stopColor="#3078fc"/><stop offset="0.500" stopColor="#3276fc"/><stop offset="0.625" stopColor="#3374fb"/><stop offset="0.750" stopColor="#3471fb"/><stop offset="0.875" stopColor="#3770fb"/><stop offset="1.000" stopColor="#386ffb"/></linearGradient>
<linearGradient id="wing" gradientUnits="userSpaceOnUse" x1="293.5" y1="458.4" x2="601.2" y2="698.8"><stop offset="0.000" stopColor="#824efa"/><stop offset="0.125" stopColor="#824ffb"/><stop offset="0.250" stopColor="#804ffa"/><stop offset="0.375" stopColor="#6e4bf3"/><stop offset="0.500" stopColor="#6045e9"/><stop offset="0.625" stopColor="#4e3edd"/><stop offset="0.750" stopColor="#3d34cc"/><stop offset="0.875" stopColor="#2927b4"/><stop offset="1.000" stopColor="#161c9b"/></linearGradient>
<linearGradient id="veil" gradientUnits="userSpaceOnUse" x1="674.3" y1="633.0" x2="522.2" y2="858.4"><stop offset="0.000" stopColor="#4d86fd"/><stop offset="0.125" stopColor="#4b7dfc"/><stop offset="0.250" stopColor="#4a76fc"/><stop offset="0.375" stopColor="#4f72fc"/><stop offset="0.500" stopColor="#506cfb"/><stop offset="0.625" stopColor="#5366fb"/><stop offset="0.750" stopColor="#5462fa"/><stop offset="0.875" stopColor="#575ffa"/><stop offset="1.000" stopColor="#5c5afb"/></linearGradient>
<linearGradient id="drop" gradientUnits="userSpaceOnUse" x1="864.7" y1="514.5" x2="610.2" y2="891.7"><stop offset="0.000" stopColor="#54b0fd"/><stop offset="0.125" stopColor="#52acfc"/><stop offset="0.250" stopColor="#4c9efb"/><stop offset="0.375" stopColor="#448dfb"/><stop offset="0.500" stopColor="#3a79fa"/><stop offset="0.625" stopColor="#3169f8"/><stop offset="0.750" stopColor="#2658f0"/><stop offset="0.875" stopColor="#1d47e4"/><stop offset="1.000" stopColor="#1733d9"/></linearGradient>
<linearGradient id="fade" gradientUnits="userSpaceOnUse" x1="640" y1="668" x2="722" y2="608"><stop offset="0" stopColor="#fff"/><stop offset="1" stopColor="#000"/></linearGradient><mask id="tail" maskUnits="userSpaceOnUse" x="0" y="0" width="1254" height="1254"><rect width="1254" height="1254" fill="url(#fade)"/></mask>
<linearGradient id="launch-sheen" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#ffffff" stopOpacity="0"/><stop offset="0.48" stopColor="#ffffff" stopOpacity="0.5"/><stop offset="0.6" stopColor="#ffffff" stopOpacity="0.28"/><stop offset="1" stopColor="#ffffff" stopOpacity="0"/></linearGradient></defs>
<g id="layer-body"><path d="M634.5 660.1C651.6 636.1 666.0 609.6 679.8 583.4C690.3 563.3 700.3 542.4 715.0 524.9C723.3 515.2 733.9 507.3 744.8 500.9C760.0 491.9 776.6 485.7 794.1 483.4C806.8 481.8 821.0 481.3 833.9 482.4C852.4 484.0 875.5 488.7 891.4 476.2C900.4 469.2 915.9 447.1 914.2 435.2C913.5 429.9 905.5 421.8 903.1 415.9C892.6 389.8 904.2 359.4 929.0 346.7C972.1 324.5 1020.4 365.6 1006.0 411.8C1000.1 430.8 982.7 446.6 962.8 449.3C956.6 450.1 949.9 448.4 944.0 450.8C935.9 454.1 930.0 463.6 925.4 470.7C900.7 508.8 898.1 554.4 880.2 595.2C867.9 623.2 852.4 649.5 836.9 675.8C817.9 708.0 799.0 740.3 779.7 772.4C764.0 798.3 749.9 826.2 731.2 850.1C707.2 880.6 679.9 900.8 640.7 906.1C606.1 910.7 572.9 899.7 546.1 877.9C513.0 851.1 486.0 796.5 463.6 759.7C436.3 714.8 410.3 668.9 382.4 624.3C360.9 590.1 340.5 555.1 319.9 520.4C311.0 505.4 299.0 489.4 292.2 473.5C290.2 468.8 289.6 463.2 290.7 458.2C294.4 440.6 320.7 441.9 334.1 440.1C344.9 438.6 355.7 437.5 366.6 436.6C413.0 432.6 462.5 438.5 500.3 467.9C529.7 490.7 546.7 526.8 565.3 558.2C578.2 580.1 591.2 602.0 605.7 622.9C614.4 635.5 623.4 649.7 634.5 660.1Z" fill="url(#body)"/></g>
<g clipPath="url(#outline)">
<g id="layer-wing"><path d="M503.6 824.7C501.1 823.8 499.9 823.5 498.1 821.2C487.8 807.2 479.5 791.4 470.7 776.5C449.4 740.9 427.9 705.3 406.7 669.6C381.3 626.8 355.6 584.2 329.8 541.7C316.6 520.1 302.6 498.6 290.7 476.3C288.7 472.6 287.0 467.4 287.1 463.1C287.9 439.8 317.6 439.8 334.1 437.3C348.5 435.0 362.9 434.8 377.5 434.0C430.6 430.9 485.7 442.8 521.7 485.3C544.9 512.6 564.4 552.0 583.1 583.1C592.4 598.6 601.9 614.2 612.6 628.8C620.0 638.9 629.4 648.7 635.5 659.5C632.9 662.5 628.2 667.0 626.7 670.9C625.8 673.4 626.8 674.4 624.8 676.7C592.7 712.5 547.9 735.7 522.4 777.5C516.4 787.2 511.2 798.0 509.2 809.3C508.6 812.9 508.9 817.6 507.6 821.0C506.8 823.2 505.4 823.5 503.6 824.7Z" fill="url(#wing)"/><path d="M635 661C630 668.5 624 675.5 617.5 682L600 697L588 680L625 648Z" fill="url(#wing)"/></g>
<g id="layer-veil" mask="url(#tail)"><path d="M503 828C504 807 511 790 523 771C533 755 547 743 561 731C580 714.5 599 698 618 681.5C634 668.5 651 656 669 643C692 627 714 612.5 737 599.6L760 600L700 720L645 910L590 935L495 875Z" fill="url(#veil)"/></g>
<g id="layer-drop"><path d="M863 517.5C882 517.5 893.5 529 894.5 546L925 560L785 885L692 935L648 917L637 905.3C607 905 583 874 583 833C583 787 602 748 631 706C650 680 678 649 735 601C764 580 791 561 818 539.5C835 526 848 517.5 863 517.5Z" fill="url(#drop)"/></g>
</g>
<g className="launch-logo-sheen" clipPath="url(#outline)" aria-hidden="true"><rect className="launch-sheen-band" x="286" y="310" width="170" height="700" fill="url(#launch-sheen)"/></g></svg>
  );
}
