// 一站式分析工作台｜热点资讯：把采集端写的长段 AI 文本压成周报条目的样子（事件简介、具体介绍、参考资料）
// 采集端的 ai_rating_reason（为什么值得看）和 compressed_summary（核心事实）里混着大量流程记录：
// 查重、归并、升降星、推不推群、本轮打开了什么页面、补漏时间……这些是给采集端自己看的，筛选时用不上。
// 这里只在页面上做减法，不改热点库里的原文；原文在每条下面的「看 AI 原文」里一字不差。

// 核心事实里常见的「标签：」段。前两组整段不看（元信息已在标题行，或是评星过程），第三组当「待核实」。
const DROP_LABELS = ["子类", "渠道", "事件时间", "事件日期", "事件日期／补漏日期", "补漏日期", "仓库时间", "补漏说明", "Steam 评价", "口径", "现状口径",
  "评价", "评估", "交叉核验", "一手线索", "官方站"];
const CAVEAT_LABELS = ["未实测边界", "边界", "已知限制", "权限与限制"];
const LABEL_RE = /([\u4e00-\u9fa5A-Za-z／/ ]{2,12})：/g;

// 一小句里出现这些词，基本是流程记录或评星依据，不是事件本身
const PROCESS = new RegExp([
  "检索", "命中", "归并", "去重", "升星", "降星", "强制", "静默", "留底", "企微", "推群", "不推", "刷屏", "三端", "全库", "索引",
  "同键", "复用.{0,8}键", "canonical", "补漏", "本轮", "本窗口", "窗口起点", "窗口内", "回填", "入库", "收录", "已打开", "打开原文", "核对",
  "读取时", "校准", "纠偏", "下调", "上调", "\\d(?:\\.\\d)? ?星", "档", "加分", "重复计数", "交叉说明", "首发于", "精确到秒", "不宜",
  "不作为", "不把", "不宣称", "日粒度", "无时区", "HTTP \\d{3}", "返回", "GitHub API", "源码整理", "转述", "搜索摘要", "按共享规则", "扩围", "按 ?\\d{1,2}-\\d{1,2}",
  "按.{0,6}规则", "评级", "事件键", "(?:Grok|WorkBuddy|Antigravity) ?端", "https?://", "链接解析为", "标题《", "标题为", "署名", "镜像", "\\d{4}-\\d{2}-\\d{2}T\\d{2}:", "即北京时间", "发文时间", "同口径", "\\d{1,2}:\\d{2}Z", "每周回顾", "亦将其列为", "观察稿", "为准", "最新仍为", "user_title", "据.{0,6}数据）", "基础评", "只扣一次", "不评更高", "原因：", "早于", "晚于", "过去 ?24 ?小时", "近 ?\\d+ ?天", "已作为.{0,8}条目",
].join("|"));
// 这些是「还没核实 / 只是自称」的提示，单独拎出来放在「待核实」
const CAVEAT = /(未实测|未实际|未验证|未核实|未获确认|未亲手|自称|自述|无第三方|未在托管环境)/;

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const sentences = (s) => clean(s).split(/(?<=[。；！？!?])\s*/).map((x) => x.trim()).filter(Boolean);
const parts = (s) => s.replace(/[。；！？!?]$/, "").split(/[，,]\s*/).map((x) => x.trim()).filter(Boolean);

// 去掉一句里的流程小句；剩下太短就整句不要
function strip(sentence) {
  const kept = parts(sentence).filter((p) => !PROCESS.test(p));
  const out = kept.join("，").replace(/^(?:但|而且|并且|且|但是)\s*/, "");
  return out.length >= 10 ? out : "";
}

// 「标签：内容」拆段；没有已知标签时整段当一段
function segments(text) {
  const t = clean(text);
  const known = new Set([...DROP_LABELS, ...CAVEAT_LABELS]);
  const cuts = [];
  for (const m of t.matchAll(LABEL_RE)) {
    const label = m[1].trim();
    const before = t[m.index - 1];
    if ((m.index === 0 || /[。；\s]/.test(before)) && (known.has(label) || /^(事实|事实核验|要点|要点摘录|传播证据|可玩状态|国内报道|技术中台意义)$/.test(label))) {
      cuts.push({ at: m.index, end: m.index + m[0].length, label });
    }
  }
  if (!cuts.length) return [{ label: "", text: t }];
  const out = [];
  if (cuts[0].at > 0) out.push({ label: "", text: t.slice(0, cuts[0].at) });
  cuts.forEach((c, i) => out.push({ label: c.label, text: t.slice(c.end, cuts[i + 1]?.at ?? t.length) }));
  return out;
}

