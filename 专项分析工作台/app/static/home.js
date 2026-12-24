// 专项分析工作台｜总览（排期板）
// 一屏回答三件事：各条线的节拍走到哪了、接下来要交哪几份稿、手上有哪些专项。
// 数据全部来自现有接口（reports + periodic/weekly|biweekly|monthly），不改后端。
import { api, send, esc, relTime, toast } from "./util.js";
import { waitingFlashHtml } from "./flash.js";
import { picksHomeHtml } from "./picks-home.js";
import { bindSync, noRepoHtml, refreshBadge } from "./radar.js";
import { inboxFeedHtml, bindInboxFeed } from "./inbox-feed.js";

const DAY = 86400000;
const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const KIND_LABEL = { weekly: "周报", biweekly: "双周汇报", monthly: "月报", weekly_game: "每周一游" };

// 日期一律按本地日历日处理，取正午避开夏令时边界
const parseDay = (s) => {
  const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d, 12);
};
const today = () => {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate(), 12);
};
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);
const diffDays = (a, b) => Math.round((a - b) / DAY);
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const md = (d) => `${d.getMonth() + 1}.${String(d.getDate()).padStart(2, "0")}`;
const num = (s) => `<span class="num">${esc(s)}</span>`;

function whenLabel(due, now) {
  const d = diffDays(due, now);
  if (d < 0) return { main: `已过 ${-d} 天`, late: true };
  if (d === 0) return { main: "今天", soon: true };
  if (d === 1) return { main: "明天", soon: true };
  if (d < 7) return { main: `还有 ${d} 天` };
  return { main: md(due) };
}

// ---------------------------------------------------------------- 接下来要交的稿
function buildAgenda({ weekly, biweekly, monthly, game, box }, now) {
  const rows = [];
  const push = (r) => rows.push(r);

  // 每周一游：实习生交来、还没交付的稿，等本人验收（周五发布）
  for (const it of (game?.items || []).filter((x) => x.status === "review")) {
    const last = it.rounds[it.rounds.length - 1];
    const due = it.week_start ? addDays(parseDay(it.week_start), 4) : now;
    push({ due, kind: "weekly_game", title: `第 ${it.issue} 期　${it.name}`, note: `第 ${last.n} 轮稿已收到，待验收`, href: `#/g/${it.id}/review?n=${last.n}`, action: "去审稿" });
  }

  // 周报、月报：实习生经交稿箱交来、还没讨论的稿；交稿箱里收不了的轮次也列出来（box-review.js、app/submit_box.py）
  for (const it of (box?.items || []).filter((x) => x.status === "open" && !x.promoted)) {
    push({ due: it.due ? parseDay(it.due) : now, kind: it.kind, title: it.label, note: `实习生第 ${it.latest} 轮稿已收到，待审`, href: `#/s/${it.id}?n=${it.latest}`, action: "去审稿" });
  }
  for (const r of (box?.box?.pending || []).filter((x) => x.state === "bad")) {
    push({ due: now, kind: r.kind, title: `交稿箱 ${r.src}`, note: `收不了：${r.reason}`, href: r.kind === "weekly_game" ? "#/g" : `#/p/${r.kind}`, action: "看看" });
  }

  for (const it of weekly.items.filter((x) => x.status === "active")) {
    const due = it.end_date ? parseDay(it.end_date) : now;
    push({ due, kind: "weekly", title: it.topic, note: `周期 ${md(parseDay(it.start_date))}–${md(due)}，撰写中`, href: `#/r/${it.id}`, action: "继续写" });
  }
  const ws = weekly.suggest;
  if (ws && ws.start && !weekly.items.some((x) => x.issue === ws.issue) && !(box?.items || []).some((x) => x.kind === "weekly" && x.issue_dir === `第${ws.issue}期`) && parseDay(ws.start) <= now) {
    const due = parseDay(ws.end);
    push({ due, kind: "weekly", title: `第 ${ws.issue} 期周报`, note: `周期 ${md(parseDay(ws.start))}–${md(due)}，还没建`, create: "weekly", action: "新建这一期" });
  }

  const bwActive = biweekly.items.filter((x) => x.status === "active");
  for (const it of bwActive) {
    const due = parseDay(it.meeting_date || it.key);
    push({ due, kind: "biweekly", title: `${md(due)} 双周汇报`, note: `${it.covers ? `涵盖${it.covers}，` : ""}撰写中 v${it.max_version || 1}`, href: `#/r/${it.id}`, action: "继续写" });
  }
  const bs = biweekly.suggest;
  if (bs && bs.date && !bwActive.length && !biweekly.items.some((x) => x.key === bs.date)) {
    const due = parseDay(bs.date);
    if (diffDays(due, now) <= 10) push({ due, kind: "biweekly", title: `${md(due)} 双周汇报`, note: `${bs.label ? `涵盖${bs.label}，` : ""}还没建`, create: "biweekly", action: "新建这一期" });
  }

  for (const it of monthly.items.filter((x) => x.status === "active")) {
    const [y, m] = it.month.split("-").map(Number);
    push({ due: it.due ? parseDay(it.due) : new Date(y, m, 1, 12), kind: "monthly", title: `${m} 月${it.series}月报`, note: "撰写中", href: `#/r/${it.id}`, action: "继续写" });
  }
  const ms = monthly.suggest;
  if (ms && ms.month && ms.series?.length) {
    const [y, m] = ms.month.split("-").map(Number);
    const monthEnd = new Date(y, m, 0, 12);
    if (monthEnd < now) {
      // 截稿日 = 次月第 5 个工作日（后端 workdays.py 按法定节假日和调休算）
      push({ due: ms.due ? parseDay(ms.due) : new Date(y, m, 1, 12), kind: "monthly", title: `${m} 月月报`, note: `${ms.series.map((s) => s.replace("AI游戏", "AI 游戏")).join("、")}，还没建`, create: "monthly", action: "新建月报", ...(ms.due ? {} : { whenText: `${m} 月已结束` }) });
    }
  }
  return rows.sort((a, b) => a.due - b.due);
}

