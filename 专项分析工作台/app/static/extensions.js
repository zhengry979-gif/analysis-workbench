// 专项分析工作台｜扩展页：工作台里的 Claude 能用的技能、插件、连接器。
// 同步方向：claude.ai 账号 → 本机（自动）；本机安装的只留在这台电脑。所以每一项都标来源。
// 数据来自 /api/extensions（后端经 Claude 代理的命令行读写本机 ~/.claude，见 app/extensions.py）。
import { api, send, esc, markdown, toast, relTime, debounce } from "./util.js";

const TABS = { skills: "技能", plugins: "插件", connectors: "连接器" };
const SOURCE = {
  account: { label: "账号同步", tip: "存在 claude.ai 账号里，Claude 客户端和这里都能用。要增删改请到 claude.ai。" },
  project: { label: "项目", tip: "放在 Work Documents 项目目录里，只对在这个目录下工作的 Agent 生效。" },
  plugin: { label: "插件自带", tip: "随已启用的插件一起提供。" },
  local: { label: "仅本机", tip: "只装在这台 Mac 的 Claude Code 里，不会出现在 Claude 客户端的聊天和 Cowork 里。" },
};
const CONN_STATE = {
  ok: ["已连接", "good"], auth: ["待授权", "warn"], pending: ["待批准", "warn"], off: ["已停用", "off"], bad: ["连不上", "bad"],
};
const EXT_LINK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>';

const st = {
  root: null, tab: "skills", data: null, conn: null, connLoading: false,
  market: { q: "", market: "", items: [], total: 0, loading: false, error: "", loaded: false, counts: [] },
  busy: new Set(), // 正在安装 / 卸载 / 启停的插件或市场
  token: 0,
};