const shorten = (s, n) => (s.length > n ? `${s.slice(0, n - 1).replace(/[，、；\s]+$/, "")}…` : s);

// 标题：冒号前是主干，后面是补充；没有冒号但很长时，从第一个逗号断开
export function splitTitle(title) {
  const t = clean(title);
  let i = t.search(/[：:]/);
  if (i < 6 || i > 56) {
    const c = t.search(/[，,]/);
    i = t.length > 48 && c >= 14 && c <= 64 ? c : -1;
  }
  return i > 0 ? { head: t.slice(0, i), deck: t.slice(i + 1).trim() } : { head: t, deck: "" };
}

// 按周报条目的写法排：事件简介（一段）→ 具体介绍（至多 3 条，「**短标题**：正文」）→ 参考资料（1–2 个链接）。
// 不要「一句话点评」（本人 2026-12-21 定），所以采集端的「为什么值得看」只留在 AI 原文里。
// 采集端以后若直接给 weekly_title / event_brief / key_points / subject_region / suggested_type / review_notes，原样用。
export function digest(ev) {
  const refs = (ev.sources || []).slice(0, 2);
  if (ev.event_brief || (Array.isArray(ev.key_points) && ev.key_points.length)) {
    const pts = (ev.key_points || []).map((p) => (typeof p === "string" ? { title: "", text: clean(p) } : { title: clean(p.title), text: clean(p.text) }))
      .filter((p) => p.text).slice(0, 3);
    const note = clean(ev.review_notes);
    if (note) pts.push({ title: "待核实", text: note }); // 采集端写的未核实 / 自述未实测之处
    return { brief: clean(ev.event_brief), points: pts, refs, title: clean(ev.weekly_title), region: clean(ev.subject_region), type: clean(ev.suggested_type) };
  }
  const caveats = []; // 句子里顺带说的「自称 / 未实测」
  const bounds = []; // 「未实测边界：」这类专门的段，优先用
  const take = (s) => {
    if (CAVEAT.test(s) && !strip(s.replace(/[^，,]*(未实测|未实际|未验证|未核实|未获确认|未亲手|无第三方|未在托管环境)[^，,。；]*/g, ""))) {
      const c = parts(s).filter((p) => CAVEAT.test(p) && !/星|档|推/.test(p)).join("，");
      if (c.length >= 6) caveats.push(c);
      return "";
    }
    return strip(s);
  };

  // 核心事实去掉元信息段和流程句后，按句排好
  const facts = [];
  const quotes = []; // 整句只是一段引文的，放到后面
  for (const seg of segments(ev.summary)) {
    if (CAVEAT_LABELS.includes(seg.label)) {
      for (const s of sentences(seg.text)) {
        const c = parts(s).filter((p) => !PROCESS.test(p)).join("，");
        if (c.length >= 6) bounds.push(c);
      }
      continue;
    }
    // 子类、渠道、事件时间这类标签只管它后面的第一句；之后没有新标签的句子仍是事实
    const list = sentences(seg.text).slice(DROP_LABELS.includes(seg.label) ? 1 : 0);
    for (const s of list) {
      const k = take(s);
      if (!k || facts.some((p) => p.slice(0, 16) === k.slice(0, 16))) continue;
      (/^[「“"].*[」”"]$/.test(k) ? quotes : facts).push(k);
    }
  }
  facts.push(...quotes);
  // 事件简介：前一两句，凑到 60 字左右为止；其余的前三句做具体介绍
  let brief = "";
  let i = 0;
  while (i < facts.length && (brief.length < 60 || i < 1) && brief.length + facts[i].length <= 220) {
    brief += (brief ? "。" : "") + facts[i];
    i += 1;
  }
  if (!brief) brief = strip(sentences(ev.summary)[0] || "") || sentences(ev.summary)[0] || sentences(ev.why)[0] || "";
  const points = facts.slice(i, i + 3).map((t) => ({ title: "", text: shorten(t, 120) }));
  const caveat = (bounds[0] || caveats[0] || "").replace(/^(?:但|而且|并且|且|但是)\s*/, "");
  if (caveat) {
    if (points.length >= 3) points.pop();
    points.push({ title: "待核实", text: shorten(caveat, 90) });
  }
  return { brief: shorten(brief, 220) + (/[。！？]$/.test(brief) ? "" : "。"), points, refs, title: "", region: "", type: "" };
}
