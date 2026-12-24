// 专项分析工作台｜图表编辑器：在稿件预览里直接拖动、缩放 SVG 图表的圆圈，改图中文字，保存写回 assets/*.svg
// 适用：SVG 带 g.editable-node（data-id / data-x / data-y / data-r / data-anchor / data-name）或 text.editable-text（data-text-id）。
// 连线 path 带 data-from / data-to / data-bend 时，节点移动后按生成脚本同一公式重算。
// 入口：鼠标移到正文 SVG 图上，右上角出现「编辑图表」；只在可编辑稿件（进行中 + 最新版 Markdown）显示。
// 保存：POST /api/reports/<id>/svg，服务端先快照再原子写，并把本次改动合并进 数据/<图名>.layout.json 供生成脚本读取。
import { api, send, esc, toast } from "./util.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const ANCHORS = [
  ["start", "右侧"],
  ["end", "左侧"],
  ["top", "上方"],
  ["bottom", "下方"],
  ["middle", "圆心"],
];

let ctx = null; // { getContext, onSaved }
let btn = null;
let hoverImg = null;
let hideTimer = 0;

// 与生成脚本 label_xy() 保持一致
function labelXY(x, y, r, anchor) {
  const pad = r + 7;
  if (anchor === "start") return [x + pad, y + 4, "start"];
  if (anchor === "end") return [x - pad, y + 4, "end"];
  if (anchor === "top") return [x, y - pad - 2, "middle"];
  if (anchor === "bottom") return [x, y + pad + 11, "middle"];
  return [x, y + 4, "middle"];
}

// 与生成脚本 connector_d() 保持一致
function connectorD(a, b, bend) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist, uy = dy / dist;
  const sx = a.x + ux * (a.r + 6), sy = a.y + uy * (a.r + 6);
  const ex = b.x - ux * (b.r + 8), ey = b.y - uy * (b.r + 8);
  const mx = (sx + ex) / 2, my = (sy + ey) / 2;
  const qx = mx - uy * bend, qy = my + ux * bend;
  const f = (n) => n.toFixed(1);
  return `M ${f(sx)} ${f(sy)} Q ${f(qx)} ${f(qy)} ${f(ex)} ${f(ey)}`;
}

const r1 = (n) => Math.round(n * 10) / 10;

function svgRelPath(img, reportId) {
  try {
    const u = new URL(img.getAttribute("src"), location.href);
    const prefix = `/files/${reportId}/`;
    const p = decodeURIComponent(u.pathname);
    const pre = decodeURIComponent(prefix);
    if (u.origin !== location.origin || !p.startsWith(pre) || !/\.svg$/i.test(p)) return null;
    return p.slice(pre.length);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ 悬停按钮
function placeButton(img) {
  const rc = img.getBoundingClientRect();
  btn.style.top = `${Math.max(8, rc.top + 10)}px`;
  btn.style.left = `${rc.right - btn.offsetWidth - 10}px`;
}

function onOver(e) {
  const img = e.target.closest?.("#paper img");
  if (img) {
    const c = ctx.getContext();
    if (!c?.editable || !svgRelPath(img, c.reportId)) return;
    clearTimeout(hideTimer);
    hoverImg = img;
    btn.hidden = false;
    placeButton(img);
    return;
  }
  if (e.target === btn || btn.contains(e.target)) {
    clearTimeout(hideTimer);
    return;
  }
  if (!btn.hidden) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { btn.hidden = true; hoverImg = null; }, 250);
  }
}

export function initChartEditor(opts) {
  ctx = opts;
  btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ced-launch";
  btn.hidden = true;
  btn.textContent = "编辑图表";
  btn.title = "拖动圆圈、调大小、改图中文字，保存写回 SVG";
  document.body.appendChild(btn);
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const c = ctx.getContext();
    const rel = hoverImg && svgRelPath(hoverImg, c?.reportId);
    btn.hidden = true;
    if (rel) openEditor(c.reportId, rel, hoverImg.getAttribute("alt") || rel);
  });
  document.addEventListener("pointerover", onOver);
  window.addEventListener("scroll", () => { btn.hidden = true; }, { capture: true, passive: true });
}

