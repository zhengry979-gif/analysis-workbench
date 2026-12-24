// 专项分析工作台｜图片查看层：点正文或 Agent 对话里的图片放大查看
// 默认按窗口大小完整显示（SVG 图表会放大到看清）；点图片或按 Z 切到 2 倍细看，可拖动滚动；
// ← → 切换本页其他图片，Esc 或点空白处关闭。编辑模式下点图片不打开，留给改字选取。
const SCOPES = "#paper img, .ag-msg img";

let dlg = null;
let list = [];
let idx = 0;

function build() {
  dlg = document.createElement("dialog");
  dlg.className = "wb-lightbox";
  dlg.setAttribute("aria-label", "图片查看");
  dlg.innerHTML = `
    <div class="lb-stage" data-stage><img class="lb-img" alt=""></div>
    <div class="lb-bar">
      <p class="lb-caption" id="lb-caption"></p>
      <span class="lb-count" aria-live="polite"></span>
      <button type="button" class="lb-btn" data-act="prev" aria-label="上一张（←）" title="上一张（←）">‹</button>
      <button type="button" class="lb-btn" data-act="next" aria-label="下一张（→）" title="下一张（→）">›</button>
      <button type="button" class="lb-btn lb-zoom" data-act="zoom" aria-pressed="false" title="放大细看（Z）">放大</button>
      <a class="lb-btn" data-act="open" target="_blank" rel="noopener" title="在新标签打开原图">原图</a>
      <button type="button" class="lb-btn" data-act="close" aria-label="关闭（Esc）" title="关闭（Esc）">×</button>
    </div>`;
  dlg.setAttribute("aria-describedby", "lb-caption");
  document.body.appendChild(dlg);
  window.addEventListener("resize", () => { if (dlg.open) fit(); });
  const stage = dlg.querySelector("[data-stage]");
  dlg.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "prev") return show(idx - 1);
    if (act === "next") return show(idx + 1);
    if (act === "zoom") return setZoom(!dlg.classList.contains("zoomed"));
    if (act === "close") return dlg.close();
    if (act === "open") return;
    if (e.target.classList.contains("lb-img")) {
      if (!dragged) setZoom(!dlg.classList.contains("zoomed"), e);
      return;
    }
    if (e.target === stage || e.target === dlg) dlg.close();
  });
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); show(idx - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); show(idx + 1); }
    else if (e.key === "z" || e.key === "Z") { e.preventDefault(); setZoom(!dlg.classList.contains("zoomed")); }
  });
  dlg.addEventListener("close", () => {
    setZoom(false);
    list = [];
  });
  // 放大状态下按住拖动平移
  let drag = null;
  let dragged = false;
  stage.addEventListener("pointerdown", (e) => {
    if (!dlg.classList.contains("zoomed") || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop };
    dragged = false;
  });
  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) dragged = true;
    stage.scrollLeft = drag.sl - dx;
    stage.scrollTop = drag.st - dy;
  });
  window.addEventListener("pointerup", () => {
    drag = null;
    setTimeout(() => { dragged = false; }, 0);
  });
}

function setZoom(on, e) {
  if (!dlg) return;
  const stage = dlg.querySelector("[data-stage]");
  const img = dlg.querySelector(".lb-img");
  // 以点击位置为中心放大
  const r = img.getBoundingClientRect();
  const fx = e ? (e.clientX - r.left) / r.width : 0.5;
  const fy = e ? (e.clientY - r.top) / r.height : 0.5;
  dlg.classList.toggle("zoomed", on);
  if (on) {
    img.style.width = `${Math.round(r.width * 2)}px`;
    img.style.height = `${Math.round(r.height * 2)}px`;
  } else {
    fit();
  }
  const z = dlg.querySelector(".lb-zoom");
  z.setAttribute("aria-pressed", String(on));
  z.textContent = on ? "适应窗口" : "放大";
  z.title = on ? "适应窗口（Z）" : "放大细看（Z）";
  if (on) {
    requestAnimationFrame(() => {
      stage.scrollLeft = img.offsetWidth * fx - stage.clientWidth / 2 + img.offsetLeft;
      stage.scrollTop = img.offsetHeight * fy - stage.clientHeight / 2 + img.offsetTop;
    });
  }
}

// 按窗口算显示尺寸：SVG 可放大到铺满（最多 3 倍），位图最多放大 2 倍，免得发糊
function fit() {
  if (!dlg || dlg.classList.contains("zoomed")) return;
  const img = dlg.querySelector(".lb-img");
  const stage = dlg.querySelector("[data-stage]");
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return;
  const cs = getComputedStyle(stage);
  const sw = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const sh = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const isSvg = /\.svg(\?|#|$)/i.test(img.src) || img.src.startsWith("data:image/svg");
  const k = Math.min(sw / w, sh / h, isSvg ? 3 : 2);
  img.style.width = `${Math.round(w * k)}px`;
  img.style.height = `${Math.round(h * k)}px`;
}

function caption(img) {
  const fc = img.closest("figure")?.querySelector("figcaption")?.textContent?.trim();
  return fc || img.alt || "";
}

function show(i) {
  if (!list.length) return;
  idx = (i + list.length) % list.length;
  const src = list[idx];
  setZoom(false);
  const img = dlg.querySelector(".lb-img");
  img.style.width = "";
  img.style.height = "";
  img.onload = fit;
  img.src = src.currentSrc || src.src;
  if (img.complete) requestAnimationFrame(fit);
  img.alt = src.alt || "";
  dlg.querySelector(".lb-caption").textContent = caption(src);
  dlg.querySelector(".lb-count").textContent = list.length > 1 ? `${idx + 1} / ${list.length}` : "";
  dlg.querySelectorAll('[data-act="prev"], [data-act="next"]').forEach((b) => { b.hidden = list.length < 2; });
  dlg.querySelector('[data-act="open"]').href = img.src;
}

export function openLightbox(img) {
  if (!dlg) build();
  // 同一区域（正文 / 某条 Agent 消息）里的图片可前后切换
  const scope = img.closest("#paper") || img.closest(".ag-msg") || document;
  // 懒加载还没载入的图也算进来；只排除已加载失败的
  list = [...scope.querySelectorAll("img")].filter((x) => x.matches(SCOPES) && !(x.complete && x.naturalWidth === 0 && x.src));
  if (!list.includes(img)) list = [img];
  show(list.indexOf(img));
  if (!dlg.open) dlg.showModal();
}

export function initLightbox({ isEditing = () => false } = {}) {
  document.addEventListener("click", (e) => {
    const img = e.target.closest?.("img");
    if (!img || !img.matches(SCOPES) || isEditing()) return;
    if (img.closest("a[href]")) return; // 图片本身是链接时保持原行为
    e.preventDefault();
    openLightbox(img);
  });
  // 键盘用户：正文图片可聚焦，Enter 打开
  const mark = () => document.querySelectorAll(SCOPES).forEach((img) => {
    if (img.hasAttribute("tabindex") || img.closest("a[href]")) return;
    img.tabIndex = 0;
    img.setAttribute("role", "button");
    if (!img.getAttribute("aria-label")) img.setAttribute("aria-label", `放大查看：${caption(img) || "图片"}`);
  });
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; mark(); });
  };
  new MutationObserver(schedule).observe(document.getElementById("app"), { childList: true, subtree: true });
  mark();
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const img = document.activeElement;
    if (img?.tagName !== "IMG" || !img.matches(SCOPES) || isEditing()) return;
    e.preventDefault();
    openLightbox(img);
  });
}
