// Agent 连接引导与一键更新。
// - mountSetupGuide：某个 Agent 的代理还没装时，在对话面板空白处给出「装 Node → 装代理 → 登录」三步，装好后点「重新检测」。
//   登录按钮带 data-act="login"，点击由 agent-panel.js 现有的登录逻辑处理。
// - openAgentUpdate：模型菜单底部「更新模型」打开的弹窗。逐个代理显示已装版本和最新版本，
//   点「更新」= 升级代理 + 重新读一次它的模型列表；代理报了列表里没有的新模型时，点「加入列表」才写进 agents.json。
// - openAgentSetup：把安装引导放进弹窗，不动当前对话（模型菜单里的「安装 WorkBuddy」用）。
// - openAgentLogin：WorkBuddy 这类在浏览器里登录的代理，打开登录页并等结果（后端见 app/workbuddy.py）。
// 后端见 app/agent_update.py。
import { api, send, esc, toast } from "./util.js";

const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("已复制", "ok");
  } catch {
    toast("复制失败，请手动选中复制", "error");
  }
}

function cmdRow(cmd) {
  return `<div class="ag-setup-cmd"><code>${esc(cmd)}</code><button type="button" class="icon-btn" data-setup-copy="${esc(cmd)}" title="复制" aria-label="复制命令">${ICON_COPY}</button></div>`;
}

// el：放引导的容器；agentId：当前选中的代理；onReady：检测到已安装后调用（面板据此刷新成正常状态）
export async function mountSetupGuide(el, agentId, onReady) {
  if (!el) return;
  el.innerHTML = '<p class="muted small">正在检测本机环境…</p>';
  let st;
  try {
    st = await api("agents/setup");
  } catch (e) {
    el.innerHTML = `<p class="error">没检测出来：${esc(e.message)}</p>`;
    return;
  }
  if (!el.isConnected) return;
  const a = st.agents.find((x) => x.id === agentId);
  if (!a) return;
  if (a.installed) return onReady?.();
  const steps = [];
  if (a.kind === "npm") {
    steps.push({
      done: st.npm,
      title: "安装 Node.js",
      body: st.npm ? "" : '<p>到 <a href="https://nodejs.org/" target="_blank" rel="noopener">nodejs.org</a> 下载安装长期支持版，装完回来点「重新检测」。</p>',
    });
    steps.push({
      done: false,
      title: `安装 ${a.name} 的连接程序`,
      body: `<p>打开终端（Windows 是命令提示符），运行：</p>${cmdRow(a.install_cmd)}`,
    });
  } else if (a.kind === "app") {
    steps.push({
      done: false,
      title: `安装 ${a.name} 桌面版`,
      body: `<p>到 <a href="${esc(a.install_url)}" target="_blank" rel="noopener">${esc(a.install_url.replace(/^https?:\/\/|\/$/g, ""))}</a> 下载安装。电脑上已经有 ${esc(a.name)} 的，更新到最新版即可。</p>`,
    });
  } else {
    steps.push({
      done: false,
      title: `安装 ${a.name} 命令行（${a.command}）`,
      body: `<p>按官方安装说明装好 <code>${esc(a.command)}</code>：</p>${cmdRow(a.install_url)}`,
    });
  }
  steps.push({
    done: false,
    title: a.kind === "app" ? "连接并选一个模型" : "用自己的订阅账号登录",
    body: a.kind === "app"
      ? `<p>装好并重新检测后，在模型菜单的 WorkBuddy 一栏点「连接并选择模型」。桌面版登录过的会直接列出你能用的模型；没登录的会打开浏览器让你登录。用的是同一个账号的积分。</p>`
      : `<p>装好并重新检测后，点「登录」，在弹出的窗口里授权。用的是你自己的${esc(a.quota || "订阅额度")}，以前在这台电脑上登录过就不用再登。</p>`,
  });
  el.innerHTML = `
    <p>这台电脑还没有连上 ${esc(a.name)}。按下面几步做一次，之后不用再配：</p>
    <ol class="ag-setup">
      ${steps.map((s) => `<li class="${s.done ? "is-done" : ""}"><span class="ag-setup-t">${esc(s.title)}${s.done ? '<span class="ag-setup-ok">已完成</span>' : ""}</span>${s.body}</li>`).join("")}
    </ol>
    <div class="ag-setup-acts">
      <button type="button" class="btn small primary" data-setup-recheck>重新检测</button>
      <span class="muted small">没有订阅的 Agent 可以不装，不影响其他功能。</span>
    </div>`;
  el.onclick = async (e) => {
    const cp = e.target.closest("[data-setup-copy]");
    if (cp) return copyText(cp.dataset.setupCopy);
    const re = e.target.closest("[data-setup-recheck]");
    if (!re) return;
    re.disabled = true;
    re.textContent = "检测中…";
    try {
      const now = await api("agents/setup");
      if (now.agents.find((x) => x.id === agentId)?.installed) {
        toast(a.kind === "app" ? `已找到 ${a.name}，在模型菜单里登录并选一个模型` : `已找到 ${a.name}，发一条消息就会连接；提示未登录时点「登录」`, "ok");
        return onReady?.();
      }
      toast(a.kind === "app" ? `还没找到 ${a.name} 桌面版，确认已经装好` : now.npm || a.kind !== "npm" ? `还没找到 ${a.command}，确认上面的命令已经运行完` : "还没找到 Node.js", "error");
      mountSetupGuide(el, agentId, onReady);
    } catch (err) {
      toast(err.message, "error");
      re.disabled = false;
      re.textContent = "重新检测";
    }
  };
}

