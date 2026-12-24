// 一键润色（v1.38）：稿件页选中一句或一段，按项目写作规范改写，改动照常按修订模式标出，由本人接受或拒绝。
// - 入口在 app.js 的划词浮条（「一键润色」按钮；编辑模式下浮条只有这一个按钮）。主稿、过程资料子页面、周报等稿件页共用。
// - 做法：后端 POST reports/<id>/polish 现读规范文件并拼好改写请求（见 app/polish.py）；这里开一段不绑定稿件的只读对话
//   （和 Side Question 同一种，用稿件页当前选的 Agent），拿到改写稿后经 reports/<id>/block 写回（写入前自动快照），
//   再让 app.js 的 refreshDoc 按修订模式标出。拒绝即恢复原文。
// - 以所在的整块正文为单位送改，只要求模型改选中的部分；同一页面里对话复用，写作规范只在第一次带上。
import { api, send, toast } from "./util.js";

const OPEN = "<<<POLISHED", CLOSE = "POLISHED>>>";
const TURN_TIMEOUT = 240000;
const CHAT_MAX_USES = 8; // 用满后换一段新对话，免得前面的段落影响后面的改法
let hooks = null;
let chat = null; // { id, agent, es, rulesKey, uses }
let run = null;  // 正在进行的一次润色
let observer = null;

export function initPolish(h) {
  hooks = h;
  window.addEventListener("pagehide", () => closeChat(true));
}

// 选区落在正文的哪几块上：返回 { start, end }（Markdown 行号），不在可改的正文块里返回 null
export function polishTarget(range) {
  const paper = document.getElementById("paper");
  if (!paper || !range) return null;
  const top = (node, offset, isEnd) => {
    if (node === paper) return paper.children[isEnd ? Math.max(0, offset - 1) : offset] || null;
    let el = node.nodeType === 1 ? node : node.parentElement;
    while (el && el.parentElement !== paper) el = el.parentElement;
    return el;
  };
  let a = top(range.startContainer, range.startOffset, false);
  let b = top(range.endContainer, range.endOffset, true);
  if (!a || !b) return null;
  // 三击选整段时，选区末尾会落在下一块的开头
  if (b !== a && range.endContainer !== paper && range.endOffset === 0 && range.toString().trim()) {
    const probe = document.createRange();
    probe.setStart(b, 0);
    probe.setEnd(range.endContainer, range.endOffset);
    if (!probe.toString().trim()) b = b.previousElementSibling || b;
  }
  const kids = [...paper.children];
  const ia = kids.indexOf(a), ib = kids.indexOf(b);
  if (ia < 0 || ib < ia) return null;
  let start = Infinity, end = 0;
  for (const el of kids.slice(ia, ib + 1)) {
    if (el.classList.contains("wb-diff-card") || el.classList.contains("wb-polish-bar")) return null;
    if (el.hidden) continue;
    const s = Number(el.dataset.srcStart), e = Number(el.dataset.srcEnd || el.dataset.srcStart);
    if (!s) return null;
    start = Math.min(start, s);
    end = Math.max(end, e);
  }
  return end ? { start, end } : null;
}

export function disposePolish() {
  if (run) run.cancel("已离开这份稿件");
  closeChat();
}