// ------------------------------------------------------------------ 编辑器
async function openEditor(reportId, rel, caption) {
  let data;
  try {
    data = await api(`reports/${reportId}/svg?path=${encodeURIComponent(rel)}`);
  } catch (e) {
    return toast(e.message, "error");
  }
  const doc = new DOMParser().parseFromString(data.text, "image/svg+xml");
  if (doc.querySelector("parsererror") || doc.documentElement.localName !== "svg") {
    return toast("SVG 解析失败，无法编辑", "error");
  }

  const dlg = document.createElement("dialog");
  dlg.className = "ced";
  dlg.setAttribute("aria-label", "图表编辑器");
  dlg.innerHTML = `
    <header class="ced-head">
      <div class="ced-title"><strong>编辑图表</strong><span>${esc(caption)}</span></div>
      <div class="ced-actions">
        <button type="button" class="btn" data-act="undo" title="撤销（⌘Z）" disabled>撤销</button>
        <button type="button" class="btn" data-act="reset" title="恢复到打开编辑器时的样子" disabled>全部还原</button>
        <span class="divider" aria-hidden="true"></span>
        <button type="button" class="btn" data-act="close">取消</button>
        <button type="button" class="btn primary" data-act="save" title="保存（⌘S）" disabled>保存</button>
      </div>
    </header>
    <div class="ced-body">
      <div class="ced-stage" data-stage></div>
      <aside class="ced-side" data-side></aside>
    </div>
    <footer class="ced-foot">拖动圆圈移动；拖圆圈右侧小圆点或用 [ ] 调大小；方向键微调（⇧ 加大步长）；点图中文字可改字。保存后写回 <code>${esc(data.path)}</code>，改动同时记到 <code>${esc(data.layout_path)}</code>，重跑生成脚本不会被冲掉。</footer>`;
  document.body.appendChild(dlg);

  const stage = dlg.querySelector("[data-stage]");
  const side = dlg.querySelector("[data-side]");
  const svg = document.importNode(doc.documentElement, true);
  stage.appendChild(svg);

  // 状态
  const nodes = {};
  const texts = {};
  svg.querySelectorAll("g.editable-node").forEach((g) => {
    const d = g.dataset;
    if (!d.id) return;
    nodes[d.id] = {
      x: parseFloat(d.x), y: parseFloat(d.y), r: parseFloat(d.r),
      anchor: d.anchor || "start", name: d.name || g.querySelector("text.node-label")?.textContent || d.id,
    };
  });
  svg.querySelectorAll("text.editable-text").forEach((t) => {
    if (t.dataset.textId) texts[t.dataset.textId] = t.textContent;
  });
  const orig = JSON.parse(JSON.stringify({ nodes, texts }));
  const undo = [];
  let selected = null; // {type:'node'|'text', id}
  let drag = null;
  let saving = false;

  const vb = svg.viewBox.baseVal;
  const bounds = vb && vb.width ? { x0: vb.x, y0: vb.y, x1: vb.x + vb.width, y1: vb.y + vb.height }
    : { x0: 0, y0: 0, x1: +svg.getAttribute("width") || 1000, y1: +svg.getAttribute("height") || 800 };

  // 选中指示（保存时剔除）
  const ui = document.createElementNS(SVG_NS, "g");
  ui.setAttribute("class", "ced-ui");
  ui.innerHTML = `<circle class="ced-ring" fill="none" stroke="#c2371f" stroke-width="1.6" stroke-dasharray="4,3" pointer-events="none"/>
    <circle class="ced-handle" r="5.5" fill="#ffffff" stroke="#c2371f" stroke-width="2"/>
    <rect class="ced-tbox" fill="none" stroke="#c2371f" stroke-width="1.2" stroke-dasharray="3,3" pointer-events="none"/>`;
  svg.appendChild(ui);
  const ring = ui.querySelector(".ced-ring");
  const handle = ui.querySelector(".ced-handle");
  const tbox = ui.querySelector(".ced-tbox");

  const nodeEl = (id) => svg.querySelector(`g.editable-node[data-id="${CSS.escape(id)}"]`);
  const textEl = (id) => svg.querySelector(`text.editable-text[data-text-id="${CSS.escape(id)}"]`);

  function renderNode(id) {
    const n = nodes[id];
    const g = nodeEl(id);
    if (!g) return;
    Object.assign(g.dataset, { x: String(r1(n.x)), y: String(r1(n.y)), r: String(r1(n.r)), anchor: n.anchor, name: n.name });
    const c = g.querySelector("circle.node-circle") || g.querySelector("circle");
    if (c) {
      c.setAttribute("cx", r1(n.x).toFixed(1));
      c.setAttribute("cy", r1(n.y).toFixed(1));
      c.setAttribute("r", r1(n.r).toFixed(1));
    }
    const lbl = g.querySelector("text.node-label");
    if (lbl) {
      const [lx, ly, ta] = labelXY(n.x, n.y, n.r, n.anchor);
      lbl.setAttribute("x", lx.toFixed(1));
      lbl.setAttribute("y", ly.toFixed(1));
      lbl.setAttribute("text-anchor", ta);
      lbl.textContent = n.name;
    }
    svg.querySelectorAll("path[data-from][data-to]").forEach((p) => {
      const a = nodes[p.dataset.from], b = nodes[p.dataset.to];
      if (a && b && (p.dataset.from === id || p.dataset.to === id)) {
        p.setAttribute("d", connectorD(a, b, parseFloat(p.dataset.bend || "0")));
      }
    });
  }

  function renderText(id) {
    const t = textEl(id);
    if (t) t.textContent = texts[id];
  }

  function renderSelection() {
    ring.style.display = handle.style.display = tbox.style.display = "none";
    if (selected?.type === "node") {
      const n = nodes[selected.id];
      ring.setAttribute("cx", n.x); ring.setAttribute("cy", n.y); ring.setAttribute("r", n.r + 4);
      handle.setAttribute("cx", n.x + n.r + 4); handle.setAttribute("cy", n.y);
      ring.style.display = handle.style.display = "";
    } else if (selected?.type === "text") {
      const t = textEl(selected.id);
      if (t) {
        const bb = t.getBBox();
        tbox.setAttribute("x", bb.x - 3); tbox.setAttribute("y", bb.y - 2);
        tbox.setAttribute("width", bb.width + 6); tbox.setAttribute("height", bb.height + 4);
        const tr = t.getAttribute("transform");
        if (tr) tbox.setAttribute("transform", tr); else tbox.removeAttribute("transform");
        tbox.style.display = "";
      }
    }
  }

  function changedLayout() {
    const out = { nodes: {}, texts: {} };
    for (const [id, n] of Object.entries(nodes)) {
      const o = orig.nodes[id];
      const diff = {};
      for (const k of ["x", "y", "r"]) if (r1(n[k]) !== r1(o[k])) diff[k] = r1(n[k]);
      if (n.anchor !== o.anchor) diff.anchor = n.anchor;
      if (n.name !== o.name) diff.name = n.name;
      if (Object.keys(diff).length) out.nodes[id] = diff;
    }
    for (const [id, t] of Object.entries(texts)) if (t !== orig.texts[id]) out.texts[id] = t;
    return out;
  }

  function isDirty() {
    const c = changedLayout();
    return Object.keys(c.nodes).length + Object.keys(c.texts).length > 0;
  }

  function refreshButtons() {
    const dirty = isDirty();
    dlg.querySelector('[data-act="save"]').disabled = !dirty || saving;
    dlg.querySelector('[data-act="reset"]').disabled = !dirty;
    dlg.querySelector('[data-act="undo"]').disabled = !undo.length;
  }

  function pushUndo() {
    undo.push(JSON.stringify({ nodes, texts }));
    if (undo.length > 200) undo.shift();
  }

  function restore(snap) {
    const s = JSON.parse(snap);
    for (const id of Object.keys(nodes)) { nodes[id] = s.nodes[id]; renderNode(id); }
    for (const id of Object.keys(texts)) { texts[id] = s.texts[id]; renderText(id); }
    renderSelection();
    renderSide();
    refreshButtons();
  }

  function renderSide() {
    if (!selected) {
      const count = Object.keys(nodes).length, tcount = Object.keys(texts).length;
      const ch = changedLayout();
      const nc = Object.keys(ch.nodes).length, tc = Object.keys(ch.texts).length;
      side.innerHTML = `<p class="ced-empty">点一个圆圈或图中文字开始编辑。</p>
        <p class="ced-meta">本图可编辑：${count} 个节点、${tcount} 处文字。</p>
        ${nc || tc ? `<p class="ced-meta ced-changed">未保存：${nc} 个节点、${tc} 处文字有改动。</p>` : ""}`;
      return;
    }
    if (selected.type === "node") {
      const n = nodes[selected.id];
      const o = orig.nodes[selected.id];
      side.innerHTML = `
        <h4>${esc(n.name)}</h4>
        <p class="ced-meta">节点 ID：<code>${esc(selected.id)}</code></p>
        <label class="ced-field"><span>名称</span><input type="text" data-k="name" value="${esc(n.name)}"></label>
        <div class="ced-grid">
          <label class="ced-field"><span>横 x</span><input type="number" step="1" data-k="x" value="${r1(n.x)}"></label>
          <label class="ced-field"><span>纵 y</span><input type="number" step="1" data-k="y" value="${r1(n.y)}"></label>
        </div>
        <label class="ced-field"><span>半径 r：<b data-rv>${r1(n.r)}</b></span><input type="range" min="2" max="80" step="0.5" data-k="r" value="${r1(n.r)}"></label>
        <label class="ced-field"><span>标签位置</span><select data-k="anchor">${ANCHORS.map(([v, l]) => `<option value="${v}" ${v === n.anchor ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        <p class="ced-meta">打开时：x ${r1(o.x)}，y ${r1(o.y)}，r ${r1(o.r)}</p>
        <button type="button" class="btn" data-act="node-reset">还原此节点</button>`;
    } else {
      side.innerHTML = `
        <h4>图中文字</h4>
        <p class="ced-meta">文字 ID：<code>${esc(selected.id)}</code></p>
        <label class="ced-field"><span>内容</span><textarea rows="5" data-k="text">${esc(texts[selected.id])}</textarea></label>
        <button type="button" class="btn" data-act="text-reset">还原此文字</button>`;
    }
  }

  function select(sel) {
    selected = sel;
    renderSelection();
    renderSide();
  }

  function toSvg(e) {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // 拖动
  svg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const p = toSvg(e);
    if (e.target === handle && selected?.type === "node") {
      pushUndo();
      drag = { mode: "resize", id: selected.id };
    } else {
      const g = e.target.closest("g.editable-node");
      const t = e.target.closest("text.editable-text");
      if (g) {
        const id = g.dataset.id;
        select({ type: "node", id });
        pushUndo();
        drag = { mode: "move", id, dx: p.x - nodes[id].x, dy: p.y - nodes[id].y, moved: false };
      } else if (t) {
        select({ type: "text", id: t.dataset.textId });
        side.querySelector("textarea")?.focus();
        return;
      } else {
        select(null);
        return;
      }
    }
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const p = toSvg(e);
    const n = nodes[drag.id];
    if (drag.mode === "move") {
      n.x = r1(clamp(p.x - drag.dx, bounds.x0, bounds.x1));
      n.y = r1(clamp(p.y - drag.dy, bounds.y0, bounds.y1));
      drag.moved = true;
    } else {
      n.r = r1(clamp(Math.hypot(p.x - n.x, p.y - n.y) - 4, 2, 80));
    }
    renderNode(drag.id);
    renderSelection();
  });
  const endDrag = () => {
    if (!drag) return;
    if (drag.mode === "move" && !drag.moved) undo.pop();
    drag = null;
    renderSide();
    refreshButtons();
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);

  // 侧栏输入
  side.addEventListener("focusin", (e) => {
    if (e.target.matches("[data-k]")) pushUndo();
  });
  side.addEventListener("input", (e) => {
    const k = e.target.dataset.k;
    if (!k || !selected) return;
    if (selected.type === "text") {
      texts[selected.id] = e.target.value.replace(/\s*\n\s*/g, " ");
      renderText(selected.id);
    } else {
      const n = nodes[selected.id];
      if (k === "name") n.name = e.target.value;
      else if (k === "anchor") n.anchor = e.target.value;
      else {
        const v = parseFloat(e.target.value);
        if (!Number.isFinite(v)) return;
        n[k] = k === "r" ? clamp(v, 2, 80) : clamp(v, k === "x" ? bounds.x0 : bounds.y0, k === "x" ? bounds.x1 : bounds.y1);
        if (k === "r") side.querySelector("[data-rv]").textContent = r1(n.r);
      }
      renderNode(selected.id);
    }
    renderSelection();
    refreshButtons();
  });
  side.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "node-reset" && selected?.type === "node") {
      pushUndo();
      nodes[selected.id] = { ...orig.nodes[selected.id] };
      renderNode(selected.id);
    } else if (act === "text-reset" && selected?.type === "text") {
      pushUndo();
      texts[selected.id] = orig.texts[selected.id];
      renderText(selected.id);
    } else return;
    renderSelection();
    renderSide();
    refreshButtons();
  });

  // 键盘
  dlg.addEventListener("keydown", (e) => {
    const inField = e.target.closest("input, textarea, select");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      return save();
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !inField) {
      e.preventDefault();
      if (undo.length) restore(undo.pop());
      return;
    }
    if (inField || selected?.type !== "node") return;
    const n = nodes[selected.id];
    const step = e.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) {
      pushUndo();
      n.x = r1(clamp(n.x + moves[e.key][0], bounds.x0, bounds.x1));
      n.y = r1(clamp(n.y + moves[e.key][1], bounds.y0, bounds.y1));
    } else if (e.key === "[" || e.key === "]") {
      pushUndo();
      n.r = r1(clamp(n.r + (e.key === "]" ? 0.5 : -0.5) * (e.shiftKey ? 4 : 1), 2, 80));
    } else return;
    e.preventDefault();
    renderNode(selected.id);
    renderSelection();
    renderSide();
    refreshButtons();
  });

  // 纵向次序变化提醒：纵轴往往对应实测得分，保存前确认
  function flippedPairs() {
    const ids = Object.keys(nodes);
    const out = [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i], b = ids[j];
        const o = Math.sign(orig.nodes[a].y - orig.nodes[b].y), c = Math.sign(nodes[a].y - nodes[b].y);
        if (o && c && o !== c) {
          const hi = c < 0 ? a : b, lo = c < 0 ? b : a;
          out.push(`「${nodes[hi].name}」现在高于「${nodes[lo].name}」`);
        }
      }
    }
    return out;
  }

  function serialize() {
    const clone = svg.cloneNode(true);
    clone.querySelectorAll(".ced-ui").forEach((el) => el.remove());
    clone.classList.remove("ced-svg");
    if (!clone.getAttribute("class")) clone.removeAttribute("class");
    let s = new XMLSerializer().serializeToString(clone);
    if (!/\sxmlns="/.test(s.slice(0, 400))) s = s.replace("<svg", `<svg xmlns="${SVG_NS}"`);
    return s;
  }

  async function save() {
    if (saving || !isDirty()) return;
    const flips = flippedPairs();
    if (flips.length && !confirm(`纵向上下次序有变化（纵轴若代表实测得分，请先核对）：\n\n${flips.slice(0, 8).join("\n")}${flips.length > 8 ? `\n……共 ${flips.length} 处` : ""}\n\n仍然保存吗？`)) return;
    saving = true;
    refreshButtons();
    try {
      const res = await send(`reports/${reportId}/svg`, { path: data.path, sha: data.sha, svg: serialize(), layout: changedLayout() });
      data.sha = res.sha;
      toast(`图表已保存${res.layout_path ? `，布局记到 ${res.layout_path}` : ""}`);
      force = true;
      dlg.close();
      ctx.onSaved?.();
    } catch (e) {
      toast(e.message, "error");
    } finally {
      saving = false;
      if (dlg.isConnected) refreshButtons();
    }
  }

  let force = false;
  dlg.addEventListener("cancel", (e) => {
    if (!force && isDirty() && !confirm("有未保存的改动，确定放弃吗？")) e.preventDefault();
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.querySelector(".ced-actions").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "save") save();
    else if (act === "undo" && undo.length) restore(undo.pop());
    else if (act === "reset") {
      pushUndo();
      restore(JSON.stringify(orig));
    } else if (act === "close") {
      if (isDirty() && !confirm("有未保存的改动，确定放弃吗？")) return;
      force = true;
      dlg.close();
    }
  });

  svg.classList.add("ced-svg");
  renderSide();
  refreshButtons();
  dlg.showModal();
}