function rowHtml(a) {
  const ver = a.kind === "npm"
    ? (a.installed ? `已装 ${esc(a.version || "版本未知")}${a.latest ? ` · 最新 ${esc(a.latest)}` : ""}` : "未安装")
    : (a.installed ? "已安装 · 由它自己的安装程序升级" : "未安装");
  const label = !a.installed ? "" : a.has_update ? "更新" : "刷新模型";
  return `<div class="au-row" data-au-row="${esc(a.id)}">
    <div class="au-main">
      <div class="au-name">${esc(a.name)}<span class="muted small">${esc(a.vendor || "")}</span></div>
      <div class="au-ver${a.has_update ? " has-update" : ""}">${ver}${a.has_update ? " · 有新版本" : ""}${a.latest_error ? ` · <span class="au-err">${esc(a.latest_error)}</span>` : ""}</div>
    </div>
    ${label ? `<button type="button" class="btn small${a.has_update ? " primary" : ""}" data-au-update="${esc(a.id)}">${label}</button>` : '<span class="muted small">在对话面板选它，按引导安装</span>'}
    <div class="au-result" data-au-result hidden></div>
  </div>`;
}

function resultHtml(r) {
  const lines = [];
  if (r.updated) lines.push(`连接程序已从 ${esc(r.from_version || "旧版")} 更新到 ${esc(r.to_version)}。`);
  else if (r.to_version) lines.push(`连接程序已是最新（${esc(r.to_version)}）。`);
  if (r.note) lines.push(esc(r.note) + "。");
  if (r.probe_error) lines.push(`<span class="au-err">模型列表没读到：${esc(r.probe_error)}</span>`);
  r.changed.forEach((c) => lines.push(`模型换成新版：${esc(c.from)} → <strong>${esc(c.to)}</strong>`));
  if (!r.probe_error && !r.changed.length && !r.unlisted.length) lines.push("模型列表没有变化。");
  if (r.updated && r.open_chats) lines.push("已经开着的对话还在用旧版，新开一段对话才用上新版。");
  const extra = r.unlisted.length
    ? `<div class="au-new"><div class="muted small">它还提供这些模型，列表里还没有：</div>${r.unlisted.map((m) => `<div class="au-new-row"><span>${esc(m.name)}<code>${esc(m.value)}</code></span><button type="button" class="btn small" data-au-add="${esc(m.value)}" data-au-agent="${esc(r.agent)}">加入列表</button></div>`).join("")}</div>`
    : "";
  return lines.map((l) => `<p>${l}</p>`).join("") + extra;
}

