// 专项分析工作台｜总览 Weekly Picks：本期周报两个栏目的候选标题（2026-12-21 本人定，替代原来只画方框的写法）
// 每栏一个有序列表，一行一条、不换行：序号、标题（放不下就截断，全文在悬停提示里）、日期、原文链接图标。
// 每栏名额 4 条，超出的序号标红。数据：选稿台保存过就用保存的（infobase/picks 里 type 非空的条目），
// 没保存过用线索里盖了「周报」章的（radar.picked）；日期是事件日期，链接是第一条来源（radar.py、infobase.py 补的字段）。
// 没保存过时，鼠标移到一行上出现叉，点了撤回这条线索的去向（它回到 Inbox），点击处理在 home.js 的 [data-pick-rm]。
import { esc } from "./util.js";

const COLUMNS = ["AI 游戏引擎", "AI 游戏"];
const MAX = 4;
const ICON_OPEN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>';
const ICON_X = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg>';

const md = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? `${+m[2]}.${m[3]}` : "";
};
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? String(u) : "");

export function picksHomeHtml(p, radar) {
  const saved = !!(p && p.saved_at);
  const flash = new Set((radar?.flashes || []).map((f) => f.key));
  const col = (cat) => {
    const got = saved
      ? (p.items || []).filter((i) => i.type && i.column === cat).map((i) => ({ title: i.title, date: i.date, url: i.url, kind: i.type }))
      : (radar?.picked?.[cat] || []).map((g) => ({ key: g.key, title: g.title, date: g.date, url: g.url, kind: flash.has(g.key) ? "快讯" : "" }));
    const over = got.length > MAX;
    const rows = got.map((g, k) => {
      const url = safeUrl(g.url);
      const d = md(g.date);
      const tip = `${g.title}${g.kind ? `（${g.kind}）` : ""}${k >= MAX ? "，超出名额" : ""}`;
      return `<li class="wp-row${k >= MAX ? " is-over" : ""}">
        <span class="wp-n num">${k + 1}</span>
        <span class="wp-title" title="${esc(tip)}">${esc(g.title)}</span>
        ${g.kind ? `<span class="wp-kind">${esc(g.kind)}</span>` : ""}
        <span class="wp-date num">${esc(d)}</span>
        ${url ? `<a class="wp-open" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="打开原文" aria-label="打开原文：${esc(g.title)}">${ICON_OPEN}</a>` : '<span class="wp-open is-none" title="没有原文链接"></span>'}
        ${g.key ? `<button type="button" class="wp-rm" data-pick-rm="${esc(g.key)}" title="移出周报候选（回到 Inbox）" aria-label="移出周报候选：${esc(g.title)}">${ICON_X}</button>` : ""}
      </li>`;
    }).join("");
    return `<section class="wp-col${over ? " is-over" : ""}" aria-label="${cat}">
      <header class="wp-col-head"><strong>${cat}</strong><span class="wp-count num" title="${saved ? "已选" : "候选"} ${got.length} 条，名额 ${MAX} 条">${got.length} / ${MAX}</span></header>
      ${rows ? `<ol class="wp-list">${rows}</ol>` : '<p class="wp-empty">还没有候选</p>'}
    </section>`;
  };
  return `<div class="wp${saved ? " is-saved" : ""}">${COLUMNS.map(col).join("")}</div>`;
}
