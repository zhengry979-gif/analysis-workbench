// 稿件页：「核心要点」一节（连标题，到下一个同级或更高级标题为止）显示为浅蓝背景块，和在线文档一致。
// 只给正文块加样式类，不套外层元素：修订、批注、润色都按「#paper 的直接子元素」定位正文块，套一层会让它们失灵。
// 规则与 wecom_doc.py 的 _card_key_points 一致：标题须正好是「核心要点」，可带序号。
const TITLE = /^(?:[（(]?[\d一二三四五六七八九十]+[）).、．]\s*)?核心要点$/;
const CLS = ["kp", "kp-first", "kp-last"];

function mark(paper) {
  const hit = [];
  let level = 0;
  let group = null;
  for (const el of paper.children) {
    const h = /^H([1-6])$/.exec(el.tagName);
    if (h && level && Number(h[1]) <= level) level = 0;
    if (h && !level && TITLE.test(el.textContent.trim())) {
      level = Number(h[1]);
      hit.push((group = []));
    }
    if (level && !el.hidden) group.push(el);
  }
  for (const g of hit) while (g.length > 1 && g.at(-1).tagName === "HR") g.pop(); // 结尾的分隔线留在块外
  const want = new Map();
  for (const g of hit) g.forEach((el, i) => want.set(el, [true, i === 0, i === g.length - 1]));
  for (const el of paper.children) {
    const w = want.get(el) || [false, false, false];
    CLS.forEach((c, i) => { if (el.classList.contains(c) !== w[i]) el.classList.toggle(c, w[i]); });
  }
}

let seen = null;
let watcher = null;

// 稿件页每次建好后调用；之后正文重画、插入修订卡片时自动重新标记
export function bindKeyPoints() {
  const paper = document.getElementById("paper");
  if (!paper || paper === seen) return;
  watcher?.disconnect();
  seen = paper;
  mark(paper);
  watcher = new MutationObserver(() => mark(paper));
  watcher.observe(paper, { childList: true });
}
