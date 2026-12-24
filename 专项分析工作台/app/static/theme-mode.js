// 一站式分析工作台｜浅色 / 深色切换（v1.49，2026-12-18）
// 放在 <head> 里、先于样式执行：按记下的选择给 <html> 打 data-theme，免得刷新时先白后黑闪一下。
// 没选过就跟随系统外观（macOS「外观」浅色 / 深色 / 自动），系统切换时跟着变；点过开关后固定为所选，记在浏览器里（键 wb.theme）。
// 开关是一个日 / 月图标，自动插在每个「重启网站」图标前面（顶栏和稿件页标签栏都有），标签栏重绘后也会补上。
// 同站的其他标签页和嵌入的过程资料子页面通过 storage 事件同步。颜色全在 appearance.css。
(function () {
  var KEY = "wb.theme";
  var root = document.documentElement;
  var sys = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return v === "light" || v === "dark" ? v : null;
    } catch (e) {
      return null;
    }
  }
  function current() {
    return saved() || (sys && sys.matches ? "dark" : "light");
  }
  function apply() {
    var m = current();
    root.dataset.theme = m;
    var btns = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < btns.length; i++) paint(btns[i], m);
  }

  var SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.6 6.6 0 0 0 10.7 10.7z"/></svg>';

  // 图标画的是「点了会变成什么」：深色时显示太阳，浅色时显示月亮
  function paint(b, m) {
    var next = m === "dark" ? "浅色" : "深色";
    b.innerHTML = m === "dark" ? SUN : MOON;
    b.setAttribute("aria-label", "切换到" + next);
    b.dataset.tip = "切换到" + next;
  }
  function make(cls) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = cls + " wb-theme-btn";
    b.setAttribute("data-theme-toggle", "");
    paint(b, current());
    return b;
  }
  function mount() {
    var rs = document.querySelectorAll("[data-restart]");
    for (var i = 0; i < rs.length; i++) {
      var r = rs[i];
      var prev = r.previousElementSibling;
      if (prev && prev.hasAttribute("data-theme-toggle")) continue;
      r.parentNode.insertBefore(make(r.classList.contains("tb-icon") ? "tb-icon" : "wb-restart-btn"), r);
    }
  }
  function toggle() {
    var next = current() === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, next);
    } catch (e) {}
    apply();
  }

  apply();
  if (sys) {
    var onSys = function () {
      if (!saved()) apply();
    };
    if (sys.addEventListener) sys.addEventListener("change", onSys);
    else if (sys.addListener) sys.addListener(onSys);
  }
  window.addEventListener("storage", function (e) {
    if (e.key === KEY) apply();
  });
  document.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest("[data-theme-toggle]")) toggle();
  });
  function start() {
    mount();
    new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
