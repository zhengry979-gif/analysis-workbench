// 页面可视化选区批注 + 原地改字（移植自「AI游戏创作工具测评网站 app/static/dev-inspector.js」2026-11-30 版）
// 专项分析工作台改动：标注按专项保存（notesUrl 可配置）；改字经 onTextEdit 直接写回 Markdown 主稿；
// 新增「源码编辑」「问 Agent」按钮；「复制给 Antigravity」改为「发送给 Agent」。其余交互保持一致。
// 2026-12-09：新增「直接编辑」（宿主传 directEdit: true 开启，需同时有 scopeSelector 和 onTextEdit）：
// 进入编辑模式后范围内的文字块全部可直接点入改字，离开该块时自动写入；不传则保持「先点选再改字」。

let WB_CONFIG = {};
export function configureInspector(cfg = {}) {
  WB_CONFIG = { ...cfg };
  const el = document.querySelector("eval-dev-inspector");
  if (el && el.isConnected) {
    el._applyConfigLabels?.();
    el._loadNotes?.();
  }
}
const notesUrl = (suffix = "") => `${WB_CONFIG.notesUrl || "/api/__inspect/notes"}${suffix}`;
const WRITE_HEADERS = { "X-Workbench": "1" };

const INTENTS = [
  "改文案",
  "调样式/间距",
  "改布局",
  "删除/隐藏",
  "修交互/数据",
];

const IGNORE_TAGS = new Set(["HTML", "BODY", "SCRIPT", "STYLE", "NOSCRIPT", "LINK", "META"]);
const NON_EDITABLE_TAGS = new Set([
  "HTML", "BODY", "SCRIPT", "STYLE", "NOSCRIPT", "LINK", "META",
  "INPUT", "TEXTAREA", "SELECT", "OPTION", "OPTGROUP",
  "CANVAS", "VIDEO", "AUDIO", "IMG", "PICTURE", "SOURCE",
  "IFRAME", "OBJECT", "EMBED", "HR", "BR", "DIALOG", "SVG",
]);
const STRUCTURAL_DESCENDANT_SELECTOR = [
  "div", "section", "article", "main", "header", "footer", "nav", "aside",
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre", "figcaption", "address",
  "table", "thead", "tbody", "tr", "ul", "ol", "dl", "li", "dt", "dd",
  "form", "fieldset", "details", "dialog", "figure", "svg", "img", "video", "audio", "canvas",
  "iframe", "input", "textarea", "select", "button",
].join(",");
const SINGLE_LINE_TAGS = new Set([
  "H1", "H2", "H3", "H4", "H5", "H6",
  "A", "BUTTON", "SPAN", "STRONG", "B", "EM", "I", "SMALL",
  "LABEL", "SUMMARY", "TH", "DT", "LEGEND", "CAPTION", "KBD", "CODE", "MARK",
]);
// 直接编辑：这些容器本身不设为可编辑，往下找到单元格、列表项等文字块
const DIRECT_ATTR = "data-dev-inspect-direct";
const DIRECT_CONTAINER_TAGS = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR", "UL", "OL", "DL", "COLGROUP"]);
const DIRECT_STYLE_ID = "dev-inspect-direct-style";
const TRANSIENT_CLASS_RE = /^(active|hover|focus|focus-visible|open|selected|scrolled|loading|disabled|is-.*|has-.*)$/i;
const SVG_NS = "http://www.w3.org/2000/svg";

const CSS_TEXT = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483000;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
  color: #111827;
  font-size: 13px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
@media print {
  :host { display: none !important; }
}
*, *::before, *::after {
  box-sizing: border-box;
}
[hidden] {
  display: none !important;
}
button, input, textarea, select {
  font: inherit;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* 悬浮入口条（工作台：放左下角，避开右侧 Agent 面板） */
.dock {
  position: fixed;
  left: 20px;
  bottom: 20px;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px;
  border-radius: 999px;
  background: rgba(17, 24, 39, 0.94);
  color: #f9fafb;
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.28);
  backdrop-filter: blur(10px);
}
.dock-sep {
  width: 0;
  height: 16px;
  border-inline-start: 1px solid rgba(255, 255, 255, 0.22);
  margin-inline: 2px;
  flex: none;
}
.dock-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: #f3f4f6;
  min-inline-size: 28px;
  min-block-size: 28px;
  padding: 5px 11px;
  border-radius: 999px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.dock-btn[aria-pressed="true"] {
  background: #7c3aed;
  color: #ffffff;
  box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.55);
}
.dock-btn svg {
  width: 14px;
  height: 14px;
  flex: none;
}
.dock-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: #db2777;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}
.dock-hide {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: #9ca3af;
  min-inline-size: 28px;
  min-block-size: 28px;
  border-radius: 50%;
  cursor: pointer;
  display: inline-grid;
  place-items: center;
  font-size: 14px;
  line-height: 1;
}
button:focus-visible, input:focus-visible, textarea:focus-visible {
  outline: 2px solid #a78bfa;
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .dock-btn, .dock-hide {
    min-inline-size: 36px;
    min-block-size: 36px;
  }
}
@media (hover: hover) {
  .dock-btn:hover {
    background: rgba(255, 255, 255, 0.12);
  }
  .dock-btn[aria-pressed="true"]:hover {
    background: #6d28d9;
  }
  .dock-hide:hover {
    background: rgba(255, 255, 255, 0.14);
    color: #fff;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .dock-btn, .dock-hide, .hl-box, .pin-btn {
    transition: background-color 0.15s, color 0.15s, transform 0.12s, top 0.05s, left 0.05s, width 0.05s, height 0.05s;
  }
}
@media (forced-colors: active) {
  .dock {
    background: Canvas;
    color: CanvasText;
    border-color: ButtonText;
  }
  .dock-btn, .dock-hide {
    color: ButtonText;
    border-color: transparent;
  }
  .dock-btn[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
    forced-color-adjust: none;
  }
  .dock-sep {
    border-inline-start-color: ButtonText;
  }
}

/* 选区高亮框 */
.hl-box {
  position: fixed;
  pointer-events: none;
  border-radius: 4px;
}
.hl-hover {
  border: 2px dashed #7c3aed;
  background: rgba(124, 58, 237, 0.08);
  z-index: 2;
}
.hl-hover.is-text-edit {
  border-color: #059669;
  background: rgba(5, 150, 105, 0.08);
}
.hl-locked {
  border: 2px solid #db2777;
  background: rgba(219, 39, 119, 0.07);
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.72);
  z-index: 3;
}
.hl-locked.is-text-edit {
  border-color: #059669;
  background: rgba(5, 150, 105, 0.05);
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.78), 0 0 0 4px rgba(5, 150, 105, 0.22);
}
.hl-preview {
  border: 2px dotted #0284c7;
  background: rgba(2, 132, 199, 0.08);
  z-index: 4;
}
.hl-tag {
  position: fixed;
  pointer-events: none;
  z-index: 5;
  max-width: min(360px, calc(100vw - 24px));
  padding: 3px 8px;
  border-radius: 5px;
  background: #111827;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
}
.hl-tag .dim {
  color: #c4b5fd;
  font-weight: 500;
  margin-left: 6px;
}
.hl-tag .edit-chip {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 3px;
  background: #059669;
  color: #ffffff;
  font-size: 10px;
}

/* 页面编号图钉 */
.pins-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}
.pin-btn {
  position: fixed;
  pointer-events: auto;
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  border-radius: 999px;
  border: 2px solid #ffffff;
  background: #7c3aed;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(124, 58, 237, 0.36);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.pin-btn.is-text-edit {
  background: #059669;
  box-shadow: 0 3px 10px rgba(5, 150, 105, 0.36);
}
@media (hover: hover) {
  .pin-btn:hover {
    transform: scale(1.1);
    background: #db2777;
  }
  .pin-btn.is-text-edit:hover {
    background: #047857;
  }
}

/* 锁定批注浮卡 */
.composer {
  position: fixed;
  pointer-events: auto;
  z-index: 10;
  width: min(400px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  overflow-y: auto;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  box-shadow: 0 18px 46px rgba(15, 23, 42, 0.22);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.comp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.comp-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  font-size: 13px;
  color: #111827;
}
.comp-size {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  background: #f3f4f6;
  color: #4b5563;
}
.icon-close {
  appearance: none;
  border: 0;
  background: #f3f4f6;
  color: #4b5563;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-grid;
  place-items: center;
}
.icon-close:hover {
  background: #e5e7eb;
  color: #111827;
}

.hier-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.mini-btn {
  appearance: none;
  border: 1px solid #d1d5db;
  background: #f9fafb;
  color: #1f2937;
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.mini-btn:hover:not(:disabled) {
  border-color: #7c3aed;
  color: #6d28d9;
  background: #f5f3ff;
}
.mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.mini-btn.accent {
  border-color: #ddd6fe;
  background: #f5f3ff;
  color: #6d28d9;
}
.mini-btn.emerald {
  border-color: #a7f3d0;
  background: #ecfdf5;
  color: #047857;
}
.mini-btn.emerald:hover:not(:disabled) {
  border-color: #059669;
  background: #d1fae5;
  color: #065f46;
}

.comp-edit-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: #ecfdf5;
  color: #047857;
  border: 1px solid #a7f3d0;
}
.comp-edit-badge.is-dirty {
  background: #d1fae5;
  color: #065f46;
  border-color: #059669;
}
/* 精简模式（宿主传 compactComposer）：只留改字提示和操作，选择器、尺寸、层级收进「定位信息」 */
.composer.compact {
  width: auto;
  max-width: min(460px, calc(100vw - 24px));
  padding: 6px;
  gap: 6px;
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
}
.composer.compact .comp-head,
.composer.compact:not(.show-debug) .hier-bar,
.composer.compact:not(.show-debug) .crumbs,
.composer.compact:not(.show-debug) .ctx-box {
  display: none;
}
.composer.compact .comp-edit-strip {
  padding: 5px 8px;
  border-radius: 6px;
}
.composer.compact .comp-actions {
  gap: 6px;
}
.composer.compact .btn-primary,
.composer.compact .btn-ghost {
  padding: 5px 10px;
}
.btn-link {
  appearance: none;
  border: 0;
  background: none;
  color: #6b7280;
  padding: 5px 4px;
  font-size: 12px;
  cursor: pointer;
  margin-left: auto;
}
.btn-link:hover {
  color: #111827;
  text-decoration: underline;
}
.comp-edit-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  font-size: 11px;
  color: #065f46;
}
.comp-edit-msg {
  line-height: 1.45;
  word-break: break-word;
}
.btn-emerald {
  appearance: none;
  border: 0;
  background: #059669;
  color: #fff;
  padding: 6px 12px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn-emerald:hover:not(:disabled) {
  background: #047857;
}
.btn-emerald:disabled {
  opacity: 0.6;
  cursor: wait;
}
.eb-memo {
  width: 100%;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid #d1d5db;
  background: #f9fafb;
  color: #111827;
  font-size: 12px;
  outline: none;
}
.eb-memo:focus {
  background: #ffffff;
  border-color: #059669;
  box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.14);
}

.crumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  font-size: 11px;
}
.crumb-btn {
  appearance: none;
  border: 0;
  background: #f3f4f6;
  color: #374151;
  padding: 2px 6px;
  border-radius: 4px;
  cursor: pointer;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crumb-btn:hover {
  background: #e0f2fe;
  color: #0369a1;
}
.crumb-btn.current {
  background: #fdf2f8;
  color: #be185d;
  font-weight: 700;
}
.crumb-sep {
  color: #9ca3af;
}

.ctx-box {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 11px;
  color: #475569;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ctx-row {
  display: flex;
  gap: 6px;
  align-items: baseline;
}
.ctx-k {
  color: #64748b;
  flex: none;
}
.ctx-v {
  color: #0f172a;
  font-weight: 600;
  word-break: break-all;
}
.ctx-v.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 500;
  font-size: 11px;
}