// onChanged：模型白名单或代理状态变了之后调用（面板重新读 /api/agents）
export async function openAgentUpdate(onChanged) {
  const dlg = document.getElementById("dlg-panel");
  const body = document.getElementById("dlg-panel-body");
  if (!dlg || !body) return;
  document.getElementById("dlg-panel-title").textContent = "更新模型";
  body.dataset.view = "agent-update";
  body.innerHTML = '<p class="loading">正在查各家连接程序的版本…</p>';
  dlg.addEventListener("close", () => { delete body.dataset.view; body.onclick = null; }, { once: true });
  if (!dlg.open) dlg.showModal();
  let st;
  try {
    st = await api("agents/setup?versions=1");
  } catch (e) {
    body.innerHTML = `<p class="error">没查出来：${esc(e.message)}</p>`;
    return;
  }
  if (body.dataset.view !== "agent-update") return;
  body.innerHTML = `
    <p class="au-lead">厂商出了新模型时，在这里点一下对应的「更新」：会把本机的连接程序升到最新版，再重新读一次它提供的模型。同一系列的新版本会自动替换进模型列表。</p>
    <div class="au-list">${st.agents.map(rowHtml).join("")}</div>`;
  body.onclick = async (e) => {
    const add = e.target.closest("[data-au-add]");
    if (add) {
      add.disabled = true;
      try {
        const res = await send(`agents/${add.dataset.auAgent}/models`, { value: add.dataset.auAdd });
        add.replaceWith(Object.assign(document.createElement("span"), { className: "muted small", textContent: "已加入" }));
        toast(`${res.model.name} 已加入模型列表`, "ok");
        onChanged?.();
      } catch (err) {
        add.disabled = false;
        toast(err.message, "error");
      }
      return;
    }
    const btn = e.target.closest("[data-au-update]");
    if (!btn) return;
    const row = btn.closest("[data-au-row]");
    const out = row.querySelector("[data-au-result]");
    const old = btn.textContent;
    body.querySelectorAll("[data-au-update]").forEach((b) => { b.disabled = true; });
    btn.textContent = "更新中…";
    out.hidden = false;
    out.innerHTML = '<p class="muted">正在更新并读取模型列表，可能要一两分钟，请不要关闭网站。</p>';
    try {
      const r = await send(`agents/${btn.dataset.auUpdate}/update`);
      out.innerHTML = resultHtml(r);
      if (r.updated) {
        row.querySelector(".au-ver").textContent = `已装 ${r.to_version} · 最新 ${r.to_version}`;
        row.querySelector(".au-ver").classList.remove("has-update");
        btn.classList.remove("primary");
      }
      btn.textContent = "刷新模型";
      onChanged?.();
    } catch (err) {
      out.innerHTML = `<p class="au-err">${esc(err.message)}</p>`;
      btn.textContent = old;
    } finally {
      body.querySelectorAll("[data-au-update]").forEach((b) => { b.disabled = false; });
    }
  };
}

export function openAgentSetup(agent, onReady) {
  const dlg = document.getElementById("dlg-panel");
  const body = document.getElementById("dlg-panel-body");
  if (!dlg || !body) return;
  document.getElementById("dlg-panel-title").textContent = `安装 ${agent.name}`;
  body.dataset.view = "agent-setup";
  body.innerHTML = "<div></div>";
  dlg.addEventListener("close", () => { delete body.dataset.view; }, { once: true });
  if (!dlg.open) dlg.showModal();
  mountSetupGuide(body.firstElementChild, agent.id, () => { dlg.close(); onReady?.(); });
}

// agent：/api/agents 里的一项（browser_login 有值的才用这个）；onDone：登录成功后调用
export function openAgentLogin(agent, onDone) {
  const dlg = document.getElementById("dlg-panel");
  const body = document.getElementById("dlg-panel-body");
  if (!dlg || !body) return;
  document.getElementById("dlg-panel-title").textContent = `连接 ${agent.name}`;
  body.dataset.view = "agent-login";
  let open = true; // 关掉弹窗就不再等
  dlg.addEventListener("close", () => { open = false; delete body.dataset.view; body.onclick = null; }, { once: true });
  if (!dlg.open) dlg.showModal();
  const start = async () => {
    body.innerHTML = `<p class="muted" role="status">正在连接 ${esc(agent.name)}，没登录过的话会打开浏览器…</p>`;
    try {
      let st = await send(`agents/${agent.id}/login`);
      let shown = "";
      while (st.state === "waiting") {
        await new Promise((r) => setTimeout(r, 1500));
        if (!open) return;
        st = await api(`agents/${agent.id}/login`);
        if (!open) return;
        if (shown && !st.url && st.state === "waiting") {
          shown = "";
          body.innerHTML = '<p class="muted" role="status">登录好了，正在读取你能用的模型…</p>';
        }
        if (st.url && st.url !== shown) {
          shown = st.url;
          body.innerHTML = `<p class="au-lead" role="status">已在浏览器里打开 ${esc(agent.name)} 的登录页，用你平时的方式登录，完成后这里会自动继续。没有打开的话，<a href="${esc(st.url)}" target="_blank" rel="noopener">点这里打开</a>。</p>
            <p class="muted small">登录和 WorkBuddy 桌面版共用，用的是同一个账号的积分。</p>`;
        }
      }
      if (st.state !== "ok") throw new Error(st.error || "没有登录成功，请再试一次");
      dlg.close();
      toast(`${agent.name} 已连接`, "ok");
      onDone?.();
    } catch (err) {
      if (open) body.innerHTML = `<p class="au-err">${esc(err.message)}</p><div class="ag-setup-acts"><button type="button" class="btn" data-login-again>重新登录</button></div>`;
    }
  };
  body.onclick = (e) => { if (e.target.closest("[data-login-again]")) start(); };
  start();
}
