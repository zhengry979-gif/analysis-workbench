// 一站式分析工作台｜配色方案切换（试看用）
// 默认是藏青（2026-12-16 本人选定）。地址后面加 ?skin=graphite｜mac｜pine（旧的墨绿）试看别的，?skin=default 回到默认；选择记在浏览器里。
// 各方案只是 theme.css 末尾「配色方案」一段里的一组颜色变量。放在 <head> 里先于样式执行，避免换色闪一下。
(function () {
  try {
    var m = /[?&]skin=([\w-]+)/.exec(location.search);
    if (m) localStorage.setItem("wb.skin.v2", m[1]);
    var s = localStorage.getItem("wb.skin.v2");
    if (s && s !== "default") document.documentElement.dataset.skin = s;
  } catch (e) {}
})();