function closeChat(keepalive = false) {
  if (!chat) return;
  chat.es?.close();
  const id = chat.id;
  chat = null;
  if (keepalive) {
    fetch(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true, headers: { "X-Workbench": "1" } }).catch(() => {});
  } else {
    send(`chats/${id}`, {}, "DELETE").catch(() => {});
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rangeLabel = (t) => (t.start === t.end ? `第 ${t.start} 行` : `第 ${t.start}–${t.end} 行`);

function blocksOf(t) {
  const paper = document.getElementById("paper");
  if (!paper) return [];
  return [...paper.children].filter((el) => {
    const s = Number(el.dataset?.srcStart);
    return s && s >= t.start && Number(el.dataset.srcEnd || s) <= t.end;
  });
}

// 状态条插在被润色的那块正文上方，随正文滚动；正文重渲染后补回来
function markBusy() {
  if (!run) return;
  const paper = document.getElementById("paper");
  if (!paper) return;
  const blocks = blocksOf(run.target);
  blocks.forEach((b) => b.classList.add("wb-polishing"));
  if (run.bar.isConnected && run.bar.parentElement === paper) return;
  const anchor = blocks[0] || [...paper.children].find((el) => Number(el.dataset?.srcStart) >= run.target.start);
  if (anchor) paper.insertBefore(run.bar, anchor);
  else paper.appendChild(run.bar);
}

function clearBusy() {
  observer?.disconnect();
  observer = null;
  document.querySelectorAll("#paper .wb-polishing").forEach((b) => b.classList.remove("wb-polishing"));
  document.querySelectorAll(".wb-polish-bar").forEach((b) => b.remove());
}

function setStatus(text) {
  if (run) run.bar.querySelector("[data-pl-text]").textContent = text;
}

async function ensureChat(agent) {
  if (chat && (chat.agent !== agent || chat.uses >= CHAT_MAX_USES)) closeChat();
  if (chat) return chat;
  const { chat: c } = await send("chats", { agent, report: null });
  const mine = { id: c.id, agent, es: null, rulesKey: "", uses: 0 };
  chat = mine;
  const t0 = Date.now();
  for (;;) {
    const d = await api(`chats/${mine.id}`);
    if (d.chat.status === "ready") break;
    if (d.chat.status === "error") throw new Error(d.chat.error || "Agent 连接失败");
    if (Date.now() - t0 > 60000) throw new Error("Agent 连接超时");
    if (run?.cancelled) throw new Error("cancelled");
    await sleep(400);
  }
  mine.es = new EventSource(`/api/chats/${encodeURIComponent(mine.id)}/events?after=0`);
  mine.es.onmessage = (m) => {
    let ev;
    try { ev = JSON.parse(m.data); } catch { return; }
    const r = run;
    if (!r || !r.listening || chat !== mine) return;
    if (ev.type === "message") {
      r.buf += ev.text || "";
      setStatus(`正在改写${rangeLabel(r.target)}…`);
    } else if (ev.type === "permission") {
      // 润色不需要动用任何工具：一律不批，直接停掉这一轮
      send(`chats/${mine.id}/permission`, { id: ev.id, optionId: null }).catch(() => {});
      r.fail(new Error("Agent 想动用工具而不是直接改写，已停止。请重试，或换一个 Agent"));
    } else if (ev.type === "error") {
      r.fail(new Error(ev.message || "Agent 出错"));
    } else if (ev.type === "turn_end") {
      if (ev.stopReason === "error") r.fail(new Error("Agent 出错"));
      else r.done();
    }
  };
  return mine;
}

export function parsePolished(raw) {
  let text = String(raw || "");
  const a = text.lastIndexOf(OPEN);
  if (a >= 0) {
    const b = text.indexOf(CLOSE, a);
    text = text.slice(a + OPEN.length, b >= 0 ? b : undefined);
  }
  text = text.replace(/\r\n/g, "\n").replace(/^\s*\n/, "").replace(/\s+$/, "");
  const fence = text.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (fence) text = fence[1];
  return text.replace(/^\n+/, "").replace(/\s+$/, "");
}

// 原文里的数字（含小数、百分号）在润色稿里一个都不能少；少了就提醒本人接受前核对
export function missingNumbers(before, after) {
  const count = (s) => {
    const m = new Map();
    for (const n of s.match(/\d+(?:[.,]\d+)*%?/g) || []) m.set(n, (m.get(n) || 0) + 1);
    return m;
  };
  const b = count(before), a = count(after);
  return [...b].filter(([n, c]) => (a.get(n) || 0) < c).map(([n]) => n);
}

export async function runPolish(target, selected) {
  const state = hooks?.state;
  const r = state?.report, doc = state?.doc;
  if (!r || !doc?.editable || !target) return;
  if (run) return toast("上一段还在润色，等它结束或先点「取消」", "error");
  window.getSelection()?.removeAllRanges();

  const bar = document.createElement("div");
  bar.className = "wb-polish-bar";
  bar.setAttribute("role", "status");
  bar.innerHTML = '<span class="wb-polish-spin" aria-hidden="true"></span><span data-pl-text></span><button type="button" data-pl-cancel>取消</button>';
  const me = { target, bar, buf: "", listening: false, cancelled: false, done: () => {}, fail: () => {}, cancel: () => {} };
  run = me;
  me.cancel = (why) => {
    me.cancelled = true;
    if (me.listening && chat) send(`chats/${chat.id}/cancel`).catch(() => {});
    me.fail(new Error(why || "cancelled"));
  };
  bar.querySelector("[data-pl-cancel]").addEventListener("click", () => me.cancel());
  setStatus(`正在润色${rangeLabel(target)}…`);
  markBusy();
  const paper = document.getElementById("paper");
  if (paper) {
    observer = new MutationObserver(() => { if (run === me) markBusy(); });
    observer.observe(paper, { childList: true });
  }

  const file = doc.file;
  try {
    // 编辑模式下先让正在改的那一块落盘，再取原文
    if (state.editing && document.activeElement?.closest?.("#paper")) {
      document.activeElement.blur();
      await sleep(450);
    }
    const brief = await send(`reports/${r.id}/polish`, { file, start: target.start, end: target.end, selected });
    if (me.cancelled) throw new Error("cancelled");
    setStatus("正在连接 Agent…");
    const agent = state.panel?.agentId || "claude";
    const c = await ensureChat(agent);
    if (me.cancelled) throw new Error("cancelled");
    setStatus(`正在润色${rangeLabel(target)}…`);
    const turn = new Promise((resolve, reject) => { me.done = resolve; me.fail = reject; });
    me.listening = true;
    const timer = setTimeout(() => me.cancel("润色超过 4 分钟没有结果，已停止"), TURN_TIMEOUT);
    try {
      await send(`chats/${c.id}/prompt`, { text: brief.task, context: c.rulesKey === brief.rules_key ? "" : brief.rules });
      c.rulesKey = brief.rules_key;
      c.uses += 1;
      await turn;
    } finally {
      clearTimeout(timer);
      me.listening = false;
    }
    const polished = parsePolished(me.buf);
    if (!polished) throw new Error("没有拿到润色结果，请重试");
    if (polished.length > brief.source.length * 3 + 400) throw new Error("润色结果比原文长出太多，没有写入。请缩小选区重试");
    if (state.report?.id !== r.id || state.doc?.file !== file) return;
    if (polished === brief.source.replace(/\s+$/, "")) {
      toast("这段已经符合写作规范，没有改动", "ok");
      return;
    }
    const res = await send(`reports/${r.id}/block`, { file, sha: brief.sha, start: target.start, end: target.end, source: polished });
    clearBusy();
    run = null;
    if (!res.changed) return toast("这段已经符合写作规范，没有改动", "ok");
    await hooks.refreshDoc({ quiet: true, trackDiff: true });
    const lost = missingNumbers(brief.source, polished);
    if (lost.length) {
      toast(`已润色并按修订模式标出。润色稿里少了数字 ${lost.slice(0, 6).join("、")}，接受前请核对`, "error");
    } else {
      toast("已润色，改动按修订模式标出，可逐处接受或拒绝", "ok");
    }
    // 滚到这处修订
    const blk = document.querySelector(`#paper [data-src-start="${target.start}"]`);
    let card = blk;
    while (card && !card.classList.contains("wb-diff-card")) card = card.previousElementSibling;
    const box = (card || blk)?.getBoundingClientRect();
    if (box && (box.top < 70 || box.top > innerHeight - 120)) (card || blk).scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (e) {
    const msg = e?.message || "";
    if (msg === "cancelled") toast("已取消润色，稿件没有改动");
    else if (e?.status === 409) toast("润色期间稿件被改过，这次结果没有写入。请重新选中再润色", "error");
    else toast(msg ? `润色没有完成：${msg}` : "润色没有完成", "error");
    if (e?.status !== 409 && e?.status !== 400 && e?.status !== 403) closeChat(); // 这段对话可能停在半路，下次重开
  } finally {
    if (run === me) {
      clearBusy();
      run = null;
    }
  }
}