const chip = (source) => `<span class="x-src" data-src="${esc(source)}" title="${esc(SOURCE[source]?.tip || "")}">${esc(SOURCE[source]?.label || source)}</span>`;
const ext = (href, text, cls = "x-link") => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}${EXT_LINK}</a>`;
const lastLine = (msg) => String(msg || "").trim().split("\n").pop();

export async function renderExtensions(root, { tab } = {}) {
  st.root = root;
  st.tab = TABS[tab] ? tab : "skills";
  const token = ++st.token;
  document.title = "扩展｜一站式分析工作台";
  if (!st.data) root.innerHTML = '<p class="loading">正在读取本机的技能、插件…</p>';
  else paint();
  try {
    const data = await api("extensions");
    if (token !== st.token) return;
    st.data = data;
  } catch (e) {
    if (token !== st.token) return;
    if (!st.data) {
      root.innerHTML = `<p class="error">${esc(e.status === 404 ? "这个页面需要新版后端：请重启一次工作台（关掉终端窗口后重新双击「启动工作台.command」）。" : e.message)}</p>`;
      return;
    }
    toast(e.message, "error");
  }
  paint();
  if (st.tab === "connectors") loadConnectors();
  if (st.tab === "plugins" && !st.market.loaded) loadMarket();
}

async function reload(force = false) {
  try {
    st.data = await api(`extensions${force ? "?refresh=1" : ""}`);
  } catch (e) {
    toast(e.message, "error");
  }
  if (st.root?.isConnected) paint();
}

// ---------------------------------------------------------------- 框架
function statusLine(d) {
  const c = d.cli;
  if (!c.installed) return `<p class="note warn x-status">没找到 Claude 代理（claude-agent-acp），只能列出目录里的技能。安装方法见 README「Agent 安装与登录」。</p>`;
  const bits = [`Claude Code <span class="num">${esc(c.version || "?")}</span>`];
  const warn = [];
  if (c.logged_in === false) warn.push("Claude 还没登录，账号里的技能、插件、连接器不会出现。到任意稿件的 Agent 面板点「登录」。");
  else if (c.logged_in) bits.push("已用订阅账号登录");
  if (!c.sync_supported) warn.push("这个版本的 Claude 代理还不支持账号同步，升级代理后才会自动带上 claude.ai 里的技能和插件。");
  else bits.push(`账号同步：技能${c.sync.skills ? "开" : "关"}、插件${c.sync.plugins ? "开" : "关"}`);
  if (c.sync_supported && (!c.sync.skills || !c.sync.plugins)) warn.push("账号同步在 ~/.claude/settings.json 里被关掉了一部分（syncClaudeAiSkills / syncClaudeAiPlugins）。");
  return `<p class="x-status">${bits.join('<span class="x-dot" aria-hidden="true">·</span>')}</p>
    ${warn.map((w) => `<p class="note warn">${esc(w)}</p>`).join("")}
    ${(d.errors || []).map((w) => `<p class="note warn">${esc(w)}</p>`).join("")}`;
}

function paint() {
  const d = st.data;
  const counts = {
    skills: d.skills.length, plugins: d.plugins.length,
    connectors: st.conn ? st.conn.items.length : null,
  };
  st.root.innerHTML = `
    <header class="pl-head" data-module="extensions-head" data-module-label="扩展页眉" data-source="app/static/extensions.js#paint">
      <div class="pl-head-main">
        <h1>扩展</h1>
        <p class="pl-lede">工作台里的 Claude 能用的技能、插件和连接器。在 claude.ai 账号里添加的，会自动同步到这里和 Claude 客户端；在这里安装的，只留在这台 Mac。</p>
      </div>
      <button type="button" class="btn" id="x-refresh" title="重新读取本机数据">刷新</button>
      ${ext(d.customize_url, "去 claude.ai 管理账号扩展", "btn primary x-btn-link")}
    </header>
    ${statusLine(d)}
    <div class="x-tabs" role="tablist" aria-label="扩展类别">
      ${Object.entries(TABS).map(([k, label]) => `<a role="tab" href="#/x/${k}" class="x-tab${k === st.tab ? " active" : ""}" aria-selected="${k === st.tab}">${label}${counts[k] == null ? "" : `<span class="num">${counts[k]}</span>`}</a>`).join("")}
    </div>
    <div id="x-body">${st.tab === "skills" ? skillsHtml(d) : st.tab === "plugins" ? pluginsHtml(d) : connectorsHtml(d)}</div>`;
  bind();
}

function bind() {
  const root = st.root;
  root.querySelector("#x-refresh")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = "刷新中…";
    st.market.loaded = false;
    await reload(true);
    if (st.tab === "connectors") loadConnectors(true);
    if (st.tab === "plugins") loadMarket({ force: true });
  });
  root.querySelectorAll("[data-skill]").forEach((b) => b.addEventListener("click", () => openSkill(st.data.skills[Number(b.dataset.skill)])));
  root.querySelectorAll("[data-plugin-act]").forEach((b) => b.addEventListener("click", () => pluginAct(b.dataset.pluginAct, b.dataset.id)));
  root.querySelectorAll("[data-market-act]").forEach((b) => b.addEventListener("click", () => marketAct(b.dataset.marketAct, b.dataset.name, b.dataset.claudeai === "1")));
  root.querySelector("#x-conn-refresh")?.addEventListener("click", () => loadConnectors(true));
  const search = root.querySelector("#x-market-q");
  if (search) {
    search.addEventListener("input", debounce(() => { st.market.q = search.value.trim(); loadMarket(); }, 260));
    root.querySelector("#x-market-sel")?.addEventListener("change", (e) => { st.market.market = e.target.value; loadMarket(); });
    root.querySelector("#x-market-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = new FormData(e.target).get("source")?.toString().trim();
      if (v) marketAct("add", v);
    });
  }
  bindMarketList();
}

// ---------------------------------------------------------------- 技能
function skillsHtml(d) {
  const groups = ["account", "project", "plugin", "local"];
  const empty = {
    account: `账号里还没有技能，或者还没同步下来（约每 10 分钟同步一次）。${ext(`${d.customize_url}/skills`, "去 claude.ai 添加")}`,
    local: "没有只装在本机的技能（目录：<code>~/.claude/skills/</code>）。",
  };
  const idx = new Map(d.skills.map((s, i) => [s, i]));
  return groups.map((g) => {
    const items = d.skills.filter((s) => s.source === g);
    if (!items.length && !empty[g]) return "";
    return `<section class="x-group">
      <h2>${esc(SOURCE[g].label)}<span class="num">${items.length}</span><small>${esc(SOURCE[g].tip)}</small></h2>
      ${items.length ? `<div class="x-rows">${items.map((s) => `
        <button type="button" class="x-row x-row-btn" data-skill="${idx.get(s)}">
          <span class="x-name">${esc(s.name)}</span>
          <span class="x-desc">${esc(s.description || "（没有写说明）")}</span>
          <span class="x-meta">${g === "plugin" ? esc(s.note.split("@")[0]) : g === "project" ? esc(s.note) : ""}</span>
        </button>`).join("")}</div>` : `<p class="hb-clear">${empty[g]}</p>`}
    </section>`;
  }).join("") + `<p class="x-foot">新增或修改账号里的技能要到 claude.ai；项目技能直接改 <code>${esc(d.project_root)}/.agents/skills/</code> 下的文件，或让 Agent 来改。</p>`;
}

async function openSkill(s) {
  if (!s) return;
  const dlg = document.getElementById("dlg-panel");
  const body = document.getElementById("dlg-panel-body");
  document.getElementById("dlg-panel-title").textContent = `技能 · ${s.name}`;
  body.innerHTML = '<p class="loading">加载中…</p>';
  dlg.showModal();
  try {
    const r = await api(`extensions/skill?path=${encodeURIComponent(s.path)}`);
    const text = r.text.replace(/^---\n[\s\S]*?\n---\n?/, "");
    body.innerHTML = `
      <p class="x-skill-meta">${chip(s.source)}<code>${esc(r.show_path)}</code></p>
      ${s.description ? `<p class="x-skill-desc">${esc(s.description)}</p>` : ""}
      ${s.source === "account" ? `<p class="note info small">这是账号里的技能，本机这份是只读副本，改了也会被下次同步覆盖。要改请到 claude.ai。</p>` : ""}
      <div class="ag-msg agent x-skill-body">${markdown(text)}</div>
      ${r.files.length ? `<details class="x-skill-files"><summary>附带文件 <span class="num">${r.files.length}</span></summary><ul>${r.files.map((f) => `<li><code>${esc(f)}</code></li>`).join("")}</ul></details>` : ""}`;
  } catch (e) {
    body.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// ---------------------------------------------------------------- 插件
function partsText(p) {
  const x = p.parts || {};
  return [x.skills && `${x.skills} 个技能`, x.commands && `${x.commands} 条命令`, x.agents && `${x.agents} 个子代理`, x.mcp && "连接器", x.hooks && "钩子"].filter(Boolean).join("、");
}

function pluginRow(p) {
  const busy = st.busy.has(p.id);
  const acct = p.source === "account";
  return `<div class="x-row${p.enabled ? "" : " off"}">
    <span class="x-name">${esc(p.name)}${p.version ? `<small class="num">${esc(p.version.split("-")[0])}</small>` : ""}</span>
    <span class="x-desc">${esc(p.description || "（没有说明）")}${partsText(p) ? `<small>含 ${esc(partsText(p))}</small>` : ""}${(p.errors || []).map((e) => `<small class="x-err">${esc(e)}</small>`).join("")}</span>
    <span class="x-meta">${chip(p.source)}${acct ? "" : `<small>${esc(p.marketplace)}</small>`}</span>
    <span class="x-acts">
      <button type="button" class="x-switch" role="switch" aria-checked="${p.enabled}" data-plugin-act="${p.enabled ? "disable" : "enable"}" data-id="${esc(p.id)}" ${busy ? "disabled" : ""} title="${p.enabled ? "已启用，点一下在本机停用" : "已停用，点一下启用"}"><span class="visually-hidden">${p.enabled ? "停用" : "启用"} ${esc(p.name)}</span></button>
      ${acct ? "" : `<button type="button" class="btn small" data-plugin-act="update" data-id="${esc(p.id)}" ${busy ? "disabled" : ""}>更新</button>
      <button type="button" class="btn small x-danger" data-plugin-act="uninstall" data-id="${esc(p.id)}" ${busy ? "disabled" : ""}>卸载</button>`}
    </span>
  </div>`;
}

function pluginsHtml(d) {
  const m = st.market;
  const mk = d.marketplaces || { configured: [], from_account: [] };
  const disabled = d.cli.installed ? "" : "disabled";
  return `
    <section class="x-group">
      <h2>已安装<span class="num">${d.plugins.length}</span><small>开关只影响这台 Mac。安装、启停之后，新开的对话才生效。</small></h2>
      ${d.plugins.length ? `<div class="x-rows">${d.plugins.map(pluginRow).join("")}</div>` : `<p class="hb-clear">还没有插件。可以在下面的市场里装到本机，或者${ext(`${d.customize_url}/plugins`, "去 claude.ai 装到账号")}，两边都能用。</p>`}
    </section>
    <section class="x-group">
      <h2>插件市场<small>从这里安装的插件标为「仅本机」。想让 Claude 客户端也有，请到 claude.ai 安装同一个插件。</small></h2>
      <div class="x-market-bar">
        <label class="hb-search" aria-label="搜索插件"><input type="search" id="x-market-q" placeholder="搜索名称或说明，例如 pdf、design" value="${esc(m.q)}" autocomplete="off" ${disabled}></label>
        <select id="x-market-sel" class="x-select" aria-label="市场来源" ${disabled}>
          <option value="">全部市场</option>
          ${mk.configured.map((x) => `<option value="${esc(x.name)}" ${m.market === x.name ? "selected" : ""}>${esc(x.builtin ? "Anthropic 官方目录" : x.name)}</option>`).join("")}
        </select>
        <span class="x-market-count" id="x-market-count"></span>
      </div>
      <div id="x-market-list">${marketListHtml()}</div>
    </section>
    <section class="x-group">
      <h2>市场来源<span class="num">${mk.configured.length}</span><small>插件目录从哪里来。可以加 GitHub 上的第三方市场。</small></h2>
      <div class="x-rows">${mk.configured.map((x) => `
        <div class="x-row">
          <span class="x-name">${esc(x.builtin ? "Anthropic 官方目录" : x.name)}</span>
          <span class="x-desc">${esc(x.builtin ? "内置，随 Claude Code 提供" : x.source)}</span>
          <span class="x-meta">${x.account ? chip("account") : ""}</span>
          <span class="x-acts">${x.builtin ? "" : `<button type="button" class="btn small" data-market-act="update" data-name="${esc(x.name)}" ${st.busy.has(`m:${x.name}`) ? "disabled" : ""}>更新目录</button>
            <button type="button" class="btn small x-danger" data-market-act="remove" data-name="${esc(x.name)}" ${st.busy.has(`m:${x.name}`) ? "disabled" : ""}>移除</button>`}</span>
        </div>`).join("")}
        ${mk.from_account.map((x) => `
        <div class="x-row">
          <span class="x-name">${esc(x.name)}</span>
          <span class="x-desc">claude.ai 账号里的市场，还没加到本机</span>
          <span class="x-meta">${chip("account")}</span>
          <span class="x-acts"><button type="button" class="btn small" data-market-act="add" data-name="${esc(x.name)}" data-claudeai="1" ${st.busy.has(`m:${x.name}`) ? "disabled" : ""}>加到本机</button></span>
        </div>`).join("")}
      </div>
      <form id="x-market-form" class="x-market-add">
        <label class="hb-search" aria-label="添加市场"><input name="source" placeholder="所有者/仓库，或 https 地址" autocomplete="off" spellcheck="false" ${disabled}></label>
        <button type="submit" class="btn" ${disabled}>添加市场</button>
      </form>
    </section>`;
}

function marketListHtml() {
  const m = st.market;
  if (!st.data.cli.installed) return `<p class="hb-clear">需要先安装 Claude 代理才能浏览市场。</p>`;
  if (m.error) return `<p class="error">${esc(m.error)}</p>`;
  if (!m.loaded) return `<p class="loading">正在读取插件目录…</p>`;
  if (!m.items.length) return `<p class="hb-clear">${m.q ? `没有名称或说明里带「${esc(m.q)}」的插件。换个英文关键词试试。` : "这个市场里没有可装的插件。"}</p>`;
  const multi = (m.counts || []).length > 1;
  return `<div class="x-rows">${m.items.map((a) => {
    const busy = st.busy.has(a.id);
    return `<div class="x-row">
      <span class="x-name">${esc(a.name)}${a.version ? `<small class="num">${esc(a.version)}</small>` : ""}</span>
      <span class="x-desc">${esc(a.description || "（没有说明）")}</span>
      <span class="x-meta">${multi ? `<small>${esc(a.marketplace === "anthropic-plugin-directory" ? "官方目录" : a.marketplace)}</small>` : ""}${a.url ? ext(a.url, "来源") : ""}</span>
      <span class="x-acts"><button type="button" class="btn small" data-plugin-act="install" data-id="${esc(a.id)}" ${busy ? "disabled" : ""}>${busy ? "安装中…" : "安装到本机"}</button></span>
    </div>`;
  }).join("")}</div>
  ${m.items.length < m.total ? `<p class="x-more"><button type="button" class="btn" id="x-market-more" ${m.loading ? "disabled" : ""}>${m.loading ? "加载中…" : `再看 ${Math.min(60, m.total - m.items.length)} 个`}</button></p>` : ""}`;
}

function bindMarketList() {
  const mount = st.root.querySelector("#x-market-list");
  if (!mount) return;
  mount.querySelectorAll("[data-plugin-act]").forEach((b) => b.addEventListener("click", () => pluginAct(b.dataset.pluginAct, b.dataset.id)));
  mount.querySelector("#x-market-more")?.addEventListener("click", () => loadMarket({ more: true }));
  const cnt = st.root.querySelector("#x-market-count");
  const m = st.market;
  if (cnt) cnt.innerHTML = m.loaded && !m.error ? `${m.q || m.market ? "找到" : "共"} <span class="num">${m.total}</span> 个可装` : "";
}

function paintMarket() {
  const mount = st.root?.querySelector("#x-market-list");
  if (!mount) return;
  mount.innerHTML = marketListHtml();
  bindMarketList();
}

let marketSeq = 0;
async function loadMarket({ more = false, force = false } = {}) {
  const m = st.market;
  if (!st.data?.cli.installed) return;
  const seq = ++marketSeq;
  m.loading = true;
  if (!more) m.error = "";
  if (more) paintMarket();
  try {
    const offset = more ? m.items.length : 0;
    const r = await api(`extensions/available?q=${encodeURIComponent(m.q)}&market=${encodeURIComponent(m.market)}&offset=${offset}&limit=60${force ? "&refresh=1" : ""}`);
    if (seq !== marketSeq) return;
    m.items = more ? m.items.concat(r.items) : r.items;
    m.total = r.total;
    m.counts = r.marketplaces;
    m.loaded = true;
  } catch (e) {
    if (seq !== marketSeq) return;
    m.error = e.message;
    m.loaded = true;
  }
  m.loading = false;
  paintMarket();
}

const ACT_LABEL = { install: "安装", uninstall: "卸载", enable: "启用", disable: "停用", update: "更新" };

async function pluginAct(action, id, accept = null) {
  if (st.busy.has(id)) return;
  const name = id.split("@")[0];
  if (action === "install" && !accept && !confirm(`把插件「${name}」安装到这台 Mac？\n\n插件可以带技能、命令、连接器和钩子，之后会在工作台的 Claude 对话里运行。只安装你信得过的来源。\n它只在本机生效，不会出现在 Claude 客户端的聊天里。`)) return;
  if (action === "uninstall" && !confirm(`从这台 Mac 卸载插件「${name}」？`)) return;
  st.busy.add(id);
  if (st.tab === "plugins") paint();
  let res;
  try {
    res = await send("extensions/plugins", { action, id, accept });
  } catch (e) {
    res = { ok: false, message: e.message };
  }
  st.busy.delete(id);
  if (!res.ok && res.confirm && !accept) {
    // 这个插件靠运行一条命令来安装：把命令给人看过再继续
    if (st.root?.isConnected) paint();
    if (confirm(`安装「${name}」需要在本机运行下面这条由市场声明的命令：\n\n${res.confirm.command}\n\n看过并确认没问题再继续。运行它吗？`)) return pluginAct(action, id, res.confirm.sha256);
    return;
  }
  toast(res.ok ? `已${ACT_LABEL[action]}：${name}${action === "enable" || action === "install" ? "，新开的对话生效" : ""}` : `${ACT_LABEL[action]}失败：${lastLine(res.message) || "未知原因"}`, res.ok ? "ok" : "error");
  if (res.ok && (action === "install" || action === "uninstall")) {
    st.market.items = st.market.items.filter((a) => a.id !== id);
    if (action === "install") st.market.total = Math.max(0, st.market.total - 1);
    else st.market.loaded = false;
    st.conn = null;
  }
  await reload();
  if (st.tab === "plugins" && !st.market.loaded) loadMarket();
}

async function marketAct(action, target, claudeai = false) {
  const key = `m:${target}`;
  if (st.busy.has(key)) return;
  if (action === "remove" && !confirm(`移除市场「${target}」？从它安装的插件也会一并卸载。`)) return;
  if (action === "add" && !claudeai && !confirm(`添加市场「${target}」？\n\n市场是第三方维护的插件目录。只添加你信得过的来源。`)) return;
  st.busy.add(key);
  if (st.tab === "plugins") paint();
  toast(action === "add" ? "正在下载市场目录，可能要一会儿…" : action === "update" ? "正在更新目录…" : "正在移除…");
  let res;
  try {
    res = await send("extensions/marketplaces", { action, target, claudeai });
  } catch (e) {
    res = { ok: false, message: e.message };
  }
  st.busy.delete(key);
  toast(res.ok ? { add: "已添加市场", update: "目录已更新", remove: "已移除市场" }[action] : `操作失败：${lastLine(res.message) || "未知原因"}`, res.ok ? "ok" : "error");
  st.market.loaded = false;
  if (action === "remove" && st.market.market === target) st.market.market = "";
  await reload(true);
  if (st.tab === "plugins") loadMarket();
}

// ---------------------------------------------------------------- 连接器
function connectorsHtml(d) {
  const c = st.conn;
  const head = `<section class="x-group">
    <h2>连接器${c ? `<span class="num">${c.items.length}</span>` : ""}<small>新增连接器和登录授权都在 claude.ai 完成，授权后这里和 Claude 客户端同时可用。</small></h2>`;
  if (!d.cli.installed) return `${head}<p class="hb-clear">需要先安装 Claude 代理才能查看连接器。</p></section>`;
  if (st.connError) return `${head}<p class="error">${esc(st.connError)}</p><p class="x-more"><button type="button" class="btn" id="x-conn-refresh">重试</button></p></section>`;
  if (!c) return `${head}<p class="loading">正在逐个检查连接，通常要十几秒…</p></section>`;
  const rows = c.items.map((x) => {
    const [label, tone] = CONN_STATE[x.state] || CONN_STATE.bad;
    const fix = x.state === "auth" && x.source === "account" ? ext(`${d.customize_url}/connectors`, "去 claude.ai 授权") : "";
    return `<div class="x-row">
      <span class="x-name">${esc(x.name)}</span>
      <span class="x-desc">${esc(x.host || (x.kind === "local" ? "本机进程" : ""))}${x.plugin ? `<small>来自插件 ${esc(x.plugin)}</small>` : ""}</span>
      <span class="x-meta">${chip(x.source)}</span>
      <span class="x-acts"><span class="x-state" data-tone="${tone}">${label}</span>${fix}</span>
    </div>`;
  }).join("");
  return `${head}
    ${c.items.length ? `<div class="x-rows">${rows}</div>` : `<p class="hb-clear">${esc(c.note || "没有配置任何连接器。")}${d.cli.logged_in === false ? "" : ` ${ext(`${d.customize_url}/connectors`, "去 claude.ai 添加")}`}</p>`}
    <p class="x-foot">${st.connLoading ? "正在重新检查…" : `检查于 ${esc(relTime(c.checked_at))}`}
      <button type="button" class="btn small" id="x-conn-refresh" ${st.connLoading ? "disabled" : ""}>重新检查</button>
      ${ext(`${d.customize_url}/connectors`, "在 claude.ai 添加或授权连接器")}</p>
    <p class="x-foot">说明：Claude 桌面客户端的本地扩展（Desktop Extensions）只在客户端里运行，这里用不了，也不会列出来。</p>
  </section>`;
}

async function loadConnectors(force = false) {
  if (st.connLoading || !st.data?.cli.installed) return;
  if (st.conn && !force) return;
  st.connLoading = true;
  st.connError = "";
  if (st.tab === "connectors" && st.root?.isConnected) paint();
  try {
    st.conn = await api(`extensions/connectors${force ? "?refresh=1" : ""}`);
  } catch (e) {
    st.connError = e.message;
  }
  st.connLoading = false;
  if (st.tab === "connectors" && st.root?.isConnected) paint();
}