function agendaHtml(rows, now) {
  if (!rows.length) {
    return `<p class="hb-clear">这一轮的周报、双周汇报和月报都已定稿，没有等着交的稿。</p>`;
  }
  return `<ol class="hb-agenda">${rows.map((r) => {
    const w = whenLabel(r.due, now);
    const main = r.whenText || w.main;
    const sub = r.whenText ? "" : `${md(r.due)} ${WEEKDAY[r.due.getDay()]}`;
    const cls = r.whenText ? "" : w.late ? " is-late" : w.soon ? " is-soon" : "";
    const act = r.create
      ? `<button type="button" class="btn primary" data-create="${r.create}">${esc(r.action)}</button>`
      : `<a class="btn" href="${esc(r.href)}">${esc(r.action)}</a>`;
    const title = r.href ? `<a class="hb-due-title" href="${esc(r.href)}">${esc(r.title)}</a>` : `<span class="hb-due-title">${esc(r.title)}</span>`;
    return `<li class="hb-due${cls}">
      <span class="hb-due-when"><strong class="num">${esc(main)}</strong>${sub ? `<span class="num">${esc(sub)}</span>` : ""}</span>
      <span class="hb-kind" data-kind="${r.kind}">${KIND_LABEL[r.kind]}</span>
      <span class="hb-due-body">${title}<span class="hb-due-note">${esc(r.note)}</span></span>
      ${act}
    </li>`;
  }).join("")}</ol>`;
}

