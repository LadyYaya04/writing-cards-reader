(() => {
  const LS = {
    cfg: "wc_cfg_v1",
    prefs: "wc_prefs_v1",
    tree: "wc_tree_v1",
    head: "wc_head_v1",
    favs: "wc_favs_v1",
    last: "wc_last_v1",
    docPrefix: "wc_doc_v1:"
  };

  const DEFAULT_CFG = { repo: "LadyYaya04/writing-cards", branch: "main", token: "" };
  const DEFAULT_PREFS = { theme: "sepia", fontSize: 16, font: "sans" };

  let cfg = loadJSON(LS.cfg, DEFAULT_CFG);
  let prefs = loadJSON(LS.prefs, DEFAULT_PREFS);
  let favs = new Set(loadJSON(LS.favs, []));
  let files = loadJSON(LS.tree, []); // [{path, sha, ext, dir, name, title}]
  let docxMap = loadJSON("wc_docxmap_v1", {}); // { "dir/title": fileObj }
  let currentPath = null;
  let currentFolderId = null;
  let currentTab = "all";

  const TOP_GROUPS = [
    { id: "gemini-a", label: "Gemini A", desc: "原 Gemini 研读 · 救猫咪 / 故事 / 菲尔德 / 麦基", prefixes: ["GeminiA", "Gemini研读"] },
    { id: "gemini-b", label: "Gemini B", desc: "Task 输出 · 独立卡司池", prefixes: ["gemini B"] },
    { id: "gpt", label: "GPT", desc: "ChatGPT 独立研读与卡司训练", prefixes: ["chatgpt独立研读与卡司训练"] },
    { id: "antigravity", label: "Antigravity", desc: "研读总控、书目卡片与席位演化", prefixes: ["Antigravity研读与卡司训练"] },
    { id: "mckee", label: "麦基工程指导", desc: "小说工程指导与深度精读底稿", prefixes: ["麦基小说工程指导"] }
  ];

  function getTopGroup(file) {
    const topDir = (file.dir || "").split("/")[0];
    return TOP_GROUPS.find((g) => g.prefixes.includes(topDir)) || null;
  }

  function getSubLabel(file, group) {
    const dir = file.dir || "";
    if (!group) return "其他";
    const matched = group.prefixes.find((p) => dir === p || dir.startsWith(p + "/"));
    if (!matched || dir === matched) return matched === "GeminiA" ? "总览 / 救猫咪" : "全部文档";
    const rel = dir.slice(matched.length + 1);
    return rel
      .replace(/^Gemini独立卡司池\/麦基\//, "")
      .replace(/^麦基\//, "麦基 · ")
      .replace(/\//g, " · ");
  }

  const $ = (id) => document.getElementById(id);

  function loadJSON(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch { return fallback; }
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
  }

  function applyPrefs() {
    document.documentElement.setAttribute("data-theme", prefs.theme);
    document.documentElement.setAttribute("data-font", prefs.font);
    document.documentElement.style.setProperty("--font-size", prefs.fontSize + "px");
    const meta = $("meta-theme");
    meta.setAttribute("content", prefs.theme === "dark" ? "#14161a" : prefs.theme === "light" ? "#f8f9fa" : "#f4efe6");
    $("font-val").textContent = prefs.fontSize;
    document.querySelectorAll("[data-set-theme]").forEach((b) => {
      b.classList.toggle("active", b.dataset.setTheme === prefs.theme);
    });
    document.querySelectorAll("[data-set-font]").forEach((b) => {
      b.classList.toggle("active", b.dataset.setFont === prefs.font);
    });
    saveJSON(LS.prefs, prefs);
  }

  function splitPath(p) {
    const parts = p.split("/");
    const name = parts.pop();
    const dir = parts.join("/") || "首页";
    const ext = (name.includes(".") ? name.split(".").pop() : "").toLowerCase();
    const title = name.replace(/\.(md|docx)$/i, "");
    return { path: p, dir, name, ext, title };
  }

  function prettyDir(dir) {
    if (dir === "首页") return "首页索引";
    if (dir === "Antigravity研读与卡司训练") return "Antigravity 研读与卡司";
    if (dir === "chatgpt独立研读与卡司训练") return "ChatGPT 独立研读与卡司";
    if (dir === "GeminiA") return "Gemini A · 原研读与救猫咪";
    if (dir.startsWith("GeminiA/")) return "Gemini A · " + dir.split("/").slice(1).join(" / ");
    if (dir === "gemini B") return "Gemini B · Task 输出";
    if (dir.startsWith("gemini B/")) return "Gemini B · " + dir.split("/").slice(1).join(" / ");
    if (dir === "Gemini研读") return "Gemini 研读";
    if (dir.startsWith("Gemini研读/")) return "Gemini 研读 · " + dir.split("/").slice(1).join(" / ");
    if (dir === "麦基小说工程指导") return "麦基小说工程指导";
    if (dir.startsWith("麦基小说工程指导/")) return "麦基 · " + dir.split("/").slice(1).join(" / ");
    return dir;
  }

  async function ghFetch(endpoint) {
    const url = `https://api.github.com${endpoint}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json"
      }
    });
    if (!res.ok) {
      if (res.status === 401) throw new Error("Token 无效或已过期，请在设置中重新填写。");
      if (res.status === 403) throw new Error("权限不足或请求受限，请确认 Token 勾选了 writing-cards 的 Contents Read-only。");
      if (res.status === 404) throw new Error("找不到仓库或分支，请检查仓库名、分支及 Token 权限范围。");
      throw new Error(`GitHub API 错误 (${res.status})`);
    }
    return res;
  }

  async function syncTree(showMsg = true) {
    if (!cfg.token) { showSetup(); return; }
    if (showMsg) toast("正在同步目录…");
    try {
      const res = await ghFetch(`/repos/${cfg.repo}/git/trees/${encodeURIComponent(cfg.branch)}?recursive=1`);
      const data = await res.json();
      const rawFiles = (data.tree || [])
        .filter((it) => it.type === "blob" && /\.(md|docx)$/i.test(it.path))
        .map((it) => ({ ...splitPath(it.path), sha: it.sha }));
      docxMap = {};
      rawFiles.filter((f) => f.ext === "docx").forEach((f) => { docxMap[f.dir + "/" + f.title] = f; });
      saveJSON("wc_docxmap_v1", docxMap);
      const mdKeys = new Set(rawFiles.filter((f) => f.ext === "md").map((f) => f.dir + "/" + f.title));
      files = rawFiles
        .filter((f) => f.ext === "md" || !mdKeys.has(f.dir + "/" + f.title))
        .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
      saveJSON(LS.tree, files);
      // 记录最新 commit SHA 用于下次打开时自动检测更新
      try {
        const cRes = await ghFetch(`/repos/${cfg.repo}/commits/${encodeURIComponent(cfg.branch)}`);
        const cData = await cRes.json();
        if (cData && cData.sha) localStorage.setItem(LS.head, cData.sha);
      } catch {}
      $("repo-badge").textContent = `${files.length} 篇`;
      renderTree();
      renderHome();
      if (showMsg) toast(`同步完成：共 ${files.length} 篇`);
    } catch (e) {
      if (showMsg) toast(e.message);
      throw e;
    }
  }

  let checkingUpdate = false;
  async function checkForUpdates(silentIfSame = true) {
    if (!cfg.token || checkingUpdate) return;
    checkingUpdate = true;
    try {
      const prevHead = localStorage.getItem(LS.head) || "";
      const cRes = await ghFetch(`/repos/${cfg.repo}/commits/${encodeURIComponent(cfg.branch)}`);
      const cData = await cRes.json();
      const latestHead = cData && cData.sha ? cData.sha : "";
      if (latestHead && latestHead !== prevHead) {
        const prevCount = files.length;
        await syncTree(false);
        const diff = files.length - prevCount;
        const diffText = diff > 0 ? `，新增 ${diff} 篇` : diff < 0 ? `，移除 ${-diff} 篇` : "，内容已刷新";
        toast(`检测到新更新${diffText}（共 ${files.length} 篇）`);
      } else if (!silentIfSame) {
        toast(`已是最新（共 ${files.length} 篇）`);
      }
    } catch {} finally {
      checkingUpdate = false;
    }
  }

  function decodeBase64UTF8(b64) {
    const bin = atob(b64.replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8").decode(bytes);
  }

  async function fetchFileContent(file) {
    const cacheKey = LS.docPrefix + file.path;
    const cached = loadJSON(cacheKey, null);
    if (cached && cached.sha === file.sha) return cached.text;

    const encodedPath = file.path.split("/").map(encodeURIComponent).join("/");
    const res = await ghFetch(`/repos/${cfg.repo}/contents/${encodedPath}?ref=${encodeURIComponent(cfg.branch)}`);
    const data = await res.json();
    if (!data.content) {
      const rawRes = await fetch(`https://api.github.com/repos/${cfg.repo}/git/blobs/${file.sha}`, {
        headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github.raw" }
      });
      if (!rawRes.ok) throw new Error("读取文件失败");
      const text = await rawRes.text();
      saveJSON(cacheKey, { sha: file.sha, text });
      return text;
    }
    const text = decodeBase64UTF8(data.content);
    saveJSON(cacheKey, { sha: file.sha, text });
    return text;
  }

  function convertCallouts(md) {
    // 将 Obsidian 折叠 callout (> [!type]- 标题) 转为友好 <details>
    const lines = md.split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const m = lines[i].match(/^>\s*\[!([a-zA-Z0-9_-]+)\]([+-]?)\s*(.*)$/);
      if (m) {
        const open = m[2] === "+" || m[2] === "";
        const title = m[3].trim() || m[1];
        const body = [];
        i++;
        while (i < lines.length && lines[i].startsWith(">")) {
          body.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        const innerHtml = renderMdRaw(body.join("\n"));
        out.push(`<details class="callout"${open ? " open" : ""}><summary>${escapeHtml(title)}</summary><div class="callout-body">${innerHtml}</div></details>`);
        continue;
      }
      out.push(lines[i]);
      i++;
    }
    return out.join("\n");
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function renderMdRaw(md) {
    if (window.marked) {
      window.marked.setOptions({ gfm: true, breaks: true });
      return window.marked.parse(md);
    }
    // 离线/CDN 不可用时的轻量 Markdown 兜底渲染
    const inline = (s) => escapeHtml(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let inCode = false, inUl = false;
    const closeUl = () => { if (inUl) { out.push("</ul>"); inUl = false; } };
    for (const line of lines) {
      if (line.startsWith("```")) {
        closeUl();
        out.push(inCode ? "</code></pre>" : "<pre><code>");
        inCode = !inCode;
        continue;
      }
      if (inCode) { out.push(escapeHtml(line) + "\n"); continue; }
      const h = line.match(/^(#{1,4})\s+(.*)$/);
      if (h) { closeUl(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
      if (/^---+$/.test(line.trim())) { closeUl(); out.push("<hr>"); continue; }
      const li = line.match(/^\s*[-*+]\s+(.*)$/);
      if (li) { if (!inUl) { out.push("<ul>"); inUl = true; } out.push(`<li>${inline(li[1])}</li>`); continue; }
      if (line.startsWith(">")) { closeUl(); out.push(`<blockquote><p>${inline(line.replace(/^>\s?/, ""))}</p></blockquote>`); continue; }
      if (!line.trim()) { closeUl(); continue; }
      closeUl();
      out.push(`<p>${inline(line)}</p>`);
    }
    closeUl();
    if (inCode) out.push("</code></pre>");
    return out.join("\n");
  }

  function resolveRelativePath(basePath, href) {
    if (/^(https?:|mailto:|#)/i.test(href)) return null;
    const clean = decodeURIComponent(href.split("#")[0]);
    const baseParts = basePath.split("/");
    baseParts.pop();
    const parts = baseParts.concat(clean.split("/"));
    const stack = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") stack.pop();
      else stack.push(part);
    }
    return stack.join("/");
  }

  function showSetup(errMsg = "") {
    $("setup-view").hidden = false;
    $("home-view").hidden = true;
    $("folder-view").hidden = true;
    $("reader-view").hidden = true;
    $("btn-fav").hidden = true;
    $("btn-toc").hidden = true;
    $("topbar-title").textContent = "训练卡司阅读器";
    $("setup-repo").value = cfg.repo;
    $("setup-branch").value = cfg.branch;
    $("setup-token").value = cfg.token || "";
    const err = $("setup-error");
    err.textContent = errMsg;
    err.hidden = !errMsg;
  }

  function showHome() {
    currentPath = null;
    currentFolderId = null;
    $("setup-view").hidden = true;
    $("home-view").hidden = false;
    $("folder-view").hidden = true;
    $("reader-view").hidden = true;
    $("btn-fav").hidden = true;
    $("btn-toc").hidden = true;
    $("topbar-title").textContent = "训练卡司书架";
    $("progress-bar").style.width = "0%";
    renderHome();
    renderTree();
    window.scrollTo({ top: 0 });
  }

  function showFolder(groupId) {
    const group = TOP_GROUPS.find((g) => g.id === groupId);
    if (!group) { showHome(); return; }
    currentPath = null;
    currentFolderId = groupId;
    $("setup-view").hidden = true;
    $("home-view").hidden = true;
    $("folder-view").hidden = false;
    $("reader-view").hidden = true;
    $("btn-fav").hidden = true;
    $("btn-toc").hidden = true;
    $("topbar-title").textContent = group.label;
    $("progress-bar").style.width = "0%";

    const items = files.filter((f) => {
      const g = getTopGroup(f);
      return g && g.id === groupId;
    });
    $("folder-title").textContent = group.label;

    const subMap = new Map();
    for (const f of items) {
      const sub = getSubLabel(f, group);
      if (!subMap.has(sub)) subMap.set(sub, []);
      subMap.get(sub).push(f);
    }
    const subEntries = Array.from(subMap.entries()).sort((a, b) => a[0].localeCompare(b[0], "zh-CN"));
    $("folder-count").textContent = subEntries.length > 1 ? `${subEntries.length} 个子类 · ${items.length} 篇` : `${items.length} 篇`;

    const wrap = $("folder-subs");
    wrap.innerHTML = "";
    if (subEntries.length === 1) {
      const card = document.createElement("div");
      card.className = "sub-card";
      const list = document.createElement("div");
      list.className = "sub-card-list";
      for (const f of subEntries[0][1]) {
        const btn = document.createElement("button");
        btn.className = "group-link";
        btn.innerHTML = `<span>${escapeHtml(f.title)}</span>${f.ext === "docx" ? '<span class="ext-tag">DOCX</span>' : favs.has(f.path) ? '<span style="color:var(--accent)">★</span>' : ""}`;
        btn.onclick = () => openFile(f.path);
        list.appendChild(btn);
      }
      card.appendChild(list);
      wrap.appendChild(card);
    } else {
      for (const [subName, subItems] of subEntries) {
        const det = document.createElement("details");
        det.className = "sub-card";
        det.open = subEntries.length <= 4;
        const sum = document.createElement("summary");
        sum.innerHTML = `<span>${escapeHtml(subName)}</span><span class="count">${subItems.length} 篇</span>`;
        det.appendChild(sum);
        const list = document.createElement("div");
        list.className = "sub-card-list";
        for (const f of subItems) {
          const btn = document.createElement("button");
          btn.className = "group-link";
          btn.innerHTML = `<span>${escapeHtml(f.title)}</span>${f.ext === "docx" ? '<span class="ext-tag">DOCX</span>' : favs.has(f.path) ? '<span style="color:var(--accent)">★</span>' : ""}`;
          btn.onclick = () => openFile(f.path);
          list.appendChild(btn);
        }
        det.appendChild(list);
        wrap.appendChild(det);
      }
    }
    window.scrollTo({ top: 0 });
  }

  function renderHome() {
    const mdCount = files.filter((f) => f.ext === "md").length;
    const docxCount = files.filter((f) => f.ext === "docx").length;
    $("home-stats").textContent = `已连接私有库 · 共 ${mdCount} 篇卡片${docxCount ? ` · ${docxCount} 个 Word 文档` : ""}`;

    const last = loadJSON(LS.last, null);
    const cbox = $("continue-box");
    const lastFile = last && files.find((f) => f.path === last.path);
    if (lastFile) {
      cbox.hidden = false;
      cbox.innerHTML = `<div><small>继续阅读</small><strong>${escapeHtml(lastFile.title)}</strong></div><span style="color:var(--muted)">›</span>`;
      cbox.onclick = () => openFile(lastFile.path);
    } else {
      cbox.hidden = true;
    }

    const wrap = $("home-groups");
    wrap.innerHTML = "";
    for (const group of TOP_GROUPS) {
      const items = files.filter((f) => {
        const g = getTopGroup(f);
        return g && g.id === group.id;
      });
      if (!items.length) continue;

      const subCount = new Set(items.map((f) => getSubLabel(f, group))).size;
      const card = document.createElement("button");
      card.type = "button";
      card.className = "big-card";
      card.innerHTML = `
        <div>
          <div class="big-card-title">${escapeHtml(group.label)}</div>
          <div class="big-card-desc">${escapeHtml(group.desc)}</div>
        </div>
        <div class="big-card-meta">
          <span class="big-card-count">${items.length} 篇</span>
          <span class="big-card-desc">${subCount > 1 ? subCount + " 个子类" : "点击展开"}</span>
        </div>
      `;
      card.onclick = () => showFolder(group.id);
      wrap.appendChild(card);
    }
  }

  function renderTree() {
    const kw = ($("search-input").value || "").trim().toLowerCase();
    const wrap = $("file-tree");
    wrap.innerHTML = "";
    let list = currentTab === "fav" ? files.filter((f) => favs.has(f.path)) : files;
    if (kw) {
      list = list.filter((f) => f.title.toLowerCase().includes(kw) || f.path.toLowerCase().includes(kw));
    }
    if (!list.length) {
      wrap.innerHTML = `<div class="empty-hint">${currentTab === "fav" ? "还没有收藏的卡司" : "没有找到匹配的文档"}</div>`;
      return;
    }

    for (const group of TOP_GROUPS) {
      const gItems = list.filter((f) => {
        const g = getTopGroup(f);
        return g && g.id === group.id;
      });
      if (!gItems.length) continue;

      const details = document.createElement("details");
      details.className = "tree-group";
      details.open = !!kw || gItems.some((f) => f.path === currentPath) || currentFolderId === group.id;
      const summary = document.createElement("summary");
      summary.innerHTML = `<span>${escapeHtml(group.label)}</span><span class="count">${gItems.length}</span>`;
      details.appendChild(summary);

      const subMap = new Map();
      for (const f of gItems) {
        const sub = getSubLabel(f, group);
        if (!subMap.has(sub)) subMap.set(sub, []);
        subMap.get(sub).push(f);
      }
      const subEntries = Array.from(subMap.entries()).sort((a, b) => a[0].localeCompare(b[0], "zh-CN"));

      if (subEntries.length === 1) {
        for (const f of subEntries[0][1]) {
          const btn = document.createElement("button");
          btn.className = "tree-item" + (f.path === currentPath ? " active" : "");
          btn.innerHTML = `<span>${escapeHtml(f.title)}</span>${f.ext === "docx" ? '<span class="ext-tag">DOCX</span>' : favs.has(f.path) ? '<span style="color:var(--accent)">★</span>' : ""}`;
          btn.onclick = () => { closeDrawers(); openFile(f.path); };
          details.appendChild(btn);
        }
      } else {
        for (const [subName, subItems] of subEntries) {
          const sdet = document.createElement("details");
          sdet.className = "sub-tree-group";
          sdet.open = !!kw || subItems.some((f) => f.path === currentPath);
          const ssum = document.createElement("summary");
          ssum.innerHTML = `<span>${escapeHtml(subName)}</span><span class="count">${subItems.length}</span>`;
          sdet.appendChild(ssum);
          for (const f of subItems) {
            const btn = document.createElement("button");
            btn.className = "tree-item" + (f.path === currentPath ? " active" : "");
            btn.innerHTML = `<span>${escapeHtml(f.title)}</span>${f.ext === "docx" ? '<span class="ext-tag">DOCX</span>' : favs.has(f.path) ? '<span style="color:var(--accent)">★</span>' : ""}`;
            btn.onclick = () => { closeDrawers(); openFile(f.path); };
            sdet.appendChild(btn);
          }
          details.appendChild(sdet);
        }
      }
      wrap.appendChild(details);
    }
  }

  let mammothPromise = null;
  function loadMammoth() {
    if (window.mammoth) return Promise.resolve(window.mammoth);
    if (!mammothPromise) {
      mammothPromise = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "vendor/mammoth.browser.min.js?v=4";
        s.onload = () => window.mammoth ? resolve(window.mammoth) : reject(new Error("mammoth 加载失败"));
        s.onerror = () => { mammothPromise = null; reject(new Error("无法加载 .docx 解析器")); };
        document.head.appendChild(s);
      });
    }
    return mammothPromise;
  }

  async function renderDocxInline(file, body) {
    $("btn-toc").hidden = true;
    body.innerHTML = `<div class="empty-hint">正在下载并本地解析 Word 文档（仅在你手机内处理，不会上传第三方）…</div>`;
    try {
      const [mammothLib, res] = await Promise.all([
        loadMammoth(),
        fetch(`https://api.github.com/repos/${cfg.repo}/git/blobs/${file.sha}`, {
          headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github.raw" }
        })
      ]);
      if (!res.ok) throw new Error(`下载 .docx 失败 (${res.status})`);
      const arrayBuffer = await res.arrayBuffer();
      const result = await mammothLib.convertToHtml({ arrayBuffer });

      const bar = document.createElement("div");
      bar.className = "docx-banner";
      bar.innerHTML = `<span>已本地直读原版 .docx（含图片/表格）</span><button type="button" class="text-btn" id="btn-dl-docx-top">下载原文件</button>`;

      const content = document.createElement("div");
      content.innerHTML = result.value || `<div class="empty-hint">文档内容为空</div>`;
      content.querySelectorAll("table").forEach((tbl) => {
        const w = document.createElement("div");
        w.className = "table-wrap";
        tbl.parentNode.insertBefore(w, tbl);
        w.appendChild(tbl);
      });

      body.innerHTML = "";
      body.appendChild(bar);
      body.appendChild(content);
      $("btn-dl-docx-top").onclick = () => downloadDocx(file);
      const mins = Math.max(1, Math.round((content.textContent || "").replace(/\s+/g, "").length / 450));
      $("doc-reading-time").textContent = `原版 DOCX · 约 ${mins} 分钟`;
      buildToc();
      window.scrollTo({ top: 0 });
      $("progress-bar").style.width = "0%";
    } catch (e) {
      body.innerHTML = `<div class="docx-card"><h2>${escapeHtml(file.title)}</h2><p>${escapeHtml(e.message)}</p><button type="button" id="btn-dl-docx" class="primary-btn">改为下载 .docx 文件</button></div>`;
      $("btn-dl-docx").onclick = () => downloadDocx(file);
    }
  }

  async function downloadDocx(file) {
    toast("正在下载文档…");
    try {
      const res = await fetch(`https://api.github.com/repos/${cfg.repo}/git/blobs/${file.sha}`, {
        headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github.raw" }
      });
      if (!res.ok) throw new Error("下载失败");
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      toast(e.message);
    }
  }

  async function openFile(path) {
    const file = files.find((f) => f.path === path);
    if (!file) { toast("找不到该文件"); return; }

    currentPath = file.path;
    saveJSON(LS.last, { path: file.path, at: Date.now() });

    $("setup-view").hidden = true;
    $("home-view").hidden = true;
    $("folder-view").hidden = true;
    $("reader-view").hidden = false;
    $("btn-fav").hidden = false;
    $("btn-fav").classList.toggle("active", favs.has(file.path));
    $("topbar-title").textContent = file.title;
    $("doc-folder").textContent = prettyDir(file.dir);
    $("doc-reading-time").textContent = "";
    renderTree();

    const body = $("doc-body");
    if (file.ext === "docx") {
      await renderDocxInline(file, body);
      renderPrevNext(file);
      return;
    }

    body.innerHTML = `<div class="empty-hint">正在加载内容…</div>`;
    try {
      const md = await fetchFileContent(file);
      const mins = Math.max(1, Math.round(md.replace(/\s+/g, "").length / 450));
      const matchedDocx = docxMap[file.dir + "/" + file.title];
      $("doc-reading-time").textContent = `约 ${mins} 分钟`;

      const html = renderMdRaw(convertCallouts(md));
      body.innerHTML = html;

      if (matchedDocx) {
        const sw = document.createElement("div");
        sw.className = "docx-banner";
        sw.innerHTML = `<span>当前为轻量排版版</span><button type="button" class="text-btn" id="btn-view-orig-docx">直读原版 .docx（含原图）</button>`;
        body.prepend(sw);
        $("btn-view-orig-docx").onclick = () => renderDocxInline(matchedDocx, body);
      }

      // 表格横向滚动包裹
      body.querySelectorAll("table").forEach((tbl) => {
        const w = document.createElement("div");
        w.className = "table-wrap";
        tbl.parentNode.insertBefore(w, tbl);
        w.appendChild(tbl);
      });

      // 站内相对链接拦截
      body.querySelectorAll("a").forEach((a) => {
        const href = a.getAttribute("href") || "";
        const target = resolveRelativePath(file.path, href);
        if (target) {
          const hit = files.find((f) => f.path === target || f.path === target.replace(/\/$/, "") + "/README.md");
          if (hit) {
            a.onclick = (ev) => { ev.preventDefault(); openFile(hit.path); };
          } else {
            a.onclick = (ev) => { ev.preventDefault(); openDrawer(); };
          }
        } else {
          a.target = "_blank";
          a.rel = "noopener";
        }
      });

      // 构建大纲
      buildToc();
      renderPrevNext(file);
      window.scrollTo({ top: 0 });
      $("progress-bar").style.width = "0%";
    } catch (e) {
      body.innerHTML = `<div class="error-msg">${escapeHtml(e.message)}</div>`;
    }
  }

  function buildToc() {
    const headings = Array.from($("doc-body").querySelectorAll("h1, h2, h3"));
    const toc = $("toc-list");
    toc.innerHTML = "";
    $("btn-toc").hidden = headings.length < 2;
    headings.forEach((h, idx) => {
      h.id = h.id || `sec-${idx}`;
      const btn = document.createElement("button");
      btn.className = `toc-item lvl-${h.tagName[1]}`;
      btn.textContent = h.textContent;
      btn.onclick = () => {
        closeDrawers();
        h.scrollIntoView({ behavior: "smooth", block: "start" });
      };
      toc.appendChild(btn);
    });
  }

  function renderPrevNext(file) {
    const idx = files.findIndex((f) => f.path === file.path);
    const prev = idx > 0 ? files[idx - 1] : null;
    const next = idx >= 0 && idx < files.length - 1 ? files[idx + 1] : null;
    const bp = $("btn-prev");
    const bn = $("btn-next");
    if (prev) {
      bp.hidden = false;
      bp.innerHTML = `<small>← 上一篇</small>${escapeHtml(prev.title)}`;
      bp.onclick = () => openFile(prev.path);
    } else bp.hidden = true;
    if (next) {
      bn.hidden = false;
      bn.className = "nav-btn next";
      bn.innerHTML = `<small>下一篇 →</small>${escapeHtml(next.title)}`;
      bn.onclick = () => openFile(next.path);
    } else bn.hidden = true;
  }

  function openDrawer() {
    $("drawer").classList.add("open");
    $("toc-drawer").classList.remove("open");
    $("drawer-backdrop").hidden = false;
  }
  function openToc() {
    $("toc-drawer").classList.add("open");
    $("drawer").classList.remove("open");
    $("drawer-backdrop").hidden = false;
  }
  function closeDrawers() {
    $("drawer").classList.remove("open");
    $("toc-drawer").classList.remove("open");
    $("drawer-backdrop").hidden = true;
  }

  // 事件绑定
  $("btn-menu").onclick = openDrawer;
  $("btn-folder-back").onclick = showHome;
  $("btn-toc").onclick = openToc;
  $("btn-toc-close").onclick = closeDrawers;
  $("drawer-backdrop").onclick = closeDrawers;
  $("topbar-title").onclick = () => { if (cfg.token) showHome(); };

  $("btn-fav").onclick = () => {
    if (!currentPath) return;
    if (favs.has(currentPath)) { favs.delete(currentPath); toast("已取消收藏"); }
    else { favs.add(currentPath); toast("已收藏"); }
    saveJSON(LS.favs, Array.from(favs));
    $("btn-fav").classList.toggle("active", favs.has(currentPath));
    renderTree();
  };

  $("search-input").oninput = renderTree;
  document.querySelectorAll(".dtab").forEach((b) => {
    b.onclick = () => {
      currentTab = b.dataset.dtab;
      document.querySelectorAll(".dtab").forEach((x) => x.classList.toggle("active", x === b));
      renderTree();
    };
  });

  $("btn-sync").onclick = () => syncTree(true);

  $("btn-settings").onclick = () => {
    $("cfg-repo").value = cfg.repo;
    $("cfg-branch").value = cfg.branch;
    $("cfg-token").value = cfg.token;
    $("settings-modal").hidden = false;
  };
  $("btn-settings-close").onclick = () => { $("settings-modal").hidden = true; };
  $("settings-modal").onclick = (e) => { if (e.target === $("settings-modal")) $("settings-modal").hidden = true; };

  document.querySelectorAll("[data-set-theme]").forEach((b) => {
    b.onclick = () => { prefs.theme = b.dataset.setTheme; applyPrefs(); };
  });
  document.querySelectorAll("[data-set-font]").forEach((b) => {
    b.onclick = () => { prefs.font = b.dataset.setFont; applyPrefs(); };
  });
  $("font-dec").onclick = () => { prefs.fontSize = Math.max(13, prefs.fontSize - 1); applyPrefs(); };
  $("font-inc").onclick = () => { prefs.fontSize = Math.min(22, prefs.fontSize + 1); applyPrefs(); };

  $("btn-save-cfg").onclick = async () => {
    cfg = {
      repo: $("cfg-repo").value.trim() || DEFAULT_CFG.repo,
      branch: $("cfg-branch").value.trim() || "main",
      token: $("cfg-token").value.trim()
    };
    saveJSON(LS.cfg, cfg);
    $("settings-modal").hidden = true;
    if (!cfg.token) { showSetup(); return; }
    try { await syncTree(true); showHome(); } catch {}
  };

  $("btn-clear-cfg").onclick = () => {
    cfg.token = "";
    saveJSON(LS.cfg, cfg);
    Object.keys(localStorage).forEach((k) => { if (k.startsWith(LS.docPrefix)) localStorage.removeItem(k); });
    localStorage.removeItem(LS.tree);
    files = [];
    $("settings-modal").hidden = true;
    showSetup();
    toast("已清除本机 Token 与缓存");
  };

  $("btn-connect").onclick = async () => {
    cfg = {
      repo: $("setup-repo").value.trim() || DEFAULT_CFG.repo,
      branch: $("setup-branch").value.trim() || "main",
      token: $("setup-token").value.trim()
    };
    if (!cfg.token) { showSetup("请先粘贴 GitHub 只读 Token。"); return; }
    saveJSON(LS.cfg, cfg);
    $("btn-connect").textContent = "连接中…";
    try {
      await syncTree(false);
      showHome();
      toast("连接成功，开始阅读吧");
    } catch (e) {
      showSetup(e.message);
    } finally {
      $("btn-connect").textContent = "连接并开始阅读";
    }
  };

  window.addEventListener("scroll", () => {
    if ($("reader-view").hidden) return;
    const h = document.documentElement;
    const max = h.scrollHeight - h.clientHeight;
    const pct = max > 0 ? Math.min(100, Math.max(0, (h.scrollTop / max) * 100)) : 0;
    $("progress-bar").style.width = pct.toFixed(1) + "%";
  }, { passive: true });

  // 切回页面时自动检测远端是否有新提交
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && cfg.token) {
      checkForUpdates(true);
    }
  });

  // 初始化
  applyPrefs();
  if (!cfg.token) {
    showSetup();
  } else if (files.length) {
    $("repo-badge").textContent = `${files.length} 篇`;
    showHome();
    checkForUpdates(true);
  } else {
    syncTree(false).then(() => showHome()).catch((e) => showSetup(e.message));
  }
})();