.intent-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.intent-pill {
  appearance: none;
  border: 1px solid #d1d5db;
  background: #fff;
  color: #374151;
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.intent-pill:hover {
  border-color: #9ca3af;
}
.intent-pill.active {
  border-color: #7c3aed;
  background: #f5f3ff;
  color: #6d28d9;
}

.comp-ta {
  width: 100%;
  min-height: 76px;
  resize: vertical;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid #d1d5db;
  color: #111827;
  background: #fff;
  outline: none;
}
.comp-ta:focus {
  border-color: #7c3aed;
  box-shadow: 0 0 0 3px rgba(124, 58, 237, 0.14);
}
.comp-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.btn-primary {
  appearance: none;
  border: 0;
  background: #7c3aed;
  color: #fff;
  padding: 7px 12px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn-primary:hover:not(:disabled) {
  background: #6d28d9;
}
.btn-primary:disabled {
  opacity: 0.6;
  cursor: wait;
}
.btn-ghost {
  appearance: none;
  border: 1px solid #d1d5db;
  background: #fff;
  color: #374151;
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn-ghost:hover {
  background: #f3f4f6;
}
.btn-danger {
  appearance: none;
  border: 1px solid #fecaca;
  background: #fff;
  color: #b91c1c;
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn-danger:hover {
  background: #fef2f2;
}

/* 右侧待改清单抽屉 */
.drawer {
  position: fixed;
  top: 10px;
  right: 10px;
  bottom: 10px;
  width: min(440px, calc(100vw - 20px));
  pointer-events: auto;
  z-index: 12;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 14px;
  box-shadow: 0 22px 54px rgba(15, 23, 42, 0.24);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.drawer-head {
  padding: 12px 14px;
  border-bottom: 1px solid #e5e7eb;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: #fafafa;
}
.drawer-title {
  font-weight: 700;
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.mode-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: #ecfdf5;
  color: #047857;
}
.mode-tag.local {
  background: #fffbeb;
  color: #b45309;
}
.drawer-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid #e5e7eb;
  background: #fff;
}
.preview-toggle-btn {
  margin-left: auto;
  appearance: none;
  border: 1px solid #d1d5db;
  background: #f9fafb;
  color: #4b5563;
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.preview-toggle-btn[aria-pressed="true"] {
  border-color: #a7f3d0;
  background: #ecfdf5;
  color: #047857;
}
.dtab {
  appearance: none;
  border: 1px solid #e5e7eb;
  background: #f9fafb;
  color: #4b5563;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.dtab.active {
  background: #111827;
  border-color: #111827;
  color: #fff;
}
.drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.drawer-empty {
  text-align: center;
  color: #6b7280;
  padding: 36px 12px;
  font-size: 12px;
}
.note-card {
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  padding: 10px;
  background: #fff;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.note-card.is-flash {
  border-color: #7c3aed;
  box-shadow: 0 0 0 3px rgba(124, 58, 237, 0.16);
}
.note-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.note-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: #7c3aed;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}
.note-num.is-text-edit {
  background: #059669;
}
.note-mod {
  font-weight: 700;
  font-size: 12px;
  color: #111827;
}
.note-intent {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #f5f3ff;
  color: #6d28d9;
  font-weight: 600;
}
.note-intent.is-text-edit {
  background: #ecfdf5;
  color: #047857;
}
.note-diff {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 9px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  font-size: 12px;
}
.diff-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.diff-tag {
  flex: none;
  font-size: 10px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
}
.diff-tag.orig {
  background: #fee2e2;
  color: #991b1b;
}
.diff-tag.next {
  background: #d1fae5;
  color: #065f46;
}
.diff-text {
  white-space: pre-wrap;
  word-break: break-word;
  color: #111827;
}
.diff-text.orig {
  color: #6b7280;
  text-decoration: line-through;
}
.edit-label-sm {
  font-size: 11px;
  font-weight: 600;
  color: #4b5563;
}
.note-route {
  font-size: 11px;
  color: #6b7280;
  margin-left: auto;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.note-comment {
  font-size: 13px;
  color: #1f2937;
  white-space: pre-wrap;
  word-break: break-word;
}
.note-details {
  font-size: 11px;
  color: #4b5563;
  background: #f9fafb;
  border-radius: 6px;
  padding: 5px 8px;
}
.note-details summary {
  cursor: pointer;
  font-weight: 600;
  color: #4b5563;
}
.note-meta-pre {
  margin: 6px 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
  color: #334155;
}
.note-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.drawer-foot {
  padding: 10px 14px;
  border-top: 1px solid #e5e7eb;
  background: #fafafa;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.foot-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* 剪贴板回退弹框 */
.copy-fallback {
  position: fixed;
  right: 20px;
  bottom: 124px;
  width: min(400px, calc(100vw - 24px));
  z-index: 15;
  pointer-events: auto;
  background: #fff;
  border: 1px solid #d1d5db;
  border-radius: 12px;
  padding: 12px;
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.24);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.copy-fallback textarea {
  width: 100%;
  height: 120px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  padding: 8px;
  border: 1px solid #d1d5db;
  border-radius: 6px;
}

/* 提示条 */
.toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 20;
  pointer-events: none;
  background: rgba(17, 24, 39, 0.94);
  color: #fff;
  padding: 8px 14px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
  max-width: calc(100vw - 24px);
  text-align: center;
}

@media (max-width: 720px) {
  .dock {
    right: 12px;
    bottom: 56px;
  }
}
`;

const template = document.createElement("template");
template.innerHTML = `
  <div class="pins-layer" id="pins"></div>
  <div class="hl-box hl-hover" id="hl-hover" hidden></div>
  <div class="hl-box hl-locked" id="hl-locked" hidden></div>
  <div class="hl-box hl-preview" id="hl-preview" hidden></div>
  <div class="hl-tag" id="hl-tag" hidden></div>

  <div class="dock" id="dock" role="toolbar" focusgroup="toolbar wrap" aria-label="页面选区标注与改字工具">
    <button type="button" class="dock-btn" id="btn-toggle" aria-pressed="false" title="开启或退出页面标注与直接改字 (⌥⇧I / ⌥⇧E / Ctrl+Shift+X)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 4l7.07 17 2.51-7.39L21 11.07z"/>
      </svg>
      <span id="btn-toggle-txt">标注 / 改字</span>
    </button>
    <span class="dock-sep" role="separator" aria-orientation="vertical"></span>
    <button type="button" class="dock-btn" id="btn-drawer" hidden title="查看待改批注清单">
      <span>清单</span>
      <span class="dock-badge" id="pending-badge">0</span>
    </button>
    <button type="button" class="dock-hide" id="btn-hide" aria-label="暂时隐藏工具条" title="暂时隐藏（按 ⌥⇧I 或 ⌥⇧E 唤回）">×</button>
  </div>

  <section class="composer" id="composer" hidden aria-label="元素批注与改字面板">
    <div class="comp-head">
      <div class="comp-title">
        <span>已锁定目标</span>
        <span class="comp-size" id="comp-size"></span>
        <span class="comp-edit-badge" id="comp-edit-badge" hidden>可改字</span>
      </div>
      <button type="button" class="icon-close" id="comp-close" aria-label="关闭面板">×</button>
    </div>
    <div class="hier-bar">
      <button type="button" class="mini-btn" id="btn-step-up" title="扩大到父容器 (↑)">↑ 扩大父级</button>
      <button type="button" class="mini-btn" id="btn-step-down" title="回到子元素 (↓)">↓ 缩小子级</button>
      <button type="button" class="mini-btn accent" id="btn-jump-mod" hidden>选中所属模块</button>
    </div>
    <div class="crumbs" id="comp-crumbs" aria-label="祖先元素层级"></div>
    <div class="ctx-box" id="comp-ctx"></div>
    <div class="comp-edit-strip" id="comp-edit-strip" hidden>
      <span class="comp-edit-msg" id="comp-edit-msg"></span>
      <button type="button" class="mini-btn emerald" id="btn-revert-text" hidden>还原原文</button>
    </div>
    <div class="intent-row" id="comp-intents" role="group" aria-label="修改意图"></div>
    <textarea class="comp-ta" id="comp-ta" placeholder="写下要怎么改这一块（例如：把字号调大、改为两列、删掉冗余标签）… ⌘/Ctrl+Enter 加入清单"></textarea>
    <div class="comp-actions">
      <button type="button" class="btn-primary" id="btn-save-note">加入待改清单</button>
      <button type="button" class="btn-ghost" id="btn-source-edit" hidden>源码编辑</button>
      <button type="button" class="btn-ghost" id="btn-ask-agent" hidden>问 Agent</button>
      <button type="button" class="btn-ghost" id="btn-copy-one">仅复制定位</button>
      <button type="button" class="btn-ghost" id="btn-cancel-comp">取消</button>
      <button type="button" class="btn-link" id="btn-debug-toggle" aria-expanded="false" hidden>定位信息</button>
    </div>
  </section>

  <aside class="drawer" id="drawer" hidden aria-label="页面待改批注清单">
    <div class="drawer-head">
      <div class="drawer-title">
        <span>页面待改清单</span>
        <span class="mode-tag" id="sync-mode-tag">队列同步</span>
      </div>
      <button type="button" class="icon-close" id="drawer-close" aria-label="关闭清单抽屉">×</button>
    </div>
    <div class="drawer-tabs" role="tablist" aria-label="批注状态筛选">
      <button type="button" role="tab" class="dtab active" id="tab-pending" aria-selected="true">待处理 (0)</button>
      <button type="button" role="tab" class="dtab" id="tab-done" aria-selected="false">已处理 (0)</button>
      <button type="button" class="preview-toggle-btn" id="btn-preview-edits" aria-pressed="true" hidden title="切换显示页面上已修改的文字或原文">预览已改文字：开</button>
    </div>
    <div class="drawer-body" id="drawer-body"></div>
    <div class="drawer-foot">
      <div class="foot-row">
        <button type="button" class="btn-primary" id="btn-copy-all">复制全部给 Antigravity</button>
        <button type="button" class="btn-ghost" id="btn-copy-cmd">复制精简指令</button>
      </div>
      <div class="foot-row">
        <button type="button" class="btn-ghost" id="btn-clear-done">清空已处理</button>
        <button type="button" class="btn-danger" id="btn-clear-all">清空全部</button>
      </div>
    </div>
  </aside>

  <div class="copy-fallback" id="copy-fallback" hidden>
    <div class="comp-head">
      <strong>请手动复制以下定位内容（⌘C / Ctrl+C）</strong>
      <button type="button" class="icon-close" id="copy-fb-close" aria-label="关闭复制框">×</button>
    </div>
    <textarea id="copy-fb-ta" readonly></textarea>
  </div>

  <div class="toast" id="toast" hidden></div>
  <div class="sr-only" id="sr" role="status" aria-live="polite"></div>
`;

let sharedSheet = null;
if (typeof CSSStyleSheet !== "undefined" && "replaceSync" in CSSStyleSheet.prototype) {
  sharedSheet = new CSSStyleSheet();
  sharedSheet.replaceSync(CSS_TEXT);
}

const normalizeHash = (h) => {
  const s = String(h || "").trim();
  if (!s || s === "#") return "#/";
  return s.startsWith("#/") ? s : s.startsWith("#") ? `#/${s.slice(1)}` : `#/${s}`;
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const cssEsc = (s) => {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(String(s));
  return String(s).replace(/([^\w-])/g, "\\$1");
};

function isUniqueSelector(sel) {
  try {
    return document.querySelectorAll(sel).length === 1;
  } catch {
    return false;
  }
}

function stableClasses(el) {
  return [...(el.classList || [])].filter((c) => c && !TRANSIENT_CLASS_RE.test(c) && !c.includes(":"));
}

function elementSegment(el, { includeClass = true } = {}) {
  const tag = el.tagName.toLowerCase();
  if (el.id && /^[A-Za-z_][\w:-]*$/.test(el.id)) {
    return `#${cssEsc(el.id)}`;
  }
  const mod = el.getAttribute?.("data-module");
  if (mod) {
    return `${tag}[data-module="${mod.replace(/"/g, '\\"')}"]`;
  }
  let seg = tag;
  if (includeClass) {
    const cls = stableClasses(el).slice(0, 2);
    if (cls.length) seg += cls.map((c) => `.${cssEsc(c)}`).join("");
  }
  const parent = el.parentElement;
  if (parent) {
    const sameTag = [...parent.children].filter((c) => c.tagName === el.tagName);
    if (sameTag.length > 1) {
      const idx = sameTag.indexOf(el) + 1;
      seg += `:nth-of-type(${idx})`;
    }
  }
  return seg;
}

function buildUniqueSelector(el) {
  if (!el || el.nodeType !== 1) return "";
  if (el.id) {
    const byId = `#${cssEsc(el.id)}`;
    if (isUniqueSelector(byId)) return byId;
  }
  const mod = el.getAttribute?.("data-module");
  if (mod) {
    const byMod = `[data-module="${mod.replace(/"/g, '\\"')}"]`;
    if (isUniqueSelector(byMod)) return byMod;
  }
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
    const seg = elementSegment(cur, { includeClass: true });
    parts.unshift(seg);
    const candidate = parts.join(" > ");
    if (isUniqueSelector(candidate)) return candidate;
    if (cur.id || cur === document.body) break;
    cur = cur.parentElement;
  }
  const full = parts.join(" > ");
  if (isUniqueSelector(full)) return full;
  // 兜底：纯标签 + nth-of-type 从 body 向下
  const strict = [];
  cur = el;
  while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
    strict.unshift(elementSegment(cur, { includeClass: false }));
    if (cur === document.body) break;
    cur = cur.parentElement;
  }
  return strict.join(" > ");
}

function buildElementPath(el) {
  const path = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
    const tag = cur.tagName.toLowerCase();
    const id = cur.id ? `#${cur.id}` : "";
    const mod = cur.getAttribute?.("data-module") ? `[data-module=${cur.getAttribute("data-module")}]` : "";
    const cls = !id && !mod ? stableClasses(cur).slice(0, 2).map((c) => `.${c}`).join("") : "";
    path.unshift(`${tag}${id}${mod}${cls}`);
    if (cur.id === "app" || cur === document.body) break;
    cur = cur.parentElement;
  }
  return path;
}

function buildHtmlPreview(el) {
  try {
    const clone = el.cloneNode(true);
    clone.removeAttribute?.("data-dev-inspect-edit-id");
    clone.querySelectorAll?.("[data-dev-inspect-edit-id]").forEach((n) => n.removeAttribute("data-dev-inspect-edit-id"));
    if (clone.tagName?.toLowerCase() === "svg") {
      clone.innerHTML = "<!-- svg -->";
    } else {
      clone.querySelectorAll?.("svg").forEach((s) => {
        s.innerHTML = "<!-- svg -->";
      });
    }
    const raw = (clone.outerHTML || "").replace(/\s+/g, " ").trim();
    return raw.length > 500 ? raw.slice(0, 497) + "..." : raw;
  } catch {
    return "";
  }
}

let _plaintextOnlySupported = null;
function supportsPlaintextOnly() {
  if (_plaintextOnlySupported !== null) return _plaintextOnlySupported;
  try {
    const d = document.createElement("div");
    d.setAttribute("contenteditable", "plaintext-only");
    _plaintextOnlySupported = d.contentEditable === "plaintext-only";
  } catch {
    _plaintextOnlySupported = false;
  }
  return _plaintextOnlySupported;
}

function readEditableText(el) {
  if (!el) return "";
  const parts = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        parts.push(child.nodeValue || "");
      } else if (child.nodeType === 1) {
        if (child.tagName === "BR") {
          parts.push("\n");
        } else {
          walk(child);
        }
      }
    }
  };
  walk(el);
  return parts.join("").replace(/\r\n?/g, "\n");
}

function normalizeEditText(str, referenceBefore = "") {
  let out = String(str ?? "").replace(/\r\n?/g, "\n");
  if (!String(referenceBefore ?? "").includes("\u00a0")) {
    out = out.replace(/\u00a0/g, " ");
  }
  return out;
}

function writeEditableText(el, text) {
  if (!el) return;
  const normalized = String(text ?? "").replace(/\r\n?/g, "\n");
  el.textContent = "";
  const lines = normalized.split("\n");
  lines.forEach((line, idx) => {
    if (idx > 0) el.appendChild(document.createElement("br"));
    if (line.length > 0 || lines.length === 1) {
      el.appendChild(document.createTextNode(line));
    }
  });
}