// ---------------------------------------------------------------- 节拍轨
// 横轴是日期，每格从周六零点到周五 24 点（周报周四定稿、每周一游周五定稿，都落在同一格里）；四条泳道：周报、双周汇报、月报、专项。黄线是今天。
function buildRail({ reports, weekly, biweekly, monthly, game }, now) {
  const back = (now.getDay() - 6 + 7) % 7; // 回到最近的周六
  const curStart = addDays(now, -back);
  const PAST = 6, FUTURE = 1;
  const start = addDays(curStart, -7 * PAST);
  const weeks = PAST + 1 + FUTURE;
  const total = weeks * 7;
  const end = addDays(start, total - 1);
  const pct = (n) => `${((n / total) * 100).toFixed(3)}%`;
  const box = (s, n) => `left:calc(${pct(s)} + 3px);width:calc(${pct(n)} - 6px)`; // 左右各让 3px 的缝
  const clip = (a, b) => {
    const s = Math.max(0, diffDays(a, start));
    const e = Math.min(total - 1, diffDays(b, start));
    return e < s ? null : { s, e, style: box(s, e - s + 1), cutL: a < start, cutR: b > end };
  };
  const clock = new Date();
  const todayX = diffDays(now, start) + (clock.getHours() * 60 + clock.getMinutes()) / 1440; // 今天的线按此刻的钟点画

  // 周报：每周一格
  const byStart = new Map(weekly.items.filter((x) => x.start_date).map((x) => [x.start_date, x]));
  const maxIssue = Math.max(0, ...weekly.items.map((x) => x.issue || 0));
  const latest = weekly.items.find((x) => x.issue === maxIssue);
  const issueFor = (ws) => (latest?.start_date ? maxIssue + Math.round(diffDays(ws, parseDay(latest.start_date)) / 7) : null);
  let weeklyCells = "";
  let axis = "";
  for (let i = 0; i < weeks; i++) {
    const ws = addDays(start, i * 7);
    const style = box(i * 7, 7);
    const isCur = i === PAST;
    axis += `<span class="cr-tick${isCur ? " is-cur" : ""}" style="left:${pct(i * 7)}">${num(md(ws))}</span>`;
    const ps = addDays(ws, -1); // 周报一期是周五至周四，比这一格早一天开始
    const it = byStart.get(iso(ps));
    const span = `${md(ps)}–${md(addDays(ps, 6))}`;
    if (it) {
      weeklyCells += `<a class="cr-cell ${it.status === "active" ? "is-active" : "is-done"}" style="${style}" href="#/r/${esc(it.id)}" title="第 ${it.issue} 期周报，${span}，${esc(it.status_label)}"><b class="num">${it.issue}</b><span>${it.status === "active" ? "撰写中" : "已定稿"}</span></a>`;
    } else {
      const n = issueFor(ps);
      if (n && n > 0 && ps <= now && weekly.suggest?.issue === n) {
        weeklyCells += `<button type="button" class="cr-cell is-todo" style="${style}" data-create="weekly" title="第 ${n} 期周报还没建，周期 ${span}"><b class="num">${n}</b><span>待建</span></button>`;
      } else if (n && n > 0) {
        weeklyCells += `<span class="cr-cell is-future" style="${style}" title="第 ${n} 期，${span}"><b class="num">${n}</b></span>`;
      }
    }
  }

  // 双周汇报：涵盖期是一条细线，会议日是一个节点
  let bw = "";
  for (const it of biweekly.items) {
    const meet = parseDay(it.meeting_date || it.key);
    const mi = diffDays(meet, start);
    if (it.start_date) {
      const c = clip(parseDay(it.start_date), parseDay(it.end_date));
      if (c) bw += `<span class="cr-cover ${it.status === "active" ? "is-active" : ""}" style="${c.style}" aria-hidden="true"></span>`;
    }
    if (mi >= 0 && mi < total) {
      bw += `<a class="cr-node ${it.status === "active" ? "is-active" : "is-done"}" style="left:${pct(mi + 0.5)}" href="#/r/${esc(it.id)}" title="${esc(it.title)}，${esc(it.status_label)}${it.max_version ? ` v${it.max_version}` : ""}${it.covers ? `，涵盖${esc(it.covers)}` : ""}"><i aria-hidden="true"></i><span class="num">${md(meet)}</span></a>`;
    }
  }
  const bs = biweekly.suggest;
  if (bs?.date && !biweekly.items.some((x) => x.key === bs.date)) {
    const mi = diffDays(parseDay(bs.date), start);
    if (mi >= 0 && mi < total) bw += `<button type="button" class="cr-node is-todo" style="left:${pct(mi + 0.5)}" data-create="biweekly" title="下一次双周汇报 ${esc(bs.date)}，还没建"><i aria-hidden="true"></i><span class="num">${md(parseDay(bs.date))}</span></button>`;
  }

  // 月报：两份各占一行
  const SERIES = ["AI游戏", "AI游戏引擎"];
  const months = [];
  for (let d = new Date(start.getFullYear(), start.getMonth(), 1, 12); d <= end; d = new Date(d.getFullYear(), d.getMonth() + 1, 1, 12)) months.push(d);
  const monthRow = (series) => months.map((m0) => {
    const key = `${m0.getFullYear()}-${String(m0.getMonth() + 1).padStart(2, "0")}`;
    const mEnd = new Date(m0.getFullYear(), m0.getMonth() + 1, 0, 12);
    const c = clip(m0, mEnd);
    if (!c || c.e - c.s < 2) return ""; // 只露出一两天的月份放不下字，不画
    const it = monthly.items.find((x) => x.month === key && x.series === series);
    const label = `${m0.getMonth() + 1} 月`;
    const sName = series === "AI游戏" ? "AI 游戏" : "AI 游戏引擎";
    const edge = `${c.cutL ? " cut-l" : ""}${c.cutR ? " cut-r" : ""}`;
    if (it) return `<a class="cr-bar ${it.status === "active" ? "is-active" : "is-done"}${edge}" style="${c.style}" href="#/r/${esc(it.id)}" title="${esc(it.title)}，${esc(it.status_label)}"><span>${label} ${sName}</span></a>`;
    if (mEnd < now) return `<button type="button" class="cr-bar is-todo${edge}" style="${c.style}" data-create="monthly" title="${label}${series.replace("AI游戏", "AI 游戏")}月报还没建"><span>${label} ${sName}，待建</span></button>`;
    return `<span class="cr-bar is-future${edge}" style="${c.style}" title="${label}还没结束"><span>${label} ${sName}</span></span>`;
  }).join("");

  // 每周一游：周五截止发布，截止后开始下一轮；期次的 ISO 周取它周五所在的那周。
  // 一期占截止周五所在的那一格（周六至周五）。本轮还没有目录时留一个收稿入口
  const gameFri = (weekStart) => addDays(parseDay(weekStart), 4);
  const GAME_STATE = { done: ["is-done", "已交付"], review: ["is-active", "待验收"], active: ["is-active", "制作中"], partial: ["is-future", ""] };
  let gameCells = "";
  const gItems = game?.items || [];
  for (const it of gItems) {
    if (!it.week_start) continue;
    const fri = gameFri(it.week_start);
    const c = clip(addDays(fri, -6), fri);
    if (!c) continue;
    const [cls, word] = GAME_STATE[it.status] || GAME_STATE.partial;
    gameCells += `<a class="cr-cell is-game ${cls}" style="${c.style}" href="#/g/${esc(it.id)}" title="第 ${it.issue} 期 ${esc(it.name)}，${md(addDays(fri, -6))}–${md(fri)}，${md(fri)} 周五截止，${esc(it.status_label)}"><b class="num">${it.issue}</b><span>${esc(word || it.name)}</span></a>`;
  }
  if (game?.info?.exists) {
    const fri = addDays(now, (5 - now.getDay() + 7) % 7); // 本轮的截止周五（今天是周五就是今天）
    if (!gItems.some((x) => x.week_start === iso(addDays(fri, -4)))) {
      const c = clip(addDays(fri, -6), fri);
      if (c) gameCells += `<button type="button" class="cr-cell is-game is-todo" style="${c.style}" data-wg-upload title="本轮每周一游（${md(addDays(fri, -6))}–${md(fri)}，${md(fri)} 周五截止）还没有收到稿，点一下上传"><b class="num">${game.suggest?.issue || ""}</b><span>待收稿</span></button>`;
    }
  }

  // 专项：进行中的每项一行，从开题画到今天；窗口内完成的专项合在最后一行
  const shortTitle = (r) => r.title.replace(/\s*-\s*\d{8}\s*$/, "");
  const actives = reports.filter((r) => r.status === "active" && r.start_date).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const projRows = actives.map((r) => {
    const c = clip(parseDay(r.start_date), now);
    if (!c) return "";
    const days = diffDays(now, parseDay(r.start_date)) + 1;
    const inside = c.e - c.s + 1 >= 16;
    const label = `<span class="cr-proj-label">${esc(shortTitle(r))}</span>`;
    const tip = `${esc(r.title)}，${esc(r.start_date)} 开题，第 ${days} 天${r.todos ? `，待办 ${r.todos} 项` : ""}`;
    const bar = `<a class="cr-proj is-active${c.cutL ? " cut-l" : ""}${inside ? "" : " is-short"}" style="${c.style}" href="#/r/${esc(r.id)}" title="${tip}">${inside ? label : ""}</a>`;
    const out = inside ? "" : `<a class="cr-proj-out" style="right:${pct(total - c.s)}" href="#/r/${esc(r.id)}" tabindex="-1" aria-hidden="true">${esc(shortTitle(r))}</a>`;
    return `<div class="cr-track">${out}${bar}</div>`;
  }).join("");
  // 已完成的专项也画成柱条：从开题画到交付稿最后一次修改那天（目录里没有单独记完成日期）。
  // 标题放得进柱条就放里面，放不进就跟在柱条旁边，由 layoutDoneNodes 量宽度、错行摆放。
  const doneEnd = (r) => {
    const s = parseDay(r.start_date);
    const m = r.main?.mtime ? new Date(r.main.mtime * 1000) : s;
    const e = new Date(m.getFullYear(), m.getMonth(), m.getDate(), 12);
    return e < s ? s : e > now ? now : e;
  };
  const dones = reports.filter((r) => r.status === "done" && r.start_date).map((r) => {
    const e = doneEnd(r);
    return { r, e, c: clip(parseDay(r.start_date), e) };
  }).filter((x) => x.c);
  const doneRow = dones.length ? `<div class="cr-track cr-done">${dones.map(({ r, e, c }) => {
    const days = diffDays(e, parseDay(r.start_date)) + 1;
    const tip = `${esc(r.title)}，${esc(r.start_date)} 开题，${iso(e)} 交付，历时 ${days} 天，已完成`;
    return `<a class="cr-dbar${c.cutL ? " is-cut" : ""}" data-s="${(c.s / total).toFixed(5)}" data-n="${((c.e - c.s + 1) / total).toFixed(5)}" style="left:calc(${pct(c.s)} + 3px)" href="#/r/${esc(r.id)}" title="${tip}"><i aria-hidden="true"></i><span>${esc(shortTitle(r).replace(/^【[^】]*】/, ""))}</span></a>`;
  }).join("")}</div>` : "";

  const lane = (label, href, body, cls = "") => `<div class="cr-lane ${cls}"><div class="cr-label"><a href="${href}">${label}</a></div><div class="cr-body">${body}</div></div>`;
  return `
    <div class="hb-rail" style="--weeks:${weeks}" role="group" aria-label="近 ${weeks} 周的出稿节拍">
      <div class="cr-scroll">
        <div class="cr-inner">
          <div class="cr-lane cr-axis"><div class="cr-label"><span>周六起</span></div><div class="cr-body">${axis}</div></div>
          ${lane("周报", "#/p/weekly", `<div class="cr-track">${weeklyCells}</div>`, "lane-weekly")}
          ${lane("双周汇报", "#/p/biweekly", `<div class="cr-track">${bw}</div>`, "lane-biweekly")}
          ${lane("月报", "#/p/monthly", SERIES.map((s) => `<div class="cr-track">${monthRow(s)}</div>`).join(""), "lane-monthly")}
          ${game?.info?.exists ? lane("每周一游", "#/g", `<div class="cr-track">${gameCells}</div>`, "lane-game") : ""}
          ${lane("专项", "#hb-projects", (projRows + doneRow) || '<div class="cr-track"></div>', "lane-proj")}
          <div class="cr-today" style="--x:${(todayX / total).toFixed(5)}" aria-hidden="true"><span class="num">今天 ${md(now)}</span></div>
        </div>
      </div>
      <p class="cr-legend" aria-hidden="true"><span class="lg is-done">已定稿</span><span class="lg is-active">撰写中</span><span class="lg is-todo">待建，点一下新建</span></p>
    </div>`;
}

// 已完成专项的柱条排版：柱条宽度按起止日期算；标题放得进柱条就写在里面，放不进就跟在柱条右边。
// 同一行放不下就错到下一行，行数不设上限；标题始终在柱条右边，只有伸出轨道右边缘时才截断。
const DONE_GAP = 4; // 标题自带 8px 外侧内边距，实际间距 12px
const DONE_LABEL_GAP = 6; // 柱条与旁边标题的间距，和 theme.css 里 .cr-dbar 的 gap 一致
function layoutDoneNodes(root) {
  const track = root.querySelector(".cr-done");
  if (!track) return;
  const W = track.clientWidth;
  if (!W) return;
  const nodes = [...track.querySelectorAll(".cr-dbar")];
  for (const n of nodes) {
    n.classList.remove("is-in", "is-flip", "is-clipped", "open-l", "is-edge");
    n.style.maxWidth = "";
  }
  const items = nodes
    .map((n) => {
      const x = Number(n.dataset.s) * W + 3;
      const bw = Math.max(8, Math.round(Number(n.dataset.n) * W - 6));
      const lw = n.querySelector("span").scrollWidth + 1;
      const inside = lw + 16 <= bw;
      return { n, x, bw, inside, w: inside ? bw : bw + DONE_LABEL_GAP + lw + 8 };
    })
    .sort((a, b) => a.x - b.x);
  // 标题一律留在柱条右边，悬停时不换位置、不展开（2026-12-16 本人定）。同一行放不下就另起一行，
  // 行数可以超过 --done-max；只有标题伸出轨道右边缘时才截断，全文在悬停提示里。
  const rows = []; // 每行已占到的右端
  for (const it of items) {
    it.n.style.setProperty("--bw", `${it.bw}px`);
    it.n.classList.toggle("is-in", it.inside);
    let r = rows.findIndex((end) => end + DONE_GAP <= it.x);
    if (r < 0) r = rows.length;
    it.n.style.setProperty("--r", r);
    rows[r] = it.x + it.w;
    if (!it.inside && it.x + it.w > W + 8) { // 右内边距 8px 可以出界
      it.n.style.maxWidth = `${Math.max(it.bw + DONE_LABEL_GAP + 40, Math.floor(W + 8 - it.x))}px`;
      it.n.classList.add("is-edge");
    }
  }
  track.style.setProperty("--rows", Math.max(1, rows.length));
}