function collectTextNodes(el) {
  if (!el) return [];
  const list = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode();
  while (cur) {
    list.push(cur);
    cur = walker.nextNode();
  }
  return list;
}

function computeNodePatches(beforeNodes, afterNodes) {
  if (!Array.isArray(beforeNodes) || !Array.isArray(afterNodes)) return [];
  if (beforeNodes.length !== afterNodes.length) return [];
  const patches = [];
  for (let i = 0; i < beforeNodes.length; i += 1) {
    const b = String(beforeNodes[i] ?? "").replace(/\r\n?/g, "\n");
    const a = normalizeEditText(String(afterNodes[i] ?? ""), b);
    if (b !== a) {
      patches.push({ index: i, before: b, after: a });
    }
  }
  return patches;
}

function cloneChildNodes(el) {
  return [...(el?.childNodes || [])].map((n) => n.cloneNode(true));
}

function restoreChildNodes(el, savedNodes) {
  if (!el || !Array.isArray(savedNodes)) return;
  el.textContent = "";
  for (const n of savedNodes) {
    el.appendChild(n.cloneNode(true));
  }
}

function caretOffsetsIn(el) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) return null;
  const measure = (node, offset) => {
    try {
      const r = document.createRange();
      r.setStart(el, 0);
      r.setEnd(node, offset);
      return r.toString().length;
    } catch {
      return 0;
    }
  };
  return { anchor: measure(sel.anchorNode, sel.anchorOffset), focus: measure(sel.focusNode, sel.focusOffset) };
}

function setCaretOffsetsIn(el, caret) {
  if (!caret) return;
  const nodes = collectTextNodes(el);
  const locate = (n) => {
    let rest = Math.max(0, n);
    for (const tn of nodes) {
      const len = (tn.nodeValue || "").length;
      if (rest <= len) return [tn, rest];
      rest -= len;
    }
    const last = nodes[nodes.length - 1];
    return last ? [last, (last.nodeValue || "").length] : [el, el.childNodes.length];
  };
  try {
    const sel = window.getSelection();
    const [an, ao] = locate(caret.anchor);
    const [fn, fo] = locate(caret.focus);
    sel.setBaseAndExtent(an, ao, fn, fo);
  } catch {}
}

function isTextEditableCandidate(el) {
  if (!el || el.nodeType !== 1) return false;
  if (NON_EDITABLE_TAGS.has(el.tagName)) return false;
  if (el instanceof SVGElement || el.namespaceURI === SVG_NS || el.closest("svg")) return false;
  if (el.closest("eval-dev-inspector")) return false;
  const ce = el.getAttribute("contenteditable");
  if (ce !== null && ce !== "false" && !el.hasAttribute("data-dev-inspect-editing") && !el.hasAttribute(DIRECT_ATTR)) return false;
  if (el.querySelector(STRUCTURAL_DESCENDANT_SELECTOR)) return false;
  return readEditableText(el).trim().length > 0;
}

function shortDiffText(str, max = 44) {
  const s = String(str ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function extractStyles(el) {
  const cs = getComputedStyle(el);
  const out = {};
  const keep = [
    ["display", cs.display, null],
    ["position", cs.position, "static"],
    ["fontSize", cs.fontSize, null],
    ["fontWeight", cs.fontWeight, "400"],
    ["color", cs.color, null],
    ["backgroundColor", cs.backgroundColor, "rgba(0, 0, 0, 0)"],
    ["padding", cs.padding, "0px"],
    ["margin", cs.margin, "0px"],
    ["gap", cs.gap, "normal"],
    ["gridTemplateColumns", cs.gridTemplateColumns, "none"],
    ["borderRadius", cs.borderRadius, "0px"],
  ];
  for (const [k, v, skip] of keep) {
    if (!v || v === skip) continue;
    if (k === "backgroundColor" && v === "transparent") continue;
    out[k] = v;
  }
  return out;
}

function extractTarget(el) {
  const modHost = el.closest("[data-module]");
  const tocHost = el.closest("[data-toc]");
  const r = el.getBoundingClientRect();
  const textRaw = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  const moduleId = el.getAttribute("data-module") || modHost?.getAttribute("data-module") || (tocHost?.id || "");
  const moduleLabel = el.getAttribute("data-module-label") || modHost?.getAttribute("data-module-label") || tocHost?.getAttribute("data-toc") || "";
  const source = el.getAttribute("data-source") || modHost?.getAttribute("data-source") || "";
  return {
    tag: el.tagName.toLowerCase(),
    module: moduleId,
    module_label: moduleLabel,
    source,
    selector: buildUniqueSelector(el),
    path: buildElementPath(el),
    text_preview: textRaw.length > 180 ? textRaw.slice(0, 177) + "..." : textRaw,
    html_preview: buildHtmlPreview(el),
    rect: {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    },
    styles: extractStyles(el),
    src_lines: (() => {
      const h = el.closest("[data-src-start]");
      return h ? { start: Number(h.getAttribute("data-src-start")), end: Number(h.getAttribute("data-src-end")) } : null;
    })(),
    md_file: el.closest("[data-md-file]")?.getAttribute("data-md-file") || "",
  };
}

function resolveNoteElement(note) {
  const sel = note?.target?.selector;
  if (sel) {
    try {
      const hit = document.querySelector(sel);
      if (hit) return hit;
    } catch {}
  }
  const mod = note?.target?.module;
  if (mod) {
    try {
      const hit = document.querySelector(`[data-module="${cssEsc(mod)}"]`);
      if (hit) return hit;
    } catch {}
  }
  return null;
}

function formatSingleMarkdown(note, indexLabel = "#1") {
  const t = note.target || {};
  const te = note.text_edit;
  const label = note.intent || (te ? "直接改字" : "修改说明");
  const lines = [
    `### ${indexLabel} [${label}] ${t.module_label || t.module || t.tag || "页面元素"}`,
  ];
  if (te && typeof te === "object") {
    lines.push(`- **原文**：${te.before || "（空）"}`);
    lines.push(`- **改为**：${te.after || "（空）"}`);
    if (note.comment) lines.push(`- **修改说明**：${note.comment}`);
  } else {
    lines.push(`- **修改意见**：${note.comment || "（无说明）"}`);
  }
  lines.push(`- **页面路由**：\`${note.hash || "#/"}\`（视口 ${note.viewport?.width || "?"}×${note.viewport?.height || "?"}）`);
  if (t.module || t.source) {
    lines.push(`- **所属模块**：\`${t.module || "—"}\`${t.source ? ` · 源码线索 \`${t.source}\`` : ""}`);
  }
  if (t.src_lines) lines.push(`- **稿件位置**：${t.md_file || "主稿"} 第 ${t.src_lines.start}${t.src_lines.end !== t.src_lines.start ? `–${t.src_lines.end}` : ""} 行`);
  if (t.selector && !t.src_lines) lines.push(`- **CSS 选择器**：\`${t.selector}\``);
  if (t.rect) lines.push(`- **尺寸位置**：${t.rect.width}×${t.rect.height} @ (${t.rect.x}, ${t.rect.y})`);
  if (t.styles && Object.keys(t.styles).length) {
    const st = Object.entries(t.styles).map(([k, v]) => `${k}: ${v}`).join("; ");
    lines.push(`- **关键样式**：\`${st}\``);
  }
  if (t.text_preview && !te) lines.push(`- **文本摘要**：${t.text_preview}`);
  return lines.join("\n");
}

function formatAllMarkdown(pendingNotes) {
  const header = WB_CONFIG.notesUrl
    ? `请按以下 ${pendingNotes.length} 条稿件批注修改当前专项最新版主稿（处理完后把对应批注标为已处理）：\n`
    : `请按以下 ${pendingNotes.length} 条页面选区标注修改代码：\n`;
  return header + "\n" + pendingNotes.map((n, i) => formatSingleMarkdown(n, `#${i + 1}`)).join("\n\n");
}

function shortLabelForEl(el) {
  const modLbl = el.getAttribute?.("data-module-label");
  if (modLbl) return modLbl;
  const mod = el.getAttribute?.("data-module");
  if (mod) return `[${mod}]`;
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const cls = stableClasses(el)[0];
  return cls ? `${tag}.${cls}` : tag;
}

class EvalDevInspector extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open", delegatesFocus: true });
    if (sharedSheet && "adoptedStyleSheets" in this.shadowRoot) {
      this.shadowRoot.adoptedStyleSheets = [sharedSheet];
    } else {
      const style = document.createElement("style");
      style.textContent = CSS_TEXT;
      this.shadowRoot.appendChild(style);
    }
    this.shadowRoot.appendChild(template.content.cloneNode(true));

    this.active = false;
    this.drawerOpen = false;
    this.drawerTab = "pending";
    this.previewEditsEnabled = true;
    this.serverAvailable = true;
    this.notes = [];
    this.hoverEl = null;
    this.lockedEl = null;
    this.inlineEdit = null;
    this.originalDomByEl = new WeakMap();
    this.previewEl = null;
    this.trail = [];
    this.selectedIntent = INTENTS[0];
    this.editingNoteId = null;
    this.imeComposing = false;
    this._lastCompEndAt = null;
    this._mutatingDom = false;
    this._saving = false;
    this.rafQueued = false;
    this.replayQueued = false;
    this.toastTimer = null;
    this.autoStart = false;

    this.$ = (id) => this.shadowRoot.getElementById(id);
  }

  connectedCallback() {
    this._renderIntentPills();
    this._initDockFocusgroup();
    this._bindOwnEvents();
    this._bindGlobalEvents();
    this._loadNotes().then(() => {
      if (this.autoStart) this.setInspectActive(true);
    });
  }

  disconnectedCallback() {
    this._syncDirectEditable(false);
    this._unbindInlineEditListeners?.();
    this._unbindGlobalEvents?.();
  }

  _applyConfigLabels() {
    const direct = typeof WB_CONFIG.onTextEdit === "function";
    const textOnly = Boolean(WB_CONFIG.textEditOnly);
    const dock = this.$("dock");
    if (dock && WB_CONFIG.hideDock) dock.hidden = true;
    const compact = Boolean(WB_CONFIG.compactComposer);
    this.$("composer")?.classList.toggle("compact", compact);
    const dbg = this.$("btn-debug-toggle");
    if (dbg) dbg.hidden = !compact;
    const intents = this.$("comp-intents");
    if (intents) intents.hidden = textOnly;
    const ta = this.$("comp-ta");
    if (ta) ta.hidden = textOnly;
    const copyOne = this.$("btn-copy-one");
    if (copyOne) copyOne.hidden = textOnly;
    const src = this.$("btn-source-edit");
    if (src) src.hidden = typeof WB_CONFIG.onSourceEdit !== "function";
    const ask = this.$("btn-ask-agent");
    if (ask) ask.hidden = textOnly || typeof WB_CONFIG.onAskAgent !== "function" || typeof WB_CONFIG.onNoteCreated === "function";
    const all = this.$("btn-copy-all");
    if (all) all.textContent = typeof WB_CONFIG.onSendToAgent === "function" ? "发送给 Agent" : "复制全部给 Antigravity";
    const cmd = this.$("btn-copy-cmd");
    if (cmd) cmd.textContent = direct ? "复制给外部 Agent" : "复制精简指令";
    if (this.isConnected) this._syncDirectEditable();
  }

  // ---------------------------------------------------------------- 直接编辑（directEdit）
  _isDirect() {
    return Boolean(WB_CONFIG.directEdit && WB_CONFIG.scopeSelector && typeof WB_CONFIG.onTextEdit === "function");
  }

  _directRoot() {
    try {
      return document.querySelector(WB_CONFIG.scopeSelector);
    } catch {
      return null;
    }
  }

  _directBlocks() {
    const root = this._directRoot();
    return root ? [...root.querySelectorAll(`[${DIRECT_ATTR}]`)] : [];
  }

  // 把范围内的文字块全部标成可编辑（或在退出时全部还原）。只改属性，不动子节点
  _syncDirectEditable(force) {
    const on = force === undefined ? Boolean(this.active && this._isDirect()) : Boolean(force);
    let style = document.getElementById(DIRECT_STYLE_ID);
    if (!on) {
      style?.remove();
      document.querySelectorAll(`[${DIRECT_ATTR}]`).forEach((el) => {
        if (el.hasAttribute("data-dev-inspect-editing")) return;
        el.removeAttribute(DIRECT_ATTR);
        el.removeAttribute("contenteditable");
      });
      return;
    }
    if (!style) {
      style = document.createElement("style");
      style.id = DIRECT_STYLE_ID;
      style.textContent = `[${DIRECT_ATTR}]{outline:none;cursor:text;}`;
      document.head.appendChild(style);
    }
    const root = this._directRoot();
    if (!root) return;
    const mode = supportsPlaintextOnly() ? "plaintext-only" : "true";
    const visit = (node) => {
      for (const child of node.children) {
        if (child.hasAttribute(DIRECT_ATTR)) continue;
        if (NON_EDITABLE_TAGS.has(child.tagName) || child instanceof SVGElement) continue;
        if (!DIRECT_CONTAINER_TAGS.has(child.tagName) && isTextEditableCandidate(child)) {
          child.setAttribute(DIRECT_ATTR, "1");
          child.setAttribute("contenteditable", mode);
        } else {
          visit(child);
        }
      }
    };
    visit(root);
  }

  _directReconcile() {
    this._syncDirectEditable();
    if (this.inlineEdit?.direct && !this.inlineEdit.el.isConnected) this._directRebind();
  }

  _directBegin(el) {
    if (!el || !el.isConnected || this.inlineEdit?.el === el) return;
    if (this.inlineEdit) this._directEnd();
    else if (this.lockedEl) this._clearLock({ revertSession: false });
    this.trail = [];
    this.previewEl = null;
    this.hoverEl = null;
    this.lockedEl = el;
    const ie = this._attachInlineEdit(el, { direct: true });
    if (!ie) {
      this.lockedEl = null;
      return;
    }
    ie.blockIndex = this._directBlocks().indexOf(el);
    ie.caret = caretOffsetsIn(el);
    this._renderComposer();
    this._schedulePaint();
  }

  // 结束当前块的编辑：有改动就排队写入，没有就直接收起。返回写入完成的 Promise
  _directEnd({ revert = false } = {}) {
    const ie = this.inlineEdit;
    if (!ie) return this._directQueue || Promise.resolve();
    const dirty = !revert && this._hasUnsavedInlineChange();
    this._detachInlineEdit({ revertSession: revert });
    this.lockedEl = null;
    this.previewEl = null;
    this.$("composer").hidden = true;
    this._schedulePaint();
    if (dirty) {
      this._directQueue = (this._directQueue || Promise.resolve()).then(() => this._directCommit(ie)).catch(() => {});
    }
    return this._directQueue || Promise.resolve();
  }

  async _directCommit(ie) {
    const { el, origBefore, origBeforeNodes, origChildNodes } = ie;
    const restore = () => {
      if (!el.isConnected) return;
      this._mutatingDom = true;
      try { restoreChildNodes(el, origChildNodes); } finally { this._mutatingDom = false; }
    };
    try {
      if (!String(origBefore || "").includes("\u00a0")) {
        this._mutatingDom = true;
        try {
          for (const tn of collectTextNodes(el)) {
            if (tn.nodeValue && tn.nodeValue.includes("\u00a0")) tn.nodeValue = tn.nodeValue.replace(/\u00a0/g, " ");
          }
        } finally {
          this._mutatingDom = false;
        }
      }
      const beforeClean = normalizeEditText(origBefore, origBefore).trim();
      const afterClean = normalizeEditText(readEditableText(el), origBefore).trim();
      if (afterClean === beforeClean) return;
      const afterNodes = collectTextNodes(el).map((n) => (n.nodeValue || "").replace(/\r\n?/g, "\n"));
      const nodePatches = computeNodePatches(origBeforeNodes, afterNodes);
      const res = await WB_CONFIG.onTextEdit({
        el, before: beforeClean, after: afterClean, beforeNodes: origBeforeNodes, afterNodes, nodePatches, memo: "",
      });
      if (res?.revert) restore();
      if (res?.message) this._toast(res.message);
    } catch (e) {
      restore();
      this._toast(e?.message || "写入失败，已还原这一处");
    }
  }

  // 写入后宿主会重新渲染正文：把正在编辑的那一块接到新节点上，保留光标和还没写入的字
  _directRebind() {
    const old = this.inlineEdit;
    if (!old?.direct || old.el.isConnected) return;
    const dirty = this._hasUnsavedInlineChange();
    this._unbindInlineEditListeners?.();
    this.inlineEdit = null;
    this.lockedEl = null;
    this.$("composer").hidden = true;
    const norm = (t) => normalizeEditText(t, old.sessionBeforeText).trim();
    const want = norm(old.sessionBeforeText);
    const blocks = this._directBlocks();
    const fits = (b) => b && b.tagName === old.el.tagName && norm(readEditableText(b)) === want;
    let nu = null;
    for (const d of [0, -1, 1, -2, 2, -3, 3]) {
      if (fits(blocks[old.blockIndex + d])) {
        nu = blocks[old.blockIndex + d];
        break;
      }
    }
    if (!nu) {
      if (dirty) this._toast("稿件已刷新，这一处还没写入的改动没有保留，请重新修改");
      return;
    }
    this._directBegin(nu);
    const ie = this.inlineEdit;
    if (!ie || ie.el !== nu) return;
    if (dirty) {
      this._mutatingDom = true;
      try {
        nu.textContent = "";
        while (old.el.firstChild) nu.appendChild(old.el.firstChild);
      } finally {
        this._mutatingDom = false;
      }
    }
    if (old.focused) {
      nu.focus({ preventScroll: true });
      setCaretOffsetsIn(nu, old.caret);
      ie.caret = old.caret;
    } else {
      ie.focused = false;
    }
    this._refreshComposerEditUI();
    this._schedulePaint();
  }

  _announce(msg) {
    const el = this.$("sr");
    if (!el) return;
    el.textContent = "";
    requestAnimationFrame(() => { el.textContent = msg; });
  }

  _toast(msg) {
    const t = this.$("toast");
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
    this._announce(msg);
  }

  async _copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (ok) return true;
    } catch {}
    const fb = this.$("copy-fallback");
    const ta = this.$("copy-fb-ta");
    if (fb && ta) {
      ta.value = text;
      fb.hidden = false;
      ta.focus();
      ta.select();
    }
    return false;
  }

  _renderIntentPills() {
    const box = this.$("comp-intents");
    box.innerHTML = "";
    INTENTS.forEach((lbl) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `intent-pill${lbl === this.selectedIntent ? " active" : ""}`;
      b.textContent = lbl;
      b.addEventListener("click", () => {
        this.selectedIntent = lbl;
        if (this.inlineEdit) this.inlineEdit.userPickedIntent = true;
        this._syncIntentPills();
      });
      box.appendChild(b);
    });
  }

  _syncIntentPills() {
    const box = this.$("comp-intents");
    if (!box) return;
    box.querySelectorAll(".intent-pill").forEach((b) => {
      b.classList.toggle("active", b.textContent === this.selectedIntent);
    });
  }

  _isImeConfirmEvent(e) {
    return Boolean(
      e.isComposing
      || e.keyCode === 229
      || this.imeComposing
      || (this._lastCompEndAt !== null && Math.abs(e.timeStamp - this._lastCompEndAt) < 50)
    );
  }

  _initDockFocusgroup() {
    if ("focusGroup" in HTMLElement.prototype) return;
    const bar = this.$("dock");
    if (!bar) return;
    const getVisibleItems = () => [
      this.$("btn-toggle"),
      this.$("btn-drawer"),
      this.$("btn-hide"),
    ].filter((b) => b && !b.hidden);

    this._syncDockFocusTabIndex = () => {
      const items = getVisibleItems();
      if (!items.length) return;
      const cur = items.find((b) => b.tabIndex === 0) || items[0];
      items.forEach((b) => { b.tabIndex = b === cur ? 0 : -1; });
    };
    this._syncDockFocusTabIndex();

    bar.addEventListener("focusin", ({ target }) => {
      const items = getVisibleItems();
      if (items.includes(target)) {
        items.forEach((b) => { b.tabIndex = b === target ? 0 : -1; });
      }
    });

    bar.addEventListener("keydown", (e) => {
      const items = getVisibleItems();
      if (!items.length) return;
      const idx = items.indexOf(this.shadowRoot.activeElement);
      if (idx === -1) return;
      const rtl = getComputedStyle(bar).direction === "rtl";
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = items.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        items.forEach((b, i) => { b.tabIndex = i === nextIdx ? 0 : -1; });
        items[nextIdx].focus();
      }
    });
  }

  _bindOwnEvents() {
    this.$("btn-toggle").addEventListener("click", () => this.setInspectActive(!this.active));
    this.$("btn-drawer").addEventListener("click", () => {
      this.drawerOpen = !this.drawerOpen;
      this.$("drawer").hidden = !this.drawerOpen;
      if (this.drawerOpen) this._renderDrawer();
    });
    this.$("btn-hide").addEventListener("click", () => {
      this.setInspectActive(false);
      this.$("dock").hidden = true;
      this._toast("已隐藏标注与改字工具条，按 ⌥⇧I 或 ⌥⇧E 唤回");
    });

    this.$("comp-close").addEventListener("click", () => this._clearLock({ revertSession: true }));
    this.$("btn-cancel-comp").addEventListener("click", () => this._clearLock({ revertSession: true }));
    this.$("btn-debug-toggle").addEventListener("click", () => {
      const comp = this.$("composer");
      const on = comp.classList.toggle("show-debug");
      this.$("btn-debug-toggle").setAttribute("aria-expanded", String(on));
      this.$("btn-debug-toggle").textContent = on ? "收起定位" : "定位信息";
      this._positionComposer();
    });
    this.$("btn-step-up").addEventListener("click", () => this._stepUp());
    this.$("btn-step-down").addEventListener("click", () => this._stepDown());
    this.$("btn-jump-mod").addEventListener("click", () => this._jumpToModule());
    this.$("btn-revert-text").addEventListener("click", () => this._revertLockedText());
    this.$("btn-save-note").addEventListener("click", () => this._saveCurrentNote());
    this.$("btn-source-edit").addEventListener("click", () => {
      const el = this.lockedEl;
      if (!el || typeof WB_CONFIG.onSourceEdit !== "function") return;
      this._clearLock({ revertSession: true });
      WB_CONFIG.onSourceEdit(el);
    });
    this.$("btn-ask-agent").addEventListener("click", () => {
      const el = this.lockedEl;
      if (!el || typeof WB_CONFIG.onAskAgent !== "function") return;
      const memo = this.$("comp-ta").value.trim();
      this._clearLock({ revertSession: true });
      WB_CONFIG.onAskAgent(el, memo);
    });
    this._applyConfigLabels();
    this.$("btn-copy-one").addEventListener("click", async () => {
      if (!this.lockedEl) return;
      const ie = this.inlineEdit;
      let tmpTextEdit;
      if (ie) {
        const beforeClean = normalizeEditText(ie.origBefore, ie.origBefore).trim();
        const afterClean = normalizeEditText(readEditableText(ie.el), ie.origBefore).trim();
        if (afterClean !== beforeClean) {
          tmpTextEdit = { before: beforeClean, after: afterClean };
        }
      }
      const tmpNote = {
        intent: tmpTextEdit && !ie?.userPickedIntent ? "直接改字" : this.selectedIntent,
        comment: this.$("comp-ta").value.trim() || (tmpTextEdit ? "" : "（待补充修改说明）"),
        hash: normalizeHash(location.hash),
        viewport: { width: window.innerWidth, height: window.innerHeight },
        target: ie?.targetSnapshot || extractTarget(this.lockedEl),
        ...(tmpTextEdit ? { text_edit: tmpTextEdit } : {}),
      };
      const ok = await this._copyText(formatSingleMarkdown(tmpNote, "#定位"));
      this._toast(ok ? "已复制结构化定位到剪贴板" : "已打开手动复制框");
    });

    const ta = this.$("comp-ta");
    ta.addEventListener("compositionstart", () => { this.imeComposing = true; });
    ta.addEventListener("compositionend", (e) => {
      this._lastCompEndAt = e.timeStamp;
      setTimeout(() => { this.imeComposing = false; }, 0);
    });
    ta.addEventListener("keydown", (e) => {
      if (this._isImeConfirmEvent(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        this._saveCurrentNote();
      } else if (e.altKey && e.key === "ArrowUp") {
        e.preventDefault();
        this._stepUp();
      } else if (e.altKey && e.key === "ArrowDown") {
        e.preventDefault();
        this._stepDown();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this._clearLock({ revertSession: true });
      }
    });

    this.$("drawer-close").addEventListener("click", () => {
      this.drawerOpen = false;
      this.$("drawer").hidden = true;
    });
    this.$("tab-pending").addEventListener("click", () => {
      this.drawerTab = "pending";
      this._renderDrawer();
    });
    this.$("tab-done").addEventListener("click", () => {
      this.drawerTab = "done";
      this._renderDrawer();
    });
    this.$("btn-preview-edits").addEventListener("click", () => {
      this.previewEditsEnabled = !this.previewEditsEnabled;
      this._applyPendingTextEdits();
      this._paintPins();
      this._renderDrawer();
      this._toast(this.previewEditsEnabled ? "已开启页面改字预览" : "已暂时恢复原文对比查看");
    });
    this.$("btn-copy-all").addEventListener("click", async () => {
      const pending = this.notes.filter((n) => n.status === "pending");
      if (!pending.length) return this._toast("当前没有待处理批注");
      if (typeof WB_CONFIG.onSendToAgent === "function") {
        WB_CONFIG.onSendToAgent(formatAllMarkdown(pending), pending);
        return this._toast(`已把 ${pending.length} 条批注放进 Agent 输入框`);
      }
      const ok = await this._copyText(formatAllMarkdown(pending));
      this._toast(ok ? `已复制 ${pending.length} 条批注到剪贴板` : "已打开手动复制框");
    });
    this.$("btn-copy-cmd").addEventListener("click", async () => {
      const pending = this.notes.filter((n) => n.status === "pending");
      if (!pending.length) return this._toast("当前没有待处理批注");
      const cmd = WB_CONFIG.notesFile
        ? `请按稿件批注（${WB_CONFIG.notesFile}）中的 ${pending.length} 条待改项逐条修改当前专项最新版主稿，改完后将对应条目状态更新为 done。`
        : `请按页面选区标注（.dev-inspect-notes.json）中的 ${pending.length} 条待改项逐条修改，改完后将对应条目状态更新为 done。`;
      const ok = await this._copyText(cmd);
      this._toast(ok ? "已复制精简指令到剪贴板" : "已打开手动复制框");
    });
    this.$("btn-clear-done").addEventListener("click", () => this._clearNotes("done"));
    this.$("btn-clear-all").addEventListener("click", () => this._clearNotes("all"));
    this.$("copy-fb-close").addEventListener("click", () => {
      this.$("copy-fallback").hidden = true;
    });
  }

  _pickCandidate(rawTarget) {
    // 宿主页可用 scopeSelector 限定选取范围（工作台只允许选正文），范围外的点击照常交给页面
    const scope = WB_CONFIG.scopeSelector;
    if (!scope) return this._pickCandidateRaw(rawTarget);
    const t = rawTarget?.nodeType === 1 ? rawTarget : rawTarget?.parentElement;
    const root = t?.closest?.(scope);
    if (!root) return null;
    const cand = this._pickCandidateRaw(rawTarget);
    return cand && root.contains(cand) && cand !== root ? cand : null;
  }

  _pickCandidateRaw(rawTarget) {
    if (!rawTarget || rawTarget === this || this.contains(rawTarget)) return null;
    let el = rawTarget.nodeType === 1 ? rawTarget : rawTarget.parentElement;
    if (!el || IGNORE_TAGS.has(el.tagName)) return null;
    if (el instanceof SVGElement || el.namespaceURI === SVG_NS || el.closest("svg")) {
      const svg = el.closest("svg");
      if (svg) el = svg;
      if (!el || el === this || this.contains(el)) return null;
      return el;
    }
    if (!el || IGNORE_TAGS.has(el.tagName) || el === this || this.contains(el)) return null;
    if (readEditableText(el).trim().length === 0 && !el.querySelector(STRUCTURAL_DESCENDANT_SELECTOR)) {
      let cur = el.parentElement;
      while (cur && !NON_EDITABLE_TAGS.has(cur.tagName) && cur !== this && !this.contains(cur)) {
        if (cur.querySelector(STRUCTURAL_DESCENDANT_SELECTOR)) break;
        if (isTextEditableCandidate(cur)) return cur;
        if (readEditableText(cur).trim().length > 0) break;
        cur = cur.parentElement;
      }
    }
    if (["BUTTON", "A", "LABEL"].includes(el.tagName) && !isTextEditableCandidate(el)) {
      const allEditable = [...el.querySelectorAll("*")].filter((child) => isTextEditableCandidate(child));
      const topEditable = allEditable.filter((child) => !allEditable.some((other) => other !== child && other.contains(child)));
      if (topEditable.length === 1) {
        return topEditable[0];
      }
    }
    return el;
  }

  _bindGlobalEvents() {
    const onMove = (e) => {
      if (!this.active) return;
      const path = e.composedPath?.() || [];
      if (path.includes(this)) {
        if (this.hoverEl) {
          this.hoverEl = null;
          this._schedulePaint();
        }
        return;
      }
      if (this.inlineEdit?.el && this.inlineEdit.el.contains(e.target)) {
        if (this.hoverEl) {
          this.hoverEl = null;
          this._schedulePaint();
        }
        return;
      }
      let cand = this._pickCandidate(e.target);
      // 直接编辑时文字块不描边，只有图片这类不能直接改字的块才提示可点选
      if (cand && this._isDirect() && (cand.closest(`[${DIRECT_ATTR}]`) || cand.querySelector(`[${DIRECT_ATTR}]`))) cand = null;
      if (cand !== this.hoverEl) {
        this.hoverEl = cand;
        this._schedulePaint();
      }
    };

    const onClick = (e) => {
      const path = e.composedPath?.() || [];
      if (path.includes(this)) return;
      if (this.active && this._isDirect()) {
        const t = e.target?.nodeType === 1 ? e.target : e.target?.parentElement;
        const block = t?.closest?.(`[${DIRECT_ATTR}]`);
        if (block) {
          // 文字块：光标落点交给浏览器；⌥ 点击改这一块的 Markdown 源码
          if (e.altKey && typeof WB_CONFIG.onSourceEdit === "function") {
            e.preventDefault();
            e.stopPropagation();
            this._directEnd().then(() => WB_CONFIG.onSourceEdit(block));
            return;
          }
          if (t.closest("a, button, summary")) e.preventDefault();
          if (this.inlineEdit?.el !== block && document.activeElement === block) this._directBegin(block);
          return;
        }
        if (this.inlineEdit) this._directEnd();
        const other = this._pickCandidate(e.target);
        if (!other || other.querySelector(`[${DIRECT_ATTR}]`)) {
          if (this.lockedEl) this._clearLock({ revertSession: false });
          return;
        }
      }
      if (this.inlineEdit?.el && this.inlineEdit.el.contains(e.target)) {
        if (e.target.closest?.("a, button, summary") || this.inlineEdit.el.closest?.("a, button, summary")) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (!this.active) return;
      if (e.metaKey || e.ctrlKey) {
        if (this._hasUnsavedInlineChange()) {
          this._saveCurrentNote({ silentIfUnchanged: true });
        }
        return; // 按住 ⌘/Ctrl 透传正常页面点击
      }
      const cand = this._pickCandidate(e.target);
      if (!cand) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      (async () => {
        if (this._hasUnsavedInlineChange()) {
          await this._saveCurrentNote({ silentIfUnchanged: true });
        }
        this._lockElement(cand, { resetTrail: true });
      })();
    };

    const onKeyDown = (e) => {
      if (this._isImeConfirmEvent(e)) return;
      const toggleCombo = (e.altKey && e.shiftKey && (e.code === "KeyI" || e.code === "KeyE"))
        || (e.ctrlKey && e.shiftKey && (e.code === "KeyX" || e.code === "KeyE"));
      if (toggleCombo) {
        e.preventDefault();
        if (!WB_CONFIG.hideDock) this.$("dock").hidden = false;
        this.setInspectActive(!this.active);
        return;
      }
      if (!this.active && !this.drawerOpen && !this.lockedEl) return;

      const path = e.composedPath?.() || [];
      const activeEl = this.shadowRoot.activeElement || document.activeElement;
      const activeTag = activeEl?.tagName;
      const inInput = activeTag === "TEXTAREA" || activeTag === "INPUT" || activeTag === "SELECT" || Boolean(activeEl?.isContentEditable);
      if (!inInput && this.active && !path.includes(this) && !this._isDirect()) {
        if (e.key === "ArrowUp") {
          e.preventDefault();
          this._stepUp();
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          this._stepDown();
          return;
        }
      }
      if (e.key === "Escape") {
        // 宿主弹窗（如块源码编辑）开着时，Esc 只关弹窗，不退出编辑模式
        if (!this.lockedEl && document.querySelector("dialog[open]")) return;
        if (this.inlineEdit?.direct) {
          e.preventDefault();
          e.stopPropagation();
          const changed = this._hasUnsavedInlineChange();
          this._directEnd({ revert: true });
          if (changed) this._toast("已还原这一处，没有写入");
        } else if (this.lockedEl) {
          e.preventDefault();
          e.stopPropagation();
          this._clearLock({ revertSession: true });
        } else if (this.drawerOpen) {
          e.preventDefault();
          this.drawerOpen = false;
          this.$("drawer").hidden = true;
        } else if (this.active) {
          e.preventDefault();
          this.setInspectActive(false);
        }
      }
    };

    const directBlockOf = (node) => {
      if (!this.active || !this._isDirect()) return null;
      const t = node?.nodeType === 1 ? node : node?.parentElement;
      return t?.closest?.(`[${DIRECT_ATTR}]`) || null;
    };
    const onFocusIn = (e) => {
      const block = directBlockOf(e.target);
      if (!block) return;
      if (this.inlineEdit?.el === block) {
        this.inlineEdit.focused = true;
        return;
      }
      this._directBegin(block);
    };
    const onFocusOut = (e) => {
      const ie = this.inlineEdit;
      if (!ie?.direct || ie.el !== directBlockOf(e.target)) return;
      // 焦点进了浮条（写入 / 还原按钮）时先不收尾
      if (e.relatedTarget && (e.relatedTarget === this || this.contains(e.relatedTarget))) {
        ie.focused = false;
        return;
      }
      // 宿主重新渲染正文时，被移除的块也会触发 focusout：等这一拍过去，节点还在才算真的离开
      queueMicrotask(() => {
        if (this.inlineEdit === ie && ie.el.isConnected) this._directEnd();
      });
    };
    const onBeforeInput = (e) => {
      const block = directBlockOf(e.target);
      if (block && this.inlineEdit?.el !== block) this._directBegin(block);
    };
    const onSelectionChange = () => {
      const ie = this.inlineEdit;
      if (!ie?.direct || !ie.el.isConnected) return;
      const c = caretOffsetsIn(ie.el);
      if (c) ie.caret = c;
    };

    const onLayout = () => this._schedulePaint();
    const onHashChange = () => {
      if (this._hasUnsavedInlineChange()) {
        this._saveCurrentNote({ silentIfUnchanged: true });
      } else if (this.lockedEl) {
        this._clearLock({ revertSession: true });
      }
      this._scheduleTextReplay();
      this._schedulePaint();
    };

    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onLayout, { passive: true, capture: true });
    window.addEventListener("resize", onLayout, { passive: true });
    window.addEventListener("hashchange", onHashChange);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("beforeinput", onBeforeInput, true);
    document.addEventListener("selectionchange", onSelectionChange);

    const mo = new MutationObserver(() => {
      if (this._mutatingDom) return;
      if (this.active && this._isDirect()) this._directReconcile();
      this._scheduleTextReplay();
      this._schedulePaint();
    });
    ["app", "subnav-mount", "footer-mount"].forEach((id) => {
      const node = document.getElementById(id);
      if (node) mo.observe(node, { childList: true, subtree: true });
    });

    this._unbindGlobalEvents = () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onLayout, true);
      window.removeEventListener("resize", onLayout);
      window.removeEventListener("hashchange", onHashChange);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("beforeinput", onBeforeInput, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      mo.disconnect();
    };
  }

  async setInspectActive(next) {
    const val = Boolean(next);
    if (!val && this._hasUnsavedInlineChange()) {
      await this._saveCurrentNote({ silentIfUnchanged: true });
    }
    this.active = val;
    if (this.active && !WB_CONFIG.hideDock) this.$("dock").hidden = false;
    this.$("btn-toggle").setAttribute("aria-pressed", this.active ? "true" : "false");
    if (!this.active) {
      this.hoverEl = null;
      this._clearLock({ revertSession: true });
    }
    this._syncDirectEditable();
    this._syncDockMeta();
    this._schedulePaint();
    this._announce(this.active ? "已开启页面标注与改字模式" : "已退出页面标注与改字模式");
    this.dispatchEvent(new CustomEvent("wb-inspect-toggle", { detail: { active: this.active } }));
  }

  _findPendingTextNoteForEl(el) {
    if (!el) return null;
    const eid = el.getAttribute("data-dev-inspect-edit-id");
    if (eid) {
      const byId = this.notes.find((n) => n.id === eid && n.status === "pending" && n.text_edit);
      if (byId) return byId;
    }
    const curHash = normalizeHash(location.hash);
    return this.notes.find(
      (n) => n.status === "pending" && n.text_edit && normalizeHash(n.hash) === curHash && resolveNoteElement(n) === el
    ) || null;
  }

  _hasUnsavedInlineChange() {
    if (!this.inlineEdit) return false;
    const { el, origBefore, sessionBeforeText } = this.inlineEdit;
    const cur = normalizeEditText(readEditableText(el), origBefore).trim();
    const sess = normalizeEditText(sessionBeforeText, origBefore).trim();
    return cur !== sess;
  }

  _detachInlineEdit({ revertSession = false } = {}) {
    this._unbindInlineEditListeners?.();
    const ie = this.inlineEdit;
    this.inlineEdit = null;
    if (!ie) return;
    const { el, sessionChildNodes, prevContentEditable, prevOutline } = ie;
    if (el) {
      if (revertSession && el.isConnected) {
        this._mutatingDom = true;
        try {
          restoreChildNodes(el, sessionChildNodes);
        } finally {
          this._mutatingDom = false;
        }
      }
      el.removeAttribute("data-dev-inspect-editing");
      if (ie.direct) {
        // 直接编辑的块一直保持可编辑，只把焦点让出来
        if (el.isConnected && document.activeElement === el) el.blur();
        return;
      }
      if (prevContentEditable === null || prevContentEditable === undefined) {
        el.removeAttribute("contenteditable");
      } else {
        el.setAttribute("contenteditable", prevContentEditable);
      }
      el.style.outline = prevOutline || "";
    }
  }

  _attachInlineEdit(el, { direct = false } = {}) {
    if (!el || !el.isConnected || !isTextEditableCandidate(el)) return null;
    const existingNote = direct ? null : this._findPendingTextNoteForEl(el);
    const savedOrig = this.originalDomByEl.get(el);
    let origBefore = "";
    let origBeforeNodes = [];
    let origChildNodes = [];
    let targetSnapshot = null;

    if (existingNote && savedOrig) {
      origBefore = savedOrig.beforeText;
      origBeforeNodes = savedOrig.beforeNodes;
      origChildNodes = savedOrig.childNodes;
      targetSnapshot = existingNote.target;
    } else if (existingNote) {
      origBefore = existingNote.text_edit.before ?? readEditableText(el);
      origBeforeNodes = collectTextNodes(el).map((n) => (n.nodeValue || "").replace(/\r\n?/g, "\n"));
      origChildNodes = cloneChildNodes(el);
      targetSnapshot = existingNote.target;
    } else {
      origBefore = readEditableText(el);
      origBeforeNodes = collectTextNodes(el).map((n) => (n.nodeValue || "").replace(/\r\n?/g, "\n"));
      origChildNodes = cloneChildNodes(el);
      targetSnapshot = extractTarget(el);
    }

    const sessionBeforeText = readEditableText(el);
    const sessionChildNodes = cloneChildNodes(el);
    const prevContentEditable = el.getAttribute("contenteditable");
    const prevOutline = el.style.outline;
    const isSingleLine = SINGLE_LINE_TAGS.has(el.tagName);

    const prevComment = existingNote?.comment || "";
    this.$("comp-ta").value = prevComment && !prevComment.startsWith("将文字由「") ? prevComment : "";
    const restoredIntent = existingNote?.intent && INTENTS.includes(existingNote.intent) ? existingNote.intent : null;
    this.selectedIntent = restoredIntent || INTENTS[0];
    this._syncIntentPills();

    el.setAttribute("data-dev-inspect-editing", "1");
    if (!direct) {
      el.setAttribute("contenteditable", supportsPlaintextOnly() ? "plaintext-only" : "true");
      el.style.outline = "none";
      el.focus({ preventScroll: true });
    }

    const ie = {
      el,
      direct,
      focused: true,
      existingNoteId: existingNote ? existingNote.id : null,
      origBefore,
      origBeforeNodes,
      origChildNodes,
      sessionBeforeText,
      sessionChildNodes,
      targetSnapshot,
      prevContentEditable,
      prevOutline,
      isSingleLine,
      userPickedIntent: Boolean(restoredIntent),
    };
    this.inlineEdit = ie;

    const onElInput = () => {
      if (direct) ie.caret = caretOffsetsIn(el) || ie.caret;
      this._refreshComposerEditUI();
      this._schedulePaint();
    };
    const onElCompStart = () => { this.imeComposing = true; };
    const onElCompEnd = (e) => {
      this._lastCompEndAt = e.timeStamp;
      setTimeout(() => { this.imeComposing = false; }, 0);
    };
    const onElPaste = (e) => {
      if (supportsPlaintextOnly()) return;
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") || "";
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      onElInput();
    };
    const onElKeyDown = (e) => {
      const isIme = this._isImeConfirmEvent(e);
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this._saveCurrentNote();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && isSingleLine) {
        e.preventDefault();
        if (isIme) return;
        e.stopPropagation();
        this._saveCurrentNote();
        return;
      }
      if (direct) return; // ⌥↑↓ 留给浏览器按段移动光标；Esc 由全局键盘处理
      if (e.altKey && e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        this._stepUp();
        return;
      }
      if (e.altKey && e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        this._stepDown();
        return;
      }
      if (e.key === "Escape") {
        if (isIme) return;
        e.preventDefault();
        e.stopPropagation();
        this._clearLock({ revertSession: true });
      }
    };

    el.addEventListener("input", onElInput);
    el.addEventListener("compositionstart", onElCompStart);
    el.addEventListener("compositionend", onElCompEnd);
    el.addEventListener("paste", onElPaste);
    el.addEventListener("keydown", onElKeyDown);
    this._unbindInlineEditListeners = () => {
      el.removeEventListener("input", onElInput);
      el.removeEventListener("compositionstart", onElCompStart);
      el.removeEventListener("compositionend", onElCompEnd);
      el.removeEventListener("paste", onElPaste);
      el.removeEventListener("keydown", onElKeyDown);
      this._unbindInlineEditListeners = null;
    };

    if (!direct) requestAnimationFrame(() => {
      if (!el.isConnected || this.inlineEdit?.el !== el) return;
      el.focus({ preventScroll: true });
      try {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {}
    });
    return ie;
  }

  _refreshComposerEditUI() {
    const ie = this.inlineEdit;
    const badge = this.$("comp-edit-badge");
    const strip = this.$("comp-edit-strip");
    const msg = this.$("comp-edit-msg");
    const revBtn = this.$("btn-revert-text");
    const saveBtn = this.$("btn-save-note");
    const ta = this.$("comp-ta");

    const textOnly = Boolean(WB_CONFIG.textEditOnly);
    const directNote = typeof WB_CONFIG.onNoteCreated === "function";
    if (!ie) {
      badge.hidden = true;
      strip.hidden = true;
      revBtn.hidden = true;
      saveBtn.hidden = textOnly;
      ta.placeholder = directNote
        ? "写下对这一块的修改批注… ⌘/Ctrl+Enter 推送至对话框"
        : "写下要怎么改这一块（例如：把字号调大、改为两列、删掉冗余标签）… ⌘/Ctrl+Enter 加入清单";
      saveBtn.textContent = directNote ? "推送至对话框" : "加入待改清单";
      return;
    }

    const beforeClean = normalizeEditText(ie.origBefore, ie.origBefore).trim();
    const afterClean = normalizeEditText(readEditableText(ie.el), ie.origBefore).trim();
    const dirty = afterClean !== beforeClean;

    badge.hidden = false;
    badge.textContent = dirty ? "文字已改" : "可改字";
    badge.classList.toggle("is-dirty", dirty);

    strip.hidden = false;
    if (dirty) {
      msg.textContent = `文字已改：${shortDiffText(beforeClean, 18)} → ${shortDiffText(afterClean, 18)}`;
    } else if (textOnly) {
      msg.textContent = ie.isSingleLine
        ? "直接编辑页面高亮文字，按 Enter 写入稿件"
        : "直接编辑页面高亮文字，按 ⌘/Ctrl+Enter 写入稿件";
    } else {
      msg.textContent = ie.isSingleLine
        ? "可直接编辑页面高亮文字（Enter 保存），也可在下方写批注"
        : "可直接编辑页面高亮文字（⌘/Ctrl+Enter 保存），也可在下方写批注";
    }
    revBtn.hidden = !(dirty || Boolean(ie.existingNoteId));
    saveBtn.hidden = textOnly && !dirty;
    ta.placeholder = directNote
      ? "可选：补充修改批注并推送至右侧对话框… ⌘/Ctrl+Enter"
      : "可选：补充修改说明，或直接在这里写其他修改批注… ⌘/Ctrl+Enter 保存";
    saveBtn.textContent = ie.existingNoteId
      ? "更新待改项"
      : (dirty ? (typeof WB_CONFIG.onTextEdit === "function" ? "写入稿件" : "保存改字") : (directNote ? "推送至对话框" : "加入待改清单"));
    if (ie.direct) {
      // 直接编辑：没改动时不出浮条，改了才给「写入 / 还原」
      const comp = this.$("composer");
      comp.hidden = !dirty;
      if (dirty) {
        msg.textContent = "这一处已改动，点别处自动写入";
        this._positionComposer();
      }
    }
  }

  async _revertLockedText() {
    const ie = this.inlineEdit;
    if (!ie) return;
    const { el, existingNoteId, origChildNodes } = ie;
    this._mutatingDom = true;
    try {
      restoreChildNodes(el, origChildNodes);
      el.removeAttribute("data-dev-inspect-edit-id");
      this.originalDomByEl.delete(el);
    } finally {
      this._mutatingDom = false;
    }
    ie.existingNoteId = null;
    ie.sessionBeforeText = readEditableText(el);
    ie.sessionChildNodes = cloneChildNodes(el);
    if (ie.direct) el.focus({ preventScroll: true });
    this._refreshComposerEditUI();
    this._schedulePaint();
    if (existingNoteId) {
      await this._deleteNote(existingNoteId);
      this._toast("已还原原文并移除改字记录");
    } else {
      this._toast("已还原原文");
    }
  }

  _scheduleTextReplay() {
    if (this.replayQueued) return;
    this.replayQueued = true;
    requestAnimationFrame(() => {
      this.replayQueued = false;
      this._applyPendingTextEdits();
      this._paintPins();
    });
  }

  _restoreElDom(el) {
    if (!el) return;
    const saved = this.originalDomByEl.get(el);
    if (saved) {
      restoreChildNodes(el, saved.childNodes);
      this.originalDomByEl.delete(el);
    }
    el.removeAttribute("data-dev-inspect-edit-id");
  }

  _applyPendingTextEdits() {
    if (this._mutatingDom) return;
    this._mutatingDom = true;
    try {
      const curHash = normalizeHash(location.hash);
      const pendingEdits = this.notes.filter(
        (n) => n.status === "pending" && n.text_edit && typeof n.text_edit === "object" && normalizeHash(n.hash) === curHash
      );
      const activeIds = new Set(this.previewEditsEnabled ? pendingEdits.map((n) => n.id) : []);

      document.querySelectorAll("[data-dev-inspect-edit-id]").forEach((el) => {
        if (el === this.inlineEdit?.el) return;
        const eid = el.getAttribute("data-dev-inspect-edit-id");
        if (!activeIds.has(eid)) {
          this._restoreElDom(el);
        }
      });

      if (!this.previewEditsEnabled) return;

      for (const note of pendingEdits) {
        const el = resolveNoteElement(note);
        if (!el || !el.isConnected || el === this.inlineEdit?.el) continue;
        const te = note.text_edit;
        const expectedBefore = normalizeEditText(te.before ?? "", te.before ?? "").trim();
        const expectedAfter = normalizeEditText(te.after ?? "", te.before ?? "");
        const currentClean = normalizeEditText(readEditableText(el), te.before ?? "");

        if (el.getAttribute("data-dev-inspect-edit-id") === note.id && currentClean.trim() === expectedAfter.trim()) {
          continue;
        }
        if (!this.originalDomByEl.has(el)) {
          if (currentClean.trim() !== expectedBefore) {
            continue;
          }
          this.originalDomByEl.set(el, {
            childNodes: cloneChildNodes(el),
            beforeText: readEditableText(el),
            beforeNodes: collectTextNodes(el).map((n) => (n.nodeValue || "").replace(/\r\n?/g, "\n")),
          });
        } else {
          restoreChildNodes(el, this.originalDomByEl.get(el).childNodes);
        }

        let patchedByNodes = false;
        const patches = te.node_patches;
        if (Array.isArray(patches) && patches.length > 0) {
          const textNodes = collectTextNodes(el);
          const allValid = patches.every((p) => (
            Number.isInteger(p.index)
            && p.index >= 0
            && p.index < textNodes.length
            && (textNodes[p.index].nodeValue || "").replace(/\r\n?/g, "\n") === p.before
          ));
          if (allValid) {
            for (const p of patches) {
              textNodes[p.index].nodeValue = p.after;
            }
            patchedByNodes = true;
          }
        }
        if (!patchedByNodes) {
          writeEditableText(el, expectedAfter);
        }
        el.setAttribute("data-dev-inspect-edit-id", note.id);
      }
    } finally {
      this._mutatingDom = false;
    }
  }

  _lockElement(el, { resetTrail = true } = {}) {
    this._detachInlineEdit({ revertSession: true });
    if (!el || IGNORE_TAGS.has(el.tagName)) return;
    if (resetTrail) this.trail = [];
    this.lockedEl = el;
    this.previewEl = null;

    if (isTextEditableCandidate(el)) {
      this._attachInlineEdit(el);
    } else {
      this.$("comp-ta").value = "";
      this.selectedIntent = INTENTS[0];
      this._syncIntentPills();
      requestAnimationFrame(() => {
        if (this.lockedEl === el && !this.inlineEdit) {
          this.$("comp-ta")?.focus({ preventScroll: true });
        }
      });
    }
    this._renderComposer();
    this._schedulePaint();
  }

  _clearLock({ revertSession = true } = {}) {
    this._detachInlineEdit({ revertSession });
    this.lockedEl = null;
    this.previewEl = null;
    this.trail = [];
    this.$("comp-ta").value = "";
    this.$("composer").hidden = true;
    this._schedulePaint();
  }

  _stepUp() {
    const base = this.lockedEl || this.hoverEl;
    if (!base) return;
    if (!this.lockedEl) {
      this._lockElement(base, { resetTrail: true });
      return;
    }
    const p = this.lockedEl.parentElement;
    if (!p || IGNORE_TAGS.has(p.tagName)) return;
    this.trail.push(this.lockedEl);
    this._lockElement(p, { resetTrail: false });
  }

  _stepDown() {
    if (!this.lockedEl) return;
    if (this.trail.length) {
      const prev = this.trail.pop();
      if (prev && prev.isConnected) {
        this._lockElement(prev, { resetTrail: false });
        return;
      }
    }
    const child = this.lockedEl.firstElementChild;
    if (child && !IGNORE_TAGS.has(child.tagName)) {
      this._lockElement(child, { resetTrail: false });
    }
  }

  _jumpToModule() {
    if (!this.lockedEl) return;
    const mod = this.lockedEl.closest("[data-module]");
    if (!mod || mod === this.lockedEl) return;
    this.trail.push(this.lockedEl);
    this._lockElement(mod, { resetTrail: false });
  }

  _renderComposer() {
    const el = this.lockedEl;
    const comp = this.$("composer");
    if (!el || !el.isConnected) {
      comp.hidden = true;
      return;
    }
    comp.hidden = false;
    const t = extractTarget(el);
    this.$("comp-size").textContent = `${t.rect.width} × ${t.rect.height}`;

    const parent = el.parentElement;
    this.$("btn-step-up").disabled = !parent || IGNORE_TAGS.has(parent.tagName);
    this.$("btn-step-down").disabled = this.trail.length === 0 && !el.firstElementChild;

    const modHost = el.closest("[data-module]");
    const jumpBtn = this.$("btn-jump-mod");
    if (modHost && modHost !== el) {
      jumpBtn.hidden = false;
      jumpBtn.textContent = `选中所属模块：${modHost.getAttribute("data-module-label") || modHost.getAttribute("data-module")}`;
    } else {
      jumpBtn.hidden = true;
    }
    this._refreshComposerEditUI();

    // 祖先面包屑（最多 5 级）
    const chain = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && !IGNORE_TAGS.has(cur.tagName) && chain.length < 5) {
      chain.unshift(cur);
      if (cur.id === "app") break;
      cur = cur.parentElement;
    }
    const crumbsBox = this.$("comp-crumbs");
    crumbsBox.innerHTML = "";
    chain.forEach((node, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "crumb-sep";
        sep.textContent = "›";
        crumbsBox.appendChild(sep);
      }
      const b = document.createElement("button");
      b.type = "button";
      b.className = `crumb-btn${node === el ? " current" : ""}`;
      b.textContent = shortLabelForEl(node);
      b.title = shortLabelForEl(node);
      b.addEventListener("mouseenter", () => {
        this.previewEl = node === el ? null : node;
        this._schedulePaint();
      });
      b.addEventListener("mouseleave", () => {
        this.previewEl = null;
        this._schedulePaint();
      });
      b.addEventListener("click", () => {
        if (node !== el) {
          this.trail.push(el);
          this._lockElement(node, { resetTrail: false });
        }
      });
      crumbsBox.appendChild(b);
    });

    // 上下文预览
    const ctx = this.$("comp-ctx");
    ctx.innerHTML = "";
    const addRow = (k, v, mono = false) => {
      if (!v) return;
      const row = document.createElement("div");
      row.className = "ctx-row";
      const ks = document.createElement("span");
      ks.className = "ctx-k";
      ks.textContent = `${k}：`;
      const vs = document.createElement("span");
      vs.className = `ctx-v${mono ? " mono" : ""}`;
      vs.textContent = v;
      row.append(ks, vs);
      ctx.appendChild(row);
    };
    addRow("模块", t.module_label || t.module || "未标记模块");
    addRow("源码", t.source, true);
    addRow("选择器", t.selector, true);

    this._positionComposer();
  }

  _positionComposer() {
    const comp = this.$("composer");
    if (comp.hidden || !this.lockedEl || !this.lockedEl.isConnected) return;
    const r = this.lockedEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (comp.classList.contains("compact") && this.inlineEdit?.direct) {
      // 直接编辑：浮条固定在正文区底部居中，不遮正在改的段落和上下文
      const rr = (this._directRoot() || this.lockedEl).getBoundingClientRect();
      const cw3 = comp.offsetWidth || 320;
      const ch3 = comp.offsetHeight || 40;
      const left3 = clamp(rr.left + (rr.width - cw3) / 2, 12, Math.max(12, vw - cw3 - 12));
      let top3 = Math.min(vh, rr.bottom) - ch3 - 18;
      if (r.bottom > top3 - 8 && r.top < top3 + ch3 + 8) top3 = Math.max(64, r.top - ch3 - 12);
      comp.style.left = `${Math.round(left3)}px`;
      comp.style.top = `${Math.round(Math.max(12, top3))}px`;
      return;
    }
    if (comp.classList.contains("compact")) {
      // 精简条贴在目标块上方右对齐，不压正文；上方放不下再放到下方
      const cw2 = comp.offsetWidth || 320;
      const ch2 = comp.offsetHeight || 40;
      let top2 = r.top - ch2 - 8;
      if (top2 < 56) top2 = Math.min(r.bottom + 8, vh - ch2 - 12);
      const left2 = clamp(r.right - cw2, 12, Math.max(12, vw - cw2 - 12));
      comp.style.left = `${Math.round(left2)}px`;
      comp.style.top = `${Math.round(Math.max(12, top2))}px`;
      return;
    }
    const cw = Math.min(400, vw - 24);
    const ch = Math.min(comp.offsetHeight || 360, vh - 24);

    let top = r.bottom + 10;
    if (top + ch > vh - 12) {
      const above = r.top - ch - 10;
      top = above >= 12 ? above : clamp(vh - ch - 12, 12, vh - ch - 12);
    }
    const left = clamp(r.left, 12, Math.max(12, vw - cw - 12));
    comp.style.left = `${Math.round(left)}px`;
    comp.style.top = `${Math.round(top)}px`;
  }

  _schedulePaint() {
    if (this.rafQueued) return;
    this.rafQueued = true;
    requestAnimationFrame(() => {
      this.rafQueued = false;
      this._paint();
    });
  }

  _paintBox(box, el) {
    if (!el || !el.isConnected) {
      box.hidden = true;
      return null;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) {
      box.hidden = true;
      return null;
    }
    box.hidden = false;
    box.style.left = `${Math.round(r.left)}px`;
    box.style.top = `${Math.round(r.top)}px`;
    box.style.width = `${Math.round(r.width)}px`;
    box.style.height = `${Math.round(r.height)}px`;
    return r;
  }

  _paint() {
    if (this.inlineEdit?.direct && !this.inlineEdit.el.isConnected) this._directReconcile();
    if (this.inlineEdit && !this.inlineEdit.el.isConnected) {
      this._detachInlineEdit({ revertSession: false });
      this.lockedEl = null;
      this.$("composer").hidden = true;
    }
    const hoverBox = this.$("hl-hover");
    const hoverTarget = this.active && this.hoverEl !== this.lockedEl ? this.hoverEl : null;
    const hoverEditable = Boolean(hoverTarget && isTextEditableCandidate(hoverTarget));
    hoverBox.classList.toggle("is-text-edit", hoverEditable);
    const hr = this._paintBox(hoverBox, hoverTarget);

    const lockedBox = this.$("hl-locked");
    lockedBox.classList.toggle("is-text-edit", Boolean(this.inlineEdit));
    const lr = this._paintBox(lockedBox, this.lockedEl);
    this._paintBox(this.$("hl-preview"), this.previewEl);

    const tagEl = this.$("hl-tag");
    const tagTarget = hoverTarget || (this.inlineEdit ? null : this.lockedEl);
    const tr = hoverTarget ? hr : (this.inlineEdit ? null : lr);
    if (this.active && tagTarget && tr) {
      tagEl.hidden = false;
      tagEl.textContent = "";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = shortLabelForEl(tagTarget);
      const dimSpan = document.createElement("span");
      dimSpan.className = "dim";
      dimSpan.textContent = `${Math.round(tr.width)}×${Math.round(tr.height)}`;
      tagEl.append(nameSpan, dimSpan);
      if (hoverTarget && hoverEditable) {
        const chip = document.createElement("span");
        chip.className = "edit-chip";
        chip.textContent = "可改字";
        tagEl.appendChild(chip);
      }
      const top = tr.top >= 30 ? tr.top - 26 : Math.min(window.innerHeight - 28, tr.bottom + 6);
      const left = clamp(tr.left, 12, Math.max(12, window.innerWidth - 280));
      tagEl.style.top = `${Math.round(top)}px`;
      tagEl.style.left = `${Math.round(left)}px`;
    } else {
      tagEl.hidden = true;
    }

    if (this.lockedEl && !this.$("composer").hidden) {
      this._positionComposer();
    }
    this._paintPins();
  }

  _paintPins() {
    const layer = this.$("pins");
    layer.innerHTML = "";
    const curHash = normalizeHash(location.hash);
    const pending = this.notes.filter((n) => n.status === "pending");
    pending.forEach((n, idx) => {
      if (normalizeHash(n.hash) !== curHash) return;
      const el = resolveNoteElement(n);
      if (!el || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) return;
      if (r.bottom < 0 || r.top > window.innerHeight) return;
      const isTextEdit = Boolean(n.text_edit);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pin-btn${isTextEdit ? " is-text-edit" : ""}`;
      btn.textContent = isTextEdit ? `✎#${idx + 1}` : `#${idx + 1}`;
      btn.title = isTextEdit
        ? `直接改字：${shortDiffText(n.text_edit.before, 24)} → ${shortDiffText(n.text_edit.after, 24)}`
        : `${n.intent || "批注"}：${n.comment || ""}`;
      btn.style.left = `${Math.round(clamp(r.right - 14, 8, window.innerWidth - 46))}px`;
      btn.style.top = `${Math.round(clamp(r.top - 10, 8, window.innerHeight - 32))}px`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.drawerTab = "pending";
        this.drawerOpen = true;
        this.$("drawer").hidden = false;
        this._renderDrawer(n.id);
      });
      layer.appendChild(btn);
    });
  }

  _syncDockMeta() {
    const pendingCount = this.notes.filter((n) => n.status === "pending").length;
    this.$("pending-badge").textContent = String(pendingCount);
    this.$("btn-drawer").hidden = !(pendingCount > 0 || this.active || this.drawerOpen);
    const tag = this.$("sync-mode-tag");
    tag.textContent = this.serverAvailable ? "队列同步" : "本地模式（仅复制）";
    tag.classList.toggle("local", !this.serverAvailable);
    this._syncDockFocusTabIndex?.();
  }

  async _loadNotes() {
    try {
      const r = await fetch(notesUrl());
      if (!r.ok) throw new Error(`status ${r.status}`);
      const data = await r.json();
      this.serverAvailable = true;
      this.notes = Array.isArray(data.notes) ? data.notes : [];
    } catch {
      this.serverAvailable = false;
      this.notes = [];
    }
    this._applyPendingTextEdits();
    this._syncDockMeta();
    this._paintPins();
    if (this.drawerOpen) this._renderDrawer();
  }

  async _saveCurrentNote({ silentIfUnchanged = false } = {}) {
    if (this.inlineEdit?.direct) return this._directEnd();
    if (!this.lockedEl || this._saving) return;
    const ie = this.inlineEdit;
    const memo = this.$("comp-ta").value.trim();

    if (ie) {
      const { el, existingNoteId, origBefore, origBeforeNodes, origChildNodes, targetSnapshot, userPickedIntent } = ie;
      this._mutatingDom = true;
      try {
        if (!String(origBefore || "").includes("\u00a0")) {
          for (const tn of collectTextNodes(el)) {
            if (tn.nodeValue && tn.nodeValue.includes("\u00a0")) {
              tn.nodeValue = tn.nodeValue.replace(/\u00a0/g, " ");
            }
          }
        }
      } finally {
        this._mutatingDom = false;
      }

      const afterRaw = readEditableText(el);
      const beforeClean = normalizeEditText(origBefore, origBefore).trim();
      const afterClean = normalizeEditText(afterRaw, origBefore).trim();
      const afterNodes = collectTextNodes(el).map((n) => (n.nodeValue || "").replace(/\r\n?/g, "\n"));
      const nodePatches = computeNodePatches(origBeforeNodes, afterNodes);

      if (afterClean === beforeClean) {
        if (existingNoteId) {
          this._saving = true;
          try {
            this._detachInlineEdit({ revertSession: false });
            this._mutatingDom = true;
            try {
              restoreChildNodes(el, origChildNodes);
              el.removeAttribute("data-dev-inspect-edit-id");
              this.originalDomByEl.delete(el);
            } finally {
              this._mutatingDom = false;
            }
            this._clearLock({ revertSession: false });
            await this._deleteNote(existingNoteId);
            this._toast("已恢复原文并移除对应改字记录");
          } finally {
            this._saving = false;
          }
          return;
        }
        if (!memo) {
          if (!silentIfUnchanged) {
            this._toast("请直接修改页面文字，或填写修改说明");
            this.$("comp-ta").focus();
          }
          return;
        }
      }

      const btn = this.$("btn-save-note");
      btn.disabled = true;
      this._saving = true;
      try {
        if (afterClean !== beforeClean && !existingNoteId && typeof WB_CONFIG.onTextEdit === "function") {
          const res = await WB_CONFIG.onTextEdit({
            el, before: beforeClean, after: afterClean, beforeNodes: origBeforeNodes, afterNodes, nodePatches, memo,
          });
          if (res && res.handled) {
            this._detachInlineEdit({ revertSession: false });
            if (res.revert) {
              this._mutatingDom = true;
              try { restoreChildNodes(el, origChildNodes); } finally { this._mutatingDom = false; }
            }
            this._clearLock({ revertSession: false });
            if (res.message) this._toast(res.message);
            return;
          }
        }
        if (afterClean !== beforeClean) {
          this.originalDomByEl.set(el, {
            childNodes: origChildNodes,
            beforeText: origBefore,
            beforeNodes: origBeforeNodes,
          });
          const textEditPayload = { before: beforeClean, after: afterClean };
          if (nodePatches.length) textEditPayload.node_patches = nodePatches;
          const intent = userPickedIntent ? this.selectedIntent : "直接改字";
          const comment = memo || `将文字由「${shortDiffText(beforeClean, 30)}」改为「${shortDiffText(afterClean, 30)}」`;

          if (existingNoteId) {
            this._clearLock({ revertSession: false });
            await this._patchNote(existingNoteId, { intent, comment, text_edit: textEditPayload });
            el.setAttribute("data-dev-inspect-edit-id", existingNoteId);
            this._toast("已更新该处改字记录");
          } else {
            const payload = {
              url: location.href,
              hash: normalizeHash(location.hash),
              page_title: document.title,
              viewport: { width: window.innerWidth, height: window.innerHeight },
              intent,
              comment,
              target: targetSnapshot,
              text_edit: textEditPayload,
            };
            let createdId = null;
            if (this.serverAvailable) {
              const r = await fetch(notesUrl(), {
                method: "POST",
                headers: { "Content-Type": "application/json", ...WRITE_HEADERS },
                body: JSON.stringify(payload),
              });
              const data = await r.json().catch(() => ({}));
              if (!r.ok) throw new Error(data.error || `保存失败 (${r.status})`);
              this.notes = Array.isArray(data.notes) ? data.notes : [...this.notes, data.note];
              createdId = data.note?.id || this.notes[this.notes.length - 1]?.id || null;
            } else {
              createdId = `local-${Date.now()}`;
              this.notes.push({
                id: createdId,
                status: "pending",
                created_at: new Date().toISOString(),
                ...payload,
              });
            }
            if (createdId) el.setAttribute("data-dev-inspect-edit-id", createdId);
            this.previewEditsEnabled = true;
            this._clearLock({ revertSession: false });
            this._applyPendingTextEdits();
            this._syncDockMeta();
            this._paintPins();
            if (this.drawerOpen) this._renderDrawer();
            this._toast(this.serverAvailable
              ? "已保存改字（刷新可保留预览），可继续点选下一处"
              : "已暂存改字到内存清单（服务未开启写入，可直接复制）");
          }
          return;
        }
      } catch (e) {
        this._toast(e.message || "保存失败");
        return;
      } finally {
        btn.disabled = false;
        this._saving = false;
      }
    }

    if (!memo) {
      if (!silentIfUnchanged) {
        this._toast("请先填写修改说明");
        this.$("comp-ta").focus();
      }
      return;
    }
    const btn = this.$("btn-save-note");
    btn.disabled = true;
    this._saving = true;
    const payload = {
      url: location.href,
      hash: normalizeHash(location.hash),
      page_title: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      intent: this.selectedIntent,
      comment: memo,
      target: this.inlineEdit?.targetSnapshot || extractTarget(this.lockedEl),
    };
    const lockedRef = this.lockedEl;
    try {
      let createdNote = null;
      if (this.serverAvailable) {
        const r = await fetch(notesUrl(), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...WRITE_HEADERS },
          body: JSON.stringify(payload),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `保存失败 (${r.status})`);
        createdNote = data.note || (Array.isArray(data.notes) ? data.notes[data.notes.length - 1] : null);
        this.notes = Array.isArray(data.notes) ? data.notes : [...this.notes, data.note];
      } else {
        createdNote = {
          id: `local-${Date.now()}`,
          status: "pending",
          created_at: new Date().toISOString(),
          ...payload,
        };
        this.notes.push(createdNote);
      }
      this._clearLock({ revertSession: false });
      this._syncDockMeta();
      this._paintPins();
      if (this.drawerOpen) this._renderDrawer();
      if (typeof WB_CONFIG.onNoteCreated === "function" && createdNote) {
        WB_CONFIG.onNoteCreated(createdNote, lockedRef);
        this._toast("已推送批注至右侧对话框，可直接点发送");
      } else {
        this._toast(this.serverAvailable ? "已加入本地待改清单，可继续点选下一处" : "已暂存到内存清单（服务未开启写入，可直接复制）");
      }
    } catch (e) {
      this._toast(e.message || "保存失败");
    } finally {
      btn.disabled = false;
      this._saving = false;
    }
  }

  async deleteNotes(ids = []) {
    const set = new Set((ids || []).filter(Boolean));
    if (!set.size) return;
    for (const nid of set) {
      if (this.serverAvailable && !String(nid).startsWith("local-")) {
        try {
          const r = await fetch(notesUrl(`/${encodeURIComponent(nid)}`), { method: "DELETE", headers: { ...WRITE_HEADERS } });
          if (r.ok) {
            const data = await r.json().catch(() => ({}));
            if (Array.isArray(data.notes)) this.notes = data.notes;
          }
        } catch {}
      }
      this.notes = this.notes.filter((n) => n.id !== nid);
    }
    this._syncDockMeta();
    this._paintPins();
    if (this.drawerOpen) this._renderDrawer();
  }

  async _patchNote(nid, patch) {
    if (this.serverAvailable) {
      const r = await fetch(notesUrl(`/${encodeURIComponent(nid)}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...WRITE_HEADERS },
        body: JSON.stringify(patch),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        this._toast(data.error || "更新失败");
        return;
      }
      this.notes = Array.isArray(data.notes) ? data.notes : this.notes;
    } else {
      const hit = this.notes.find((n) => n.id === nid);
      if (hit) Object.assign(hit, patch);
    }
    this._applyPendingTextEdits();
    this._syncDockMeta();
    this._paintPins();
    if (this.drawerOpen) this._renderDrawer();
  }

  async _deleteNote(nid) {
    if (this.serverAvailable) {
      const r = await fetch(notesUrl(`/${encodeURIComponent(nid)}`), {
        method: "DELETE",
        headers: { ...WRITE_HEADERS },
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        this._toast(data.error || "删除失败");
        return;
      }
      this.notes = Array.isArray(data.notes) ? data.notes : this.notes.filter((n) => n.id !== nid);
    } else {
      this.notes = this.notes.filter((n) => n.id !== nid);
    }
    this._applyPendingTextEdits();
    this._syncDockMeta();
    this._paintPins();
    if (this.drawerOpen) this._renderDrawer();
  }

  async _clearNotes(mode) {
    const qs = mode === "all" ? "?all=1" : "?status=done";
    if (this.serverAvailable) {
      const r = await fetch(notesUrl(qs), {
        method: "DELETE",
        headers: { ...WRITE_HEADERS },
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        this._toast(data.error || "清空失败");
        return;
      }
      this.notes = Array.isArray(data.notes) ? data.notes : [];
    } else {
      this.notes = mode === "all" ? [] : this.notes.filter((n) => n.status !== "done");
    }
    this._applyPendingTextEdits();
    this._syncDockMeta();
    this._paintPins();
    if (this.drawerOpen) this._renderDrawer();
    this._toast(mode === "all" ? "已清空全部批注" : "已清空已处理批注");
  }

  _locateNote(note, { openEdit = false } = {}) {
    const targetHash = normalizeHash(note.hash);
    const go = async () => {
      const el = resolveNoteElement(note);
      if (!el) {
        this._toast("当前页面暂未找到对应元素（可能视图已切换）");
        return;
      }
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      if (openEdit && note.text_edit) {
        this.drawerOpen = false;
        this.$("drawer").hidden = true;
        if (!this.previewEditsEnabled) {
          this.previewEditsEnabled = true;
          this._applyPendingTextEdits();
        }
        await this.setInspectActive(true);
        this._lockElement(el, { resetTrail: true });
        return;
      }
      this.previewEl = el;
      this._schedulePaint();
      setTimeout(() => {
        if (this.previewEl === el) {
          this.previewEl = null;
          this._schedulePaint();
        }
      }, 1800);
    };
    if (normalizeHash(location.hash) !== targetHash) {
      location.hash = targetHash;
      setTimeout(go, 260);
    } else {
      go();
    }
  }

  _renderDrawer(flashId = null) {
    const pending = this.notes.filter((n) => n.status === "pending");
    const done = this.notes.filter((n) => n.status === "done");
    const hasPendingTextEdits = pending.some((n) => Boolean(n.text_edit));
    const tabP = this.$("tab-pending");
    const tabD = this.$("tab-done");
    tabP.textContent = `待处理 (${pending.length})`;
    tabD.textContent = `已处理 (${done.length})`;
    tabP.classList.toggle("active", this.drawerTab === "pending");
    tabD.classList.toggle("active", this.drawerTab === "done");
    tabP.setAttribute("aria-selected", this.drawerTab === "pending" ? "true" : "false");
    tabD.setAttribute("aria-selected", this.drawerTab === "done" ? "true" : "false");

    const previewBtn = this.$("btn-preview-edits");
    previewBtn.hidden = !hasPendingTextEdits;
    previewBtn.setAttribute("aria-pressed", this.previewEditsEnabled ? "true" : "false");
    previewBtn.textContent = this.previewEditsEnabled ? "预览已改文字：开" : "预览已改文字：关";

    const list = this.drawerTab === "pending" ? pending : done;
    const body = this.$("drawer-body");
    body.innerHTML = "";
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "drawer-empty";
      empty.textContent = this.drawerTab === "pending"
        ? "暂无待处理批注。点击「标注 / 改字」后在页面点击任意元素即可写批注或直接改字。"
        : "暂无已处理批注。";
      body.appendChild(empty);
      return;
    }

    const curHash = normalizeHash(location.hash);
    list.forEach((note, idx) => {
      const t = note.target || {};
      const te = note.text_edit && typeof note.text_edit === "object" ? note.text_edit : null;
      const card = document.createElement("article");
      card.className = `note-card${flashId && note.id === flashId ? " is-flash" : ""}`;

      const top = document.createElement("div");
      top.className = "note-top";
      const num = document.createElement("span");
      num.className = `note-num${te ? " is-text-edit" : ""}`;
      num.textContent = te ? `✎#${idx + 1}` : `#${idx + 1}`;
      const mod = document.createElement("span");
      mod.className = "note-mod";
      mod.textContent = t.module_label || t.module || t.tag || "页面元素";
      const intent = document.createElement("span");
      intent.className = `note-intent${te ? " is-text-edit" : ""}`;
      intent.textContent = note.intent || (te ? "直接改字" : "修改");
      const route = document.createElement("span");
      route.className = "note-route";
      route.textContent = normalizeHash(note.hash);
      route.title = normalizeHash(note.hash);
      top.append(num, mod, intent, route);
      card.appendChild(top);

      if (this.editingNoteId === note.id) {
        if (te) {
          const origLbl = document.createElement("div");
          origLbl.className = "edit-label-sm";
          origLbl.textContent = `原文：${shortDiffText(te.before, 60)}`;
          const taAfter = document.createElement("textarea");
          taAfter.className = "comp-ta";
          taAfter.value = te.after || "";
          const memoLbl = document.createElement("div");
          memoLbl.className = "edit-label-sm";
          memoLbl.textContent = "可选修改说明";
          const taMemo = document.createElement("input");
          taMemo.type = "text";
          taMemo.className = "eb-memo";
          taMemo.value = (note.comment && !note.comment.startsWith("将文字由「")) ? note.comment : "";
          taMemo.placeholder = "不填则自动生成「原文→改后」摘要";
          const row = document.createElement("div");
          row.className = "note-actions";
          const bSave = document.createElement("button");
          bSave.type = "button";
          bSave.className = "btn-emerald";
          bSave.textContent = "保存";
          bSave.addEventListener("click", async () => {
            const nextAfter = normalizeEditText(taAfter.value, te.before || "").trim();
            if (!nextAfter) return this._toast("改后文字不能为空");
            if (nextAfter === normalizeEditText(te.before || "", te.before || "").trim()) {
              return this._toast("改后文字与原文相同（若要取消改字请点删除）");
            }
            const nextTe = { before: te.before || "", after: nextAfter };
            const el = resolveNoteElement(note);
            const savedOrig = el ? this.originalDomByEl.get(el) : null;
            if (savedOrig?.beforeNodes?.length === 1) {
              nextTe.node_patches = [{ index: 0, before: savedOrig.beforeNodes[0], after: nextAfter }];
            }
            const nextComment = taMemo.value.trim()
              || `将文字由「${shortDiffText(te.before, 30)}」改为「${shortDiffText(nextAfter, 30)}」`;
            this.editingNoteId = null;
            await this._patchNote(note.id, { text_edit: nextTe, comment: nextComment });
          });
          const bCancel = document.createElement("button");
          bCancel.type = "button";
          bCancel.className = "btn-ghost";
          bCancel.textContent = "取消";
          bCancel.addEventListener("click", () => {
            this.editingNoteId = null;
            this._renderDrawer();
          });
          row.append(bSave, bCancel);
          card.append(origLbl, taAfter, memoLbl, taMemo, row);
        } else {
          const ta = document.createElement("textarea");
          ta.className = "comp-ta";
          ta.value = note.comment || "";
          const row = document.createElement("div");
          row.className = "note-actions";
          const bSave = document.createElement("button");
          bSave.type = "button";
          bSave.className = "btn-primary";
          bSave.textContent = "保存";
          bSave.addEventListener("click", async () => {
            const nextText = ta.value.trim();
            if (!nextText) return this._toast("批注不能为空");
            this.editingNoteId = null;
            await this._patchNote(note.id, { comment: nextText });
          });
          const bCancel = document.createElement("button");
          bCancel.type = "button";
          bCancel.className = "btn-ghost";
          bCancel.textContent = "取消";
          bCancel.addEventListener("click", () => {
            this.editingNoteId = null;
            this._renderDrawer();
          });
          row.append(bSave, bCancel);
          card.append(ta, row);
        }
      } else {
        if (te) {
          const diff = document.createElement("div");
          diff.className = "note-diff";
          const rowOrig = document.createElement("div");
          rowOrig.className = "diff-row";
          const tagOrig = document.createElement("span");
          tagOrig.className = "diff-tag orig";
          tagOrig.textContent = "原文";
          const txtOrig = document.createElement("span");
          txtOrig.className = "diff-text orig";
          txtOrig.textContent = te.before || "（空）";
          rowOrig.append(tagOrig, txtOrig);

          const rowNext = document.createElement("div");
          rowNext.className = "diff-row";
          const tagNext = document.createElement("span");
          tagNext.className = "diff-tag next";
          tagNext.textContent = "改为";
          const txtNext = document.createElement("span");
          txtNext.className = "diff-text";
          txtNext.textContent = te.after || "（空）";
          rowNext.append(tagNext, txtNext);

          diff.append(rowOrig, rowNext);
          card.appendChild(diff);
          if (note.comment && !note.comment.startsWith("将文字由「")) {
            const cmt = document.createElement("div");
            cmt.className = "note-comment";
            cmt.textContent = note.comment;
            card.appendChild(cmt);
          }
        } else {
          const cmt = document.createElement("div");
          cmt.className = "note-comment";
          cmt.textContent = note.comment || "";
          card.appendChild(cmt);
        }
      }

      const det = document.createElement("details");
      det.className = "note-details";
      const sum = document.createElement("summary");
      sum.textContent = t.source ? `定位线索：${t.source}` : "展开定位详情";
      const pre = document.createElement("pre");
      pre.className = "note-meta-pre";
      pre.textContent = [
        t.module ? `module: ${t.module}` : "",
        t.source ? `source: ${t.source}` : "",
        t.selector ? `selector: ${t.selector}` : "",
        t.text_preview ? `text: ${t.text_preview}` : "",
      ].filter(Boolean).join("\n");
      det.append(sum, pre);
      card.appendChild(det);

      const actions = document.createElement("div");
      actions.className = "note-actions";

      const bLoc = document.createElement("button");
      bLoc.type = "button";
      bLoc.className = "mini-btn";
      bLoc.textContent = normalizeHash(note.hash) === curHash ? "定位" : "跳转定位";
      bLoc.addEventListener("click", () => this._locateNote(note));

      if (te && note.status === "pending") {
        const bInline = document.createElement("button");
        bInline.type = "button";
        bInline.className = "mini-btn emerald";
        bInline.textContent = "继续改字";
        bInline.addEventListener("click", () => this._locateNote(note, { openEdit: true }));
        actions.appendChild(bInline);
      }

      const bCopy = document.createElement("button");
      bCopy.type = "button";
      bCopy.className = "mini-btn";
      bCopy.textContent = "复制单条";
      bCopy.addEventListener("click", async () => {
        const ok = await this._copyText(formatSingleMarkdown(note, `#${idx + 1}`));
        this._toast(ok ? "已复制该条定位" : "已打开手动复制框");
      });

      const bEdit = document.createElement("button");
      bEdit.type = "button";
      bEdit.className = "mini-btn";
      bEdit.textContent = "编辑";
      bEdit.addEventListener("click", () => {
        this.editingNoteId = note.id;
        this._renderDrawer();
      });

      const bToggle = document.createElement("button");
      bToggle.type = "button";
      bToggle.className = "mini-btn accent";
      bToggle.textContent = note.status === "pending" ? "标为已处理" : "恢复待处理";
      bToggle.addEventListener("click", () => {
        this._patchNote(note.id, { status: note.status === "pending" ? "done" : "pending" });
      });

      const bDel = document.createElement("button");
      bDel.type = "button";
      bDel.className = "mini-btn";
      bDel.textContent = te ? "删除（还原原文）" : "删除";
      bDel.addEventListener("click", () => this._deleteNote(note.id));

      actions.append(bLoc, bCopy, bEdit, bToggle, bDel);
      card.appendChild(actions);
      body.appendChild(card);
    });
  }
}

export function initDevInspector({ autoStart = false } = {}) {
  if (!customElements.get("eval-dev-inspector")) {
    customElements.define("eval-dev-inspector", EvalDevInspector);
  }
  let el = document.querySelector("eval-dev-inspector");
  if (!el) {
    el = document.createElement("eval-dev-inspector");
    el.autoStart = Boolean(autoStart);
    document.body.appendChild(el);
  } else if (autoStart) {
    el.setInspectActive(true);
  }
  return el;
}