// ---------------------------------------------------------------- 专项列表
function projectRow(r) {
  const main = r.main;
  const ver = main ? (main.version ? `v${main.version}` : "主稿") : "尚无主稿";
  const cat = (r.title.match(/^【([^】]+)】/) || [])[1] || "";
  const title = cat ? r.title.slice(cat.length + 2) : r.title;
  const done = r.status === "done";
  // 行首状态图标：半实心圆＝进行中，实心圆打勾＝已完成（2026-12-21 本人要求区分两种状态）
  const MARK_ACTIVE = '<svg class="hb-proj-mark" viewBox="0 0 12 12" role="img" aria-label="进行中"><title>进行中</title><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 2.6a3.4 3.4 0 0 1 0 6.8z" fill="currentColor"/></svg>';
  const MARK_DONE = '<svg class="hb-proj-mark" viewBox="0 0 12 12" role="img" aria-label="已完成"><title>已完成</title><circle cx="6" cy="6" r="5.75" fill="currentColor"/><path class="ck" d="M3.6 6.1l1.6 1.6 3.2-3.3" fill="none" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return `<a class="hb-proj ${done ? "is-done" : "is-active"}" href="#/r/${esc(r.id)}" data-module="report-row" data-module-label="${esc(r.topic)}">
    <span class="hb-proj-main">
      <span class="hb-proj-title">${done ? MARK_DONE : MARK_ACTIVE}${cat ? `<span class="hb-cat">${esc(cat)}</span>` : ""}${esc(title)}</span>
      ${r.stage ? `<span class="hb-proj-stage" title="${esc(r.stage)}">${esc(r.stage)}</span>` : ""}
    </span>
    <span class="hb-proj-todo">${r.todos && r.status !== "done" ? `待办 ${num(r.todos)} 项` : ""}</span>
    <span class="hb-proj-ver num">${esc(ver)}${main ? ` · ${main.ext.toUpperCase()}` : ""}</span>
    <time class="hb-proj-time">${r.status === "done" ? num(r.start_date) : esc(relTime(r.mtime))}</time>
  </a>`;
}

export async function renderHome(app, { state, onCreate, onUpload }) {
  document.title = "一站式分析工作台";
  app.innerHTML = '<p class="loading">加载中…</p>';
  const empty = { items: [], suggest: null };
  let data, meta, weekly, biweekly, monthly, game, radar, flash, picks, box;
  try {
    [data, meta, weekly, biweekly, monthly, game, radar, flash, picks, box] = await Promise.all([
      api("reports"),
      api("meta").catch(() => ({})),
      api("periodic/weekly").catch(() => empty),
      api("periodic/biweekly").catch(() => empty),
      api("periodic/monthly").catch(() => empty),
      api("weekly-game").catch(() => ({ items: [], suggest: null, info: { exists: false } })), // 旧后端没有这个接口时不显示这条泳道
      api("radar").catch(() => null), // 旧后端没有这个接口时总览保持原样
      api("flash").catch(() => null),
      api("infobase/picks").catch(() => null), // 旧后端没有时按盖章候选显示
      api("submit-box").catch(() => null), // 交稿箱：实习生交来的周报、月报（旧后端没有时不显示）
    ]);
  } catch (e) {
    app.innerHTML = `<p class="error">总览没加载出来：${esc(e.message)}。确认工作台服务还在运行后刷新。</p>`;
    return;
  }
  const { reports } = data;
  const now = today();
  const all = { reports, weekly, biweekly, monthly, game, box };
  const agenda = buildAgenda(all, now);

  const hasRadar = !!radar?.repo?.exists;
  const flashHtml = waitingFlashHtml(flash);
  // 一屏布局（v1.20）：出稿节拍是这一页的主体，放左上；它下面左右两块：Projects（进行中、已完成合成一栏）和
  // Inbox（最近几条待筛线索，见 inbox-feed.js，放在原来「已完成」那一栏的位置，2026-12-18 本人定）。
  // 右边一列从上到下是 Ongoing（接下来要交的稿）、Weekly Picks（周报选稿）、Flash（等你处理的快讯）。
  // 2026-12-21 本人定：模块边缘对齐。页面是一张两列三行的网格：Cadence | Ongoing 一排（Ongoing 跟 Cadence 一样高），
  // 下面 Projects、Inbox | Weekly Picks（拉到底，列两个栏目的候选标题，见 picks-home.js）、Flash 一排。
  // 模块标题用英文，中文名留在 title 里。窗口够大时整页不滚动；窗口小时退回上下排列。
  const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const DAYNAME = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const inbox = hasRadar ? inboxFeedHtml(radar) : radar && !radar.repo.exists ? `<section class="hb-block hb-inbox" aria-labelledby="hb-rd-h">
          <h2 id="hb-rd-h" title="线索">Inbox</h2>${noRepoHtml(radar.repo)}
        </section>` : "";
  app.innerHTML = `
    <div class="hb hb-fit" data-module="home" data-module-label="总览" data-source="app/static/home.js#renderHome">
      <header class="hb-head">
        <h1 title="${now.getMonth() + 1} 月 ${now.getDate()} 日 ${WEEKDAY[now.getDay()].replace("周", "星期")}">${DAYNAME[now.getDay()]}, ${MONTH[now.getMonth()]} ${now.getDate()}</h1>
        ${meta.isolated ? `<p class="hb-test" title="${esc(meta.reports_root)}">测试模式，读的是报告副本</p>` : ""}
      </header>
      <section class="hb-block hb-rail-block" aria-labelledby="hb-cr-h">
        <h2 id="hb-cr-h" title="出稿节拍">Cadence</h2>
        ${buildRail(all, now)}
      </section>
      <section class="hb-block hb-agenda-block hb-col-side" aria-labelledby="hb-next-h">
        <h2 id="hb-next-h" title="接下来要交的稿">Ongoing</h2>
        <div class="hb-fill">${agendaHtml(agenda, now)}</div>
      </section>
        <div class="hb-lower">
        <section class="hb-block hb-proj-block" id="hb-projects" aria-labelledby="hb-proj-h">
          <div class="hb-block-head">
            <h2 id="hb-proj-h" title="专项">Projects <span class="hb-h-sub" data-proj-count></span></h2>
            <label class="hb-search" aria-label="筛选专项">
              <input type="search" id="home-search" placeholder="筛选专项名称或阶段" value="${esc(state.homeQuery)}" autocomplete="off">
              <kbd>/</kbd>
            </label>
          </div>
          <div class="hb-fill" id="home-lists"></div>
        </section>
        ${inbox}
        </div>
      <div class="hb-zone hb-side hb-col-side">
        ${hasRadar ? `<section class="hb-block hb-picks-block" aria-labelledby="hb-slot-h">
          <div class="hb-block-head"><h2 id="hb-slot-h" title="本期周报选稿">Weekly Picks${radar.issue.no ? ` <span class="hb-h-sub">No. ${num(radar.issue.no)}</span>` : ""}</h2><a href="#/p/weekly/pick">去选稿</a></div>
          <div class="hb-fill" data-slots>${picksHomeHtml(picks, radar)}</div>
        </section>` : ""}
        ${flashHtml ? `<section class="hb-block hb-flash-block" aria-labelledby="hb-flash-h">
          <div class="hb-block-head"><h2 id="hb-flash-h" title="等你处理的快讯">Flash</h2><a href="#/f">全部快讯</a></div>
          <div class="hb-fill">${flashHtml}</div>
        </section>` : ""}
      </div>
    </div>`;

  const again = () => renderHome(app, { state, onCreate, onUpload });
  bindSync(app, again);
  // Inbox 里定了去向或撤回后：只刷新 Weekly Picks 和顶栏的待筛条数，不重画整页
  const refreshSlots = async () => {
    refreshBadge();
    const slot = app.querySelector("[data-slots]");
    if (!slot) return;
    const [r2, p2] = await Promise.all([api("radar").catch(() => null), api("infobase/picks").catch(() => null)]);
    if (r2 && slot.isConnected) slot.innerHTML = picksHomeHtml(p2, r2);
  };
  if (hasRadar) bindInboxFeed(app, radar, { onChange: refreshSlots });
  // Weekly Picks 的格子上点叉：撤回这条线索的去向，它回到 Inbox
  app.querySelector("[data-slots]")?.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-pick-rm]");
    if (!b || b.disabled) return;
    b.disabled = true;
    try {
      await send("radar/undo", { key: b.dataset.pickRm });
    } catch (err) {
      b.disabled = false;
      return toast(err.message, "error");
    }
    toast("已移出周报候选，这条回到了 Inbox");
    await refreshSlots();
    app.dispatchEvent(new CustomEvent("ibx:refresh"));
  });

  const rail = app.querySelector(".hb-rail");
  if (rail) {
    layoutDoneNodes(rail);
    document.fonts?.ready.then(() => rail.isConnected && layoutDoneNodes(rail));
    const body = rail.querySelector(".cr-done");
    if (body && "ResizeObserver" in window) {
      let lastW = body.clientWidth;
      let lastMax = getComputedStyle(body).getPropertyValue("--done-max");
      new ResizeObserver(() => {
        const max = getComputedStyle(body).getPropertyValue("--done-max");
        if (body.clientWidth !== lastW || max !== lastMax) {
          lastW = body.clientWidth;
          lastMax = max;
          layoutDoneNodes(rail);
        }
      }).observe(body);
    }
  }

  const paint = () => {
    const mount = document.getElementById("home-lists");
    if (!mount) return;
    const q = state.homeQuery.trim().toLowerCase();
    const match = (r) => !q || `${r.title} ${r.topic} ${r.stage || ""}`.toLowerCase().includes(q);
    const active = reports.filter((r) => r.status === "active" && match(r));
    const done = reports.filter((r) => r.status === "done" && match(r));
    const count = app.querySelector("[data-proj-count]");
    if (count) count.textContent = [active.length && `${active.length} 进行中`, done.length && `${done.length} 已完成`].filter(Boolean).join(" · ");
    if (!active.length && !done.length) {
      mount.innerHTML = `<p class="hb-clear">${q ? `没有名称或阶段里带「${esc(state.homeQuery)}」的专项。` : "还没有专项。点右上角「新建」开一个。"}</p>`;
      return;
    }
    // 进行中、已完成合成一栏（2026-12-18 本人定，原来是并排两栏）：进行中在上，已完成接在下面
    mount.innerHTML = `
      ${active.length ? `<div class="hb-projs">${active.map(projectRow).join("")}</div>` : ""}
      ${done.length ? `<div class="hb-projs is-done">${done.map(projectRow).join("")}</div>` : ""}`;
  };
  paint();
  document.getElementById("home-search")?.addEventListener("input", (e) => {
    state.homeQuery = e.target.value;
    paint();
  });
  app.querySelector(".hb").addEventListener("click", (e) => {
    const b = e.target.closest("[data-create]");
    if (b) onCreate(b.dataset.create);
    if (e.target.closest("[data-wg-upload]")) onUpload?.();
  });
  // 节拍轨在窄屏横向滚动：默认滚到今天
  const sc = app.querySelector(".cr-scroll");
  if (sc && sc.scrollWidth > sc.clientWidth) sc.scrollLeft = sc.scrollWidth;
}
