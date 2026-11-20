/**
 * dsh-maoying — 毛颖创作台 DSH Web client bundle（手写，零构建）
 *
 * 加载机制：
 *  - 宿主把声明了 dsh.client + exports["./client"] 的插件编进
 *    window.__DSH_BOOT__，并服务本文件；__ModuleLoader__.load 的 id 必须等于
 *    图行 id，否则首次加载的后置校验（factories.has(图行 id)）失败 → import
 *    报错 → 二次执行撞 duplicate factory 守卫。合并 bundle 下
 *    currentScript.src 是唯一可靠线索：宿主保证本行 URL「<挂载名>/client.js」
 *    必在 script src 里，故用正则解析，未命中回退主包名 dsh-maoying。
 *    URL 形状两代（issue #5）：0.2.1-rc.5 及之前 /plugins/<名>/client.js?rev=…
 *    单资源路径式；0.2.2-rc.1 起 /plugins/??<名>/client.js&rev=… 集合式（一个
 *    URL 服务同包多资源，「??」是宿主 ClientModuleSystem 的集合分隔约定，
 *    chunkUrl() 以 '/??' 定位 resource 段）。正则对「??」可选捕获、包名段
 *    禁 ?&#，两代同一条正则通吃。
 *  - factory 内 require() 只解析平台 seed 模块；本 bundle 依赖 react 与
 *    @deepseek-ai/dsh-client-ui-primitives（图标只用 …OutlineRegular 系 +
 *    size prop，缺名不渲染不抛），react-dom/client 取不到时仅失去 overlay。
 *  - 挂载点：左侧栏底部动作位入口（sidebar.footer.action 键控槽）+ 会话
 *    中栏全页 overlay（data-dsh-maoying-view / html[data-dsh-maoying-active]）；
 *    与 mnemon / taskboard / ssh 等全页面板互斥（dsh-panel-activate
 *    事件 + active 属性双通道），点侧栏会话行等上下文自动关闭。
 *  - CSS 正文在 lib/base.css，由 Node 侧 GET /api/maoying/client.css 现读
 *    下发；此处只在首次物化幂等注入 <link data-plugin-css="maoying-creator/base">
 *    （bundle 不含 CSS 正文，改样式无需重编）。数据走同源 /api/maoying/*。
 *  - 写操作（状态流转 / 阶段推进 / 索引重建）POST 成功后重拉 state 刷新，
 *    不做乐观更新；错误统一 toast，读取失败另在卡内留错误态。
 */
var __dshSrc = (document.currentScript && document.currentScript.src) || "";
window.__ModuleLoader__.load({
  id: (__dshSrc.match(/\/plugins\/(\?\?)?([^/?&#]+)\/client\.js/) || [])[2] || "dsh-maoying",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var React = require("react");
    var h = React.createElement;
    var useState = React.useState, useEffect = React.useEffect, useCallback = React.useCallback, useRef = React.useRef, useMemo = React.useMemo;
    var useLayoutEffect = React.useLayoutEffect || React.useEffect; // 绘制前测量（宿主无则退回 useEffect）
    var useContext = React.useContext || null; // 弹层门户目标读取（InstanceContext），缺失时 MaskPortal 退回原地渲染
    // 复制一份导出面再补属性：不往共享模块对象上写东西（避免污染宿主里
    // 其他 ui-primitives 消费者）；后续片段看到的就是这份副本。
    var P = Object.assign({}, require("@deepseek-ai/dsh-client-ui-primitives"));
    var ReactDOMClient = null;
    try { ReactDOMClient = require("react-dom/client"); } catch (err) { ReactDOMClient = null; }

    // 图标兜底：只用 …OutlineRegular 系（0.1.7+ 命名）+ size prop；导出名
    // 缺失（更老宿主）返回 null 不渲染，绝不因图标炸面板。
    function ic(name, size) {
      var C = P[name];
      if (typeof C !== "function") return null;
      return h(C, { size: size || 16, "aria-hidden": "true" });
    }

    // ── 常量与文案（全中文，禁 emoji 图标）────────────────────────────────
    var API_BASE = "/api/maoying/";
    var CSS_URL = "/api/maoying/client.css";
    var CSS_KEY = "maoying-creator/base";
    var WS_STORAGE_KEY = "maoying.workspace";
    // 打开形态三选一（系统设置里切换，localStorage 记忆）：split=创作台中栏
    // overlay + 文章页右侧栏 tab（默认）；middle=两者都在中栏（历史唯一形态）；
    // sidebar=两者都在右侧栏。宿主缺 sidebarRight 服务（0.1.x）时右栏两项在
    // 设置里置灰，实际塌缩 middle。
    var OPEN_MODE_KEY = "maoying.openMode";
    var OPEN_MODES = [["split", "settings.modeSplit"], ["middle", "settings.modeMiddle"], ["sidebar", "settings.modeSidebar"]];
    // 右侧栏 tab 类型（0.2.x 宿主 sidebarRight 服务在场才注册）：id 唯一标识
    // 实现（用包名），kind 是页型 tab 的打开键（入口/开始页卡片按 kind 开）。
    var SB_CREATOR_ID = "dsh-maoying";
    var SB_CREATOR_KIND = "maoying-creator";
    var SB_READER_ID = "dsh-maoying-reader";
    var SB_READER_KIND = "maoying-reader";
    function openModeIsValid(m) { return m === "split" || m === "middle" || m === "sidebar"; }
    function getOpenMode() {
      var m = lsGet(OPEN_MODE_KEY);
      return openModeIsValid(m) ? m : "split";
    }
    var API_TIMEOUT_MS = 60000;
    // 一键升级单独放宽：服务端 profile pnpm add 超时上限 180s + 全局 npm i -g
    // 独立 120s（顺带更新全局 maoying CLI），统一 60s 会先掐断，故 self-update
    // 请求走 340s（300s + 40s 余量），其余请求仍用 API_TIMEOUT_MS。
    var SELF_UPDATE_TIMEOUT_MS = 340000;

    var STATUS_FLOW = ["pending", "writing", "review", "accepted"];
    var FS_ORDER = ["planted", "progressing", "resolved", "abandoned"];
    var FS_FLOW = { planted: "progressing", progressing: "resolved" };
    var PHASES = ["idea", "setting", "outline", "writing", "review", "consistency", "export"];
    // 共创模式三态（key → mode.* / modeShort.* 词典后缀）：概览书稿卡展示用。
    var MODES = [["ai-draft", "aiDraft"], ["co-write", "coWrite"], ["author-draft", "authorDraft"]];
    // clue.* 词典键是小驼峰，数据里的 kind 按契约（templates/novel/README.md、
    // docs/spec.md）是 clue|red-herring|deduction|question——此前键表误按
    // snake_case + inference 写，红鲱鱼/推理两组永远查不中、只能裸显英文原值。
    // 尾两个旧键是历史手写数据的容错别名，契约值优先。
    var CLUE_KIND_KEYS = { clue: "clue", "red-herring": "redHerring", deduction: "inference", question: "question", red_herring: "redHerring", inference: "inference" };
    var TABS = [
      ["overview", "tabs.overview"], ["chapters", "tabs.chapters"], ["characters", "tabs.characters"],
      ["foreshadows", "tabs.foreshadows"], ["relations", "tabs.relations"], ["timeline", "tabs.timeline"],
      ["world", "tabs.world"], ["style", "tabs.style"], ["index", "tabs.index"],
    ];

    // 角色徽章四色（role 是自由文本）：按关键词归 tone，命中即返。
    function roleTone(role) {
      var r = String(role || "");
      if (/主角|protagonist|男主|女主/i.test(r)) return "a";
      if (/反派|对立|antagonist|敌/i.test(r)) return "b";
      if (/配角|支持|盟友|friend|ally/i.test(r)) return "c";
      return "d";
    }
    // 契约四态 role（protagonist|antagonist|supporting|minor）按界面语言出标签，
    // role 是自由文本，契约外取值原样展示不翻译。
    var ROLE_CONTRACT = { protagonist: 1, antagonist: 1, supporting: 1, minor: 1 };
    function roleBadge(role) {
      var text = String(role || "").trim();
      if (!text) return null;
      var key = text.toLowerCase();
      if (!ROLE_CONTRACT[key]) key = null;
      return h("span", { className: "myt-badge myt-roleBadge", "data-tone": roleTone(text) }, key ? tt("role." + key) : text);
    }
    // 状态徽章悬停提示（「在等谁」）：stage.* 词典按归一后的 status 出文案，
    // status 越枚举回落 pending；author-draft 模式下待写章在等作者交稿，单出
    // stage.awaitAuthor（mode 未传/越枚举走默认分支，行为同旧）。
    function stageTitle(status, mode) {
      var s = STATUS_FLOW.indexOf(status) !== -1 ? status : "pending";
      if (mode === "author-draft" && s === "pending") return tt("stage.awaitAuthor");
      return tt("stage." + s);
    }
    function statusBadge(status, mode) {
      var s = STATUS_FLOW.indexOf(status) !== -1 ? status : "pending";
      return h("span", { className: "myt-badge", "data-status": s, title: stageTitle(status, mode) }, tt("status." + s) + (status && s !== status ? tf("status.rawSuffix", { raw: status }) : ""));
    }
    function phasePill(phase) {
      var p = PHASES.indexOf(phase) !== -1 ? phase : null;
      if (!p) return h("span", { className: "myt-phase", "data-phase": "idea", title: phase || "" }, phase ? String(phase) : tt("phase.unset"));
      return h("span", { className: "myt-phase", "data-phase": p }, tt("phase." + p));
    }
    function priDot(pri) {
      var p = pri === "high" || pri === "low" ? pri : "normal";
      return h("span", { className: "myt-priDot", "data-pri": p, title: tf("common.priorityTitle", { pri: tt("pri." + p) }), "aria-label": tf("common.priorityAria", { pri: tt("pri." + p) }) });
    }

    // ── 格式化小工具 ─────────────────────────────────────────────────────
    function fmtNum(n) {
      var v = typeof n === "number" && isFinite(n) ? n : null;
      if (v === null) return "—";
      try { return v.toLocaleString("zh-CN"); } catch (err) { return String(v); }
    }
    function orDash(v) {
      var s = v === null || v === undefined ? "" : String(v);
      return s.trim() === "" ? "—" : s;
    }
    function truncate(s, n) {
      var t = String(s === null || s === undefined ? "" : s);
      return t.length > n ? t.slice(0, n - 1) + "…" : t;
    }
    // 章节「卷-章」定位：volume 缺省只显示第 N 章。
    function chWhere(ch) {
      if (!ch) return "";
      var num = typeof ch.num === "number" ? tf("common.chapterNum", { n: ch.num }) : "";
      return ch.volume ? String(ch.volume) + " · " + num : num;
    }
    // 孤儿章纲的「卷-章」定位（0.1.15）：从章纲文件名 stem（v01-c003.md）
    // 反推，显示格式与 chWhere 对齐；不合规范的文件名返回空串（调用方退回
    // 文件名兜底显示）。
    function olWhere(ol) {
      var stem = ol && ol.chapter ? String(ol.chapter).replace(/\.md$/i, "") : "";
      var m = /^v(\d+)-c(\d+)$/i.exec(stem);
      if (!m) return "";
      return "v" + m[1] + " · " + tf("common.chapterNum", { n: Number(m[2]) });
    }
    function chFullTitle(ch) {
      if (!ch) return "";
      var where = chWhere(ch);
      var title = ch.title ? String(ch.title) : (ch.file || "");
      return where ? where + " · " + title : title;
    }
    // 章节文件绝对路径（抽屉「复制路径」按钮用）：novelDir 由服务端 resolve 过，
    // 这里只补 chapters/ 段；novelDir 尾部分隔符兜掉，分隔符统一用 /（即 Windows
    // 下 novelDir 自带的 \ 不受影响，拼出的路径可直接贴进文件管理器）。
    function chapterAbsPath(novelDir, file) {
      return String(novelDir || "").replace(/[\\/]+$/, "") + "/chapters/" + file;
    }
    // localStorage 安全读写（隐私模式 / 禁存环境不炸）。
    function lsGet(key) {
      try { return window.localStorage.getItem(key); } catch (err) { return null; }
    }
    function lsSet(key, value) {
      try { window.localStorage.setItem(key, value); } catch (err) { /* 静默 */ }
    }
    // 复制：clipboard API 优先，老环境回落隐藏 textarea + execCommand。
    function copyText(text) {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
      }
      return Promise.resolve(legacyCopy(text));
    }
    function legacyCopy(text) {
      try {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "readonly");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch (err) { return false; }
    }

    // ── 服务端 API 助手（同源 /api/maoying/*，非 2xx 抛错）─────────────────
    // 错误统一 toast（读路由调用方另留卡内错误态）；总超时防按钮永久转圈。
    function maoyingApi(path, body, timeoutMs) {
      // timeoutMs 缺省用统一 60s；一键升级单独放宽到 200s（见常量处注释）。
      var limit = typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : API_TIMEOUT_MS;
      var opts = body === undefined ? {} : {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      };
      var ctrl = typeof AbortController === "function" ? new AbortController() : null;
      var timer = null;
      if (ctrl) {
        opts.signal = ctrl.signal;
        timer = setTimeout(function () { ctrl.abort(); }, limit);
      }
      var p = fetch(API_BASE + path, opts).then(function (r) {
        // 先取全文再 JSON.parse：代理错误页 / 空体不再抛 SyntaxError。
        return r.text().then(function (raw) {
          var d = null;
          try { d = raw ? JSON.parse(raw) : null; } catch (err) { d = null; }
          if (!r.ok) {
            // 错误对象带状态码：调用方按码分流（如设置保存只在 409 外部改动
            // 冲突时重置表单，其余失败保留用户正在编辑的内容）。
            var e = new Error((d && d.error) || ("HTTP " + r.status));
            e.status = r.status;
            throw e;
          }
          if (!d) throw new Error(tf("api.notJson", { code: r.status }));
          return d;
        });
      }).catch(function (err) {
        if (ctrl && err && err.name === "AbortError") throw new Error(tf("api.timeout", { s: Math.round(limit / 1000) }));
        throw err;
      });
      if (!ctrl) {
        // 老宿主无 AbortController：fetch 中断不了，race 一个超时 reject 兜底，
        // 照样防按钮永久转圈（真连接留在后台，本次调用不再等它）。
        p = Promise.race([p, new Promise(function (_resolve, reject) {
          timer = setTimeout(function () { reject(new Error(tf("api.timeout", { s: Math.round(limit / 1000) }))); }, limit);
        })]);
      }
      return p.finally(function () {
        if (timer !== null) clearTimeout(timer);
      });
    }
    function apiGet(path, params, opts) {
      var quiet = opts && opts.silent;
      var qs = "";
      if (params) {
        var usp = new URLSearchParams();
        Object.keys(params).forEach(function (k) { if (params[k] !== undefined && params[k] !== null) usp.append(k, String(params[k])); });
        qs = usp.toString();
      }
      return maoyingApi(path + (qs ? (path.indexOf("?") === -1 ? "?" : "&") + qs : "")).catch(function (err) {
        // silent：调用方自渲染卡内错误位时抑制 toast，同一错误只展示一次。
        if (!quiet) toast.err(tf("toast.prefix", { msg: err.message }));
        throw err;
      });
    }
    function apiPost(path, body, opts) {
      var quiet = opts && opts.silent;
      return maoyingApi(path, body || {}).then(function (d) {
        toast.ok(apiPostOkText(path, d));
        return d;
      }, function (err) {
        if (!quiet) toast.err(tf("toast.prefix", { msg: err.message })); // silent 同 apiGet
        throw err;
      });
    }
    // 写操作成功提示按路由分流（server 返回 chapters 计数时带上）。
    function apiPostOkText(path, d) {
      if (path === "rebuild-index") return tf("toast.indexRebuilt", { n: fmtNum(d && d.chapters) });
      if (path === "chapter-status") return tt("toast.chapterStatus");
      if (path === "chapter-create") return tf("toast.chapterCreated", { title: (d && d.title) || "—" });
      if (path === "foreshadow-status") return tt("toast.foreshadowStatus");
      if (path === "phase") return tf("toast.phaseAdvanced", { phase: d && d.phase && PHASES.indexOf(d.phase) !== -1 ? tt("phase." + d.phase) : (d && d.phase) || "—" });
      if (path === "style-save") return tt("toast.styleSaved");
      if (path === "chapter-save") return tt("toast.chapterSaved");
      if (path === "outline-save") return tt("toast.outlineSaved");
      if (path === "file-save") return tf("toast.fileSaved", { rel: (d && d.rel) || "" });
      if (path === "file-create") return tf("toast.fileCreated", { rel: (d && d.rel) || "" });
      if (path === "file-delete") return tf("toast.fileDeleted", { rel: (d && d.rel) || "" });
      return tt("toast.success");
    }

    // ── Toast 控制器（模块级单例；ok 4s / warn 6s 自动消失，err 手动关）────
    function createToastCtrl() {
      var seq = 0;
      var items = [];
      var listeners = [];
      function notify() { listeners.slice().forEach(function (fn) { fn(); }); }
      function dismiss(id) {
        items = items.filter(function (it) { return it.id !== id; });
        notify();
      }
      function push(kind, text) {
        var it = { id: ++seq, kind: kind, text: String(text || "") };
        items = items.concat([it]);
        if (items.length > 4) items = items.slice(items.length - 4);
        if (kind !== "err") {
          setTimeout(function () { dismiss(it.id); }, kind === "warn" ? 6000 : 4000);
        }
        notify();
        return it.id;
      }
      return {
        ok: function (t) { return push("ok", t); },
        warn: function (t) { return push("warn", t); },
        err: function (t) { return push("err", t); },
        dismiss: dismiss,
        subscribe: function (fn) {
          listeners.push(fn);
          return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
        },
        snapshot: function () { return items.slice(); },
      };
    }
    var toast = createToastCtrl();
    // 脏退出守卫的跨组件脏标记：编辑面（正文/章纲/受管文件/风格/元信息）各自
    // 在渲染后写入「是否有未保存草稿」，切 tab 等自身不知情的退出路径读它拦截
    // 确认。面板同一时刻至多一个编辑面打开，单布尔够用；卸载时清零防残留误拦。
    var DIRTY_EXIT = { dirty: false };

    // toast 归属：toast 控制器是模块级单例，多实例并存（split 形态：中栏
    // overlay + 右侧栏文章页 tab）时只允许一处渲染 ToastHost，防同一 toast
    // 重复弹两份。规则：overlay 实例恒持有（OverlayPresence 计数在屏 overlay）；
    // tab 实例仅在无 overlay 在场时持有（sidebar 形态无 overlay，tab 自己兜）。
    var OVERLAY_PRESENCE = { count: 0, listeners: [] };
    function overlayPresenceSubscribe(fn) {
      OVERLAY_PRESENCE.listeners.push(fn);
      return function () {
        var i = OVERLAY_PRESENCE.listeners.indexOf(fn);
        if (i >= 0) OVERLAY_PRESENCE.listeners.splice(i, 1);
      };
    }
    // overlay 实例根包装：挂载计数 +1、卸载 -1，驱动 ToastHostOwned 换手。
    function OverlayPresence(props) {
      useEffect(function () {
        OVERLAY_PRESENCE.count += 1;
        OVERLAY_PRESENCE.listeners.slice().forEach(function (fn) { fn(); });
        return function () {
          OVERLAY_PRESENCE.count = Math.max(0, OVERLAY_PRESENCE.count - 1);
          OVERLAY_PRESENCE.listeners.slice().forEach(function (fn) { fn(); });
        };
      }, []);
      return props.children;
    }
    function ToastHostOwned() {
      var _o = useState(OVERLAY_PRESENCE.count > 0), overlayHere = _o[0], setOverlayHere = _o[1];
      useEffect(function () {
        return overlayPresenceSubscribe(function () { setOverlayHere(OVERLAY_PRESENCE.count > 0); });
      }, []);
      if (overlayHere) return null; // overlay 在场：toast 归它渲染
      return h(ToastHost);
    }

    function ToastHost() {
      var _t = useState(function () { return toast.snapshot(); }), items = _t[0], setItems = _t[1];
      useEffect(function () {
        return toast.subscribe(function () { setItems(toast.snapshot()); });
      }, []);
      if (!items.length) return null;
      // portal 到实例根（InstanceScope）：与弹层同一坐标系，absolute inset:0
      // 铺满所属实例，Toast 落实例底部居中（base.css）。旧方案 portal 到
      // body + fixed，靠 --myt-anchor-* 全局变量描述锚区，多实例并存
      // （右侧栏形态）会互踩，故随弹层一起迁进实例根。
      return h(MaskPortal, { className: "myt-toastHost", "aria-live": "polite" },
        items.map(function (it) {
          return h("div", {
            key: it.id,
            className: "myt-toast myt-toast" + it.kind.charAt(0).toUpperCase() + it.kind.slice(1),
            role: it.kind === "err" ? "alert" : "status",
          },
            h("div", { className: "myt-toastText" }, it.text),
            h("button", {
              type: "button", className: "myt-toastClose", "aria-label": tt("common.closeTip"),
              onClick: function () { toast.dismiss(it.id); },
            }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×")));
        }));
    }

    // ── 样式注入（幂等）：同名 data 属性的 link 已存在即跳过 ───────────────
    function mountCss() {
      if (document.querySelector('link[data-plugin-css="' + CSS_KEY + '"]')) return;
      var link = document.createElement("link");
      link.setAttribute("rel", "stylesheet");
      link.setAttribute("data-plugin", "dsh-maoying");
      link.setAttribute("data-plugin-css", CSS_KEY);
      link.setAttribute("href", CSS_URL);
      if (document.head) {
        document.head.appendChild(link);
      } else if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", mountCss);
      } else {
        document.documentElement.appendChild(link);
      }
    }
    if (typeof document !== "undefined") mountCss();

    // ── 挂载：底部入口 + 会话中栏全页 overlay ──────────────────────────────
    // 框架无关小状态器：侧栏入口与 overlay 共享同一份 { open } 快照。
    function createPanelController() {
      var snapshot = { open: false };
      var listeners = [];
      function notify() { listeners.slice().forEach(function (fn) { fn(); }); }
      function setOpen(open, reassert) {
        if (snapshot.open === open && !reassert) return;
        snapshot = { open: open };
        notify();
      }
      return {
        getSnapshot: function () { return snapshot; },
        subscribe: function (listener) {
          listeners.push(listener);
          return function () {
            var i = listeners.indexOf(listener);
            if (i !== -1) listeners.splice(i, 1);
          };
        },
        // open 带 reassert：属性观察兜底重复触发时也把广播重刷一遍。
        open: function () { setOpen(true, true); },
        close: function () { setOpen(false); },
        toggle: function () { setOpen(!snapshot.open); },
      };
    }

    function makeFooterEntry(controller, sbHandleRef, ensureSb) {
      return function FooterEntry(props) {
        var wide = !!(props && props.wide);
        var _st = useState(controller.getSnapshot().open), open = _st[0], setOpenState = _st[1];
        useEffect(function () {
          return controller.subscribe(function () { setOpenState(controller.getSnapshot().open); });
        }, []);
        return h("button", {
          type: "button",
          className: "myt-footerBtn" + (wide ? "" : " myt-footerRail"),
          "data-active": open ? "true" : undefined,
          "aria-label": "毛颖创作台",
          "aria-haspopup": "dialog",
          "aria-expanded": open ? "true" : "false",
          title: "毛颖创作台",
          onClick: function () {
            // 右侧栏形态且宿主支持：点击开/收右侧栏 tab；否则开关中栏 overlay。
            // 形态现读 localStorage——设置里切完不用重挂入口。
            var sbHandle = typeof ensureSb === "function" ? ensureSb() : (sbHandleRef && sbHandleRef.current);
            if (sbHandle && getOpenMode() === "sidebar") { sbHandle.open(); return; }
            controller.toggle();
          },
        },
          ic("IconEditOutlineRegular", wide ? 16 : 18),
          wide ? h("span", { className: "myt-footerLabel" }, "毛颖创作台") : null);
      };
    }

    function mountFooterEntry(ctx, controller, sbHandleRef, ensureSb) {
      if (typeof document === "undefined") return function () {};
      if (!ctx || !ctx.slots || typeof ctx.slots.inject !== "function" || typeof ctx.slots.register !== "function") {
        return function () {}; // 槽口不可用（老宿主）：只失去底部入口，不炸
      }
      var Entry = makeFooterEntry(controller, sbHandleRef, ensureSb);
      var dispose = ctx.slots.inject("sidebar.footer.action", function () {
        return ctx.slots.register({ name: "sidebar.footer.action", id: "maoying-creator", order: 12, label: "毛颖创作台" }, Entry);
      });
      return typeof dispose === "function" ? dispose : function () {};
    }

    // 全页 overlay：容器 append 到会话中栏，createRoot 渲染 PageShell；懒挂载
    // （首次打开才建容器），被宿主挤掉时由 MutationObserver 重挂。互斥双通道：
    //  1) 打开时清掉四家旧面板的 active 属性（其属性观察者自行关闭）+ 广播
    //     dsh-panel-activate（新式 detail:{source:"maoying"}）；
    //  2) 监听同款事件：旧式字符串 detail 或新式对象 detail.source 非
    //     "maoying" → 关自己；点侧栏会话行等上下文自动关闭。
    var CONVERSATION_COLUMN_SELECTOR = '[data-pane="conversation"], [class*="centerCol"], .dshDesktopConversationSurface';
    var ACTIVE_ATTR = "data-dsh-maoying-active";
    var OTHER_ACTIVE_ATTRS = ["data-dsh-mnemon-active", "data-dsh-taskboard-active", "data-dsh-ssh-active", "data-dsh-paoding-active"];
    var ACTIVATE_EVENT = "dsh-panel-activate";
    var SIDEBAR_CONTEXT_SELECTOR = '[class*="sessionRow"], [class*="projectRow"], [class*="searchResultRow"], [class*="newSession"]';

    function mountPanel(controller, opts) {
      if (typeof document === "undefined" || typeof window === "undefined" || !ReactDOMClient) {
        return function () {};
      }
      var sbReady = !!(opts && opts.sbReady);
      var sbProbe = typeof opts.sbProbe === "function" ? opts.sbProbe : function () { return sbReady; };
      var ensureSb = typeof opts.ensureSb === "function" ? opts.ensureSb : null;
      var root;
      var container;
      var ensure = function () {
        if (!controller.getSnapshot().open) return; // 懒挂载：只在打开态维护容器
        if (ensureSb) ensureSb(); // 服务晚到/首试失败：这里兜底重试（已挂即空转）
        if (getOpenMode() === "sidebar" && opts && opts.sbHandleRef && opts.sbHandleRef.current) return; // 右侧栏形态且 tab 已注册：中栏不再挂 overlay（已开的不强拆，入口再点开关照旧；服务缺席塌缩中栏）
        if (container && container.isConnected) return;
        if (container) {
          if (root) root.unmount();
          root = undefined;
          container = undefined;
        }
        var column = document.querySelector(CONVERSATION_COLUMN_SELECTOR);
        if (!column) return;
        container = document.createElement("div");
        container.dataset.dshMaoyingView = ""; // → data-dsh-maoying-view
        container.className = "myt-view";
        column.appendChild(container);
        root = ReactDOMClient.createRoot(container);
        // InstanceScope 是弹层门户根（MaskPortal portal 进它）；容器只当挂载点，
        // 定位/互斥属性链照旧留在容器上
        root.render(h(OverlayPresence, null,
          h(InstanceScope, { className: "myt-viewRoot" },
            h(PageShell, {
              onClose: function () { controller.close(); },
              sbReady: sbReady,
              sbProbe: sbProbe,
              openReaderTab: function (file, ws) { // split：点章开右侧栏文章页（返回开没开成）
                var handle = ensureSb ? ensureSb() : (opts && opts.sbHandleRef && opts.sbHandleRef.current);
                if (handle && typeof handle.openReader === "function") return handle.openReader(file, ws);
                return false;
              },
            }))));
      };
      // 会话中栏晚于插件挂载 / 容器被挤掉时重挂
      var waitObserver = new MutationObserver(ensure);
      waitObserver.observe(document.body, { childList: true, subtree: true });

      var applyActive = function () {
        var html = document.documentElement;
        if (!controller.getSnapshot().open) {
          html.removeAttribute(ACTIVE_ATTR);
          return;
        }
        OTHER_ACTIVE_ATTRS.forEach(function (attr) { html.removeAttribute(attr); });
        html.setAttribute(ACTIVE_ATTR, "");
        ensure();
        // bubbles：document 级监听（含旧面板挂在 document 的）都能收到
        document.dispatchEvent(new CustomEvent(ACTIVATE_EVENT, { bubbles: true, detail: { source: "maoying" } }));
      };
      var onOtherPanelActivate = function (event) {
        if (!controller.getSnapshot().open) return;
        var detail = event && event.detail;
        var source = detail && typeof detail === "object" ? detail.source : detail;
        if (source !== "maoying") controller.close();
      };
      var onSidebarContextClick = function (event) {
        if (!controller.getSnapshot().open) return;
        var target = event.target;
        if (target && typeof target.closest === "function" && target.closest(SIDEBAR_CONTEXT_SELECTOR)) {
          controller.close();
        }
      };
      // 属性兜底：自己 active 丢了、或别的面板 active 了 → 关闭
      var activeObserver = new MutationObserver(function () {
        if (!controller.getSnapshot().open) return;
        var html = document.documentElement;
        if (!html.hasAttribute(ACTIVE_ATTR) || OTHER_ACTIVE_ATTRS.some(function (a) { return html.hasAttribute(a); })) {
          controller.close();
        }
      });
      activeObserver.observe(document.documentElement, { attributes: true, attributeFilter: [ACTIVE_ATTR].concat(OTHER_ACTIVE_ATTRS) });

      document.addEventListener("click", onSidebarContextClick, true);
      document.addEventListener(ACTIVATE_EVENT, onOtherPanelActivate);
      var unsubscribe = controller.subscribe(applyActive);
      applyActive();
      return function () {
        document.removeEventListener("click", onSidebarContextClick, true);
        document.removeEventListener(ACTIVATE_EVENT, onOtherPanelActivate);
        activeObserver.disconnect();
        waitObserver.disconnect();
        unsubscribe();
        document.documentElement.removeAttribute(ACTIVE_ATTR);
        if (root) root.unmount();
        root = undefined;
        if (container) container.remove();
        container = undefined;
      };
    }

    // ── 右侧栏 tab（0.2.x 宿主）：两阶段注册——类型进 sidebarRightTabs，正文
    // 进 keyed seat（sidebar.right.pane.tab，key=类型 id）。keepMounted 保草稿：
    // 切 tab / 切会话 / 收栏都不卸载正文，等价 overlay 的「关闭不卸载」。────
    function CreatorTabBody(props) {
      var useTabInfo = props.useTabInfo;
      var closeTab = props.closeTab;
      var openReaderTab = props.openReader; // 分栏路由：tab 实例里点章开文章页 tab
      var info = typeof useTabInfo === "function" ? useTabInfo() : null;
      var tab = info ? info.tab : null;
      // tab 重新可见（false→true 跳变）视作一次「重开」，驱动 PageShell 三重
      // 重拉（等价 overlay 的 dsh-panel-activate 广播）；首次挂载不触发。
      var _rs = useState(0), reopenSeq = _rs[0], setReopenSeq = _rs[1];
      var seenRef = useRef(null);
      var visible = tab ? !!tab.visible : false;
      useEffect(function () {
        if (seenRef.current === false && visible) setReopenSeq(function (nv) { return nv + 1; });
        seenRef.current = visible;
      }, [visible]);
      return h("div", { className: "myt-view myt-viewTab" },
        h(PageShell, {
          onClose: tab && closeTab ? function () { closeTab(tab.id); } : undefined,
          sbReady: !!props.sbReady,
          sbProbe: function () { return true; }, // tab 实例：注册成功才有它，服务必然在
          activateSeq: reopenSeq,
          openReaderTab: openReaderTab,
        }));
    }

    // 文章页 tab 正文：params { file, wsPath } 自持数据（ChapterReader 六 prop
    // 自足，快照自己拉）。复导航（navigation.revision 递增）换 key 重挂内层
    // 阅读页——换章语义等价 overlay 的 key 重挂：编辑态/草稿随章重置，30s 自
    // 动保存窗口内的未存稿不保留（keepMounted 保的是「切 tab/切会话不丢」这
    // 一半；换章重挂那一半与 overlay 行为一致）。
    function ReaderTabBody(props) {
      var useTabInfo = props.useTabInfo;
      var closeTab = props.closeTab;
      var info = typeof useTabInfo === "function" ? useTabInfo() : null;
      var tab = info ? info.tab : null;
      var nav = tab && tab.navigation ? tab.navigation : null;
      var params = nav && nav.params ? nav.params : {};
      var file = params.file || "";
      var wsPath = params.wsPath || "";
      var revision = nav && typeof nav.revision === "number" ? nav.revision : 0;
      // 快照自持：阅读页只用 chapters 元信息（定位当前章）与 novelDir（复制路径）
      var _sn = useState(null), snap = _sn[0], setSnap = _sn[1];
      var _ld = useState(true), loading = _ld[0], setLoading = _ld[1];
      var seqRef = useRef(0);
      var loadSnap = useCallback(function (root) {
        var seq = ++seqRef.current;
        if (!root) { setSnap(null); setLoading(false); return; }
        setLoading(true);
        apiGet("state", { path: root }).then(function (d) {
          if (seq !== seqRef.current) return; // 过期响应：已切工作区，丢弃
          setSnap(d && d.ok ? d : null);
        }).catch(function () {
          if (seq !== seqRef.current) return;
          setSnap(null);
        }).finally(function () {
          if (seq === seqRef.current) setLoading(false);
        });
      }, []);
      useEffect(function () { loadSnap(wsPath); }, [wsPath, loadSnap]);
      var reload = useCallback(function () { return wsPath ? loadSnap(wsPath) : Promise.resolve(); }, [wsPath, loadSnap]);
      // tab 重新可见（false→true）：快照现拉 + reopenSeq 自增（阅读页走 silent
      // 重拉本章，不碰草稿）。处理函数走 ref，effect 只依赖 visible。
      var _rs = useState(0), reopenSeq = _rs[0], setReopenSeq = _rs[1];
      var seenRef = useRef(null);
      var visible = tab ? !!tab.visible : false;
      var actRef = useRef({ loadSnap: loadSnap, wsPath: wsPath });
      actRef.current = { loadSnap: loadSnap, wsPath: wsPath };
      useEffect(function () {
        if (seenRef.current === false && visible) {
          setReopenSeq(function (nv) { return nv + 1; });
          actRef.current.loadSnap(actRef.current.wsPath);
        }
        seenRef.current = visible;
      }, [visible]);
      var inner = null;
      if (!file) inner = h(Empty); // 哑态：tab 只能带 params 创建，防御性兜底
      else if (loading && !snap) inner = h(SkelPage);
      else if (!snap) inner = h(ErrorStrip, { text: tt("readerTab.snapFailed"), onRetry: function () { loadSnap(wsPath); } });
      else inner = h(ChapterReader, {
        key: file + ":" + revision, // 换章/复导航重挂：编辑态与草稿随章重置
        file: file, wsPath: wsPath, snap: snap, reload: reload,
        refreshSeq: reopenSeq,
        onBack: tab && closeTab ? function () { closeTab(tab.id); } : undefined, // 顶栏返回=关 tab（脏退出确认在 ChapterReader 内）
      });
      return h("div", { className: "myt-view myt-viewTab" }, inner, h(ToastHostOwned));
    }

    // 注册右侧栏 tab：成功返回句柄 { open, dispose }，失败/服务缺席返回 null
    // （入口与 overlay 挂载据此回落中栏形态）。注册抛错（id/kind 冲突等接线
    // 错误）时清干净已注册的部分再回落，绝不带病上岗。
    function mountSidebarTab(ctx, opts) {
      var sbTabs = opts && opts.tabs;
      var sbRight = opts && opts.right;
      // 诊断口径与 apply 的 diagWarn 一致：双写 console.warn，rc.5 现场可见。
      function warn2(message) {
        try { if (ctx && ctx.logger && typeof ctx.logger.warn === "function") ctx.logger.warn(message); } catch (err) { /* 不掩盖 */ }
        try { if (typeof console !== "undefined" && console.warn) console.warn("[dsh-maoying] " + message); } catch (err) { /* 无 console */ }
      }
      if (!sbTabs || !sbRight || !ctx || !ctx.slots || typeof ctx.slots.inject !== "function") return null;
      var disposers = [];
      // split：点章开文章页 tab。同 kind 页 tab 在目标格内去重——已开则聚焦
      // 并推新 params（复导航换章），不开新 tab。返回是否真的开出去：无停靠面
      //（hero 页等无会话在屏时宿主控制器直接 throw）或 kind 未注册时 false，
      // 调用方回落面板内整页阅读，绝不静默吞掉一次点击。
      function openReaderFn(file, wsPath) {
        try { sbRight.openTab(SB_READER_KIND, { params: { file: file, wsPath: wsPath } }); return true; }
        catch (err) {
          warn2("openReader tab failed: " + String((err && err.message) || err));
          return false;
        }
      }
      try {
        disposers.push(sbTabs.register({
          id: SB_CREATOR_ID,
          kind: SB_CREATOR_KIND,
          title: function () { return "毛颖创作台"; }, // tab 帽签（打开时捕获）
          keepMounted: true,
          guide: [{ // 开始页卡片：无 icon 用官方占位图；点击按 kind 开页
            id: "creator", order: 30,
            title: function () { return "毛颖创作台"; },
            description: function () { return "网文写作工作台：章节、角色、伏笔、时间线与设定一站管理。"; },
          }],
        }));
        var disposeSlot = ctx.slots.inject("sidebar.right.pane.tab", function () {
          return ctx.slots.register({ name: "sidebar.right.pane.tab", key: SB_CREATOR_ID }, function TabBody(tabProps) {
            return h(CreatorTabBody, {
              useTabInfo: tabProps && tabProps.useTabInfo,
              closeTab: function (tabId) { try { sbRight.close(tabId); } catch (err) { /* 已不在屏：视为已关 */ } },
              openReader: openReaderFn,
              sbReady: true,
            });
          });
        });
        disposers.push(typeof disposeSlot === "function" ? disposeSlot : function () {});
        // 文章页类型（split 形态用）：无 guide 卡，只从创作台点章进入
        disposers.push(sbTabs.register({
          id: SB_READER_ID,
          kind: SB_READER_KIND,
          title: function () { return "文章"; }, // 帽签静态；章题动态帽签要 title seat，本版不做
          keepMounted: true,
        }));
        var disposeSlotReader = ctx.slots.inject("sidebar.right.pane.tab", function () {
          return ctx.slots.register({ name: "sidebar.right.pane.tab", key: SB_READER_ID }, function ReaderTabShell(tabProps) {
            return h(ReaderTabBody, {
              useTabInfo: tabProps && tabProps.useTabInfo,
              closeTab: function (tabId) { try { sbRight.close(tabId); } catch (err) { /* 已不在屏 */ } },
            });
          });
        });
        disposers.push(typeof disposeSlotReader === "function" ? disposeSlotReader : function () {});
      } catch (err) {
        disposers.forEach(function (d) { try { d(); } catch (e2) { /* 尽力清理 */ } });
        warn2("sidebar tab mount failed: " + String((err && err.message) || err));
        return null;
      }
      return {
        // 入口点击：已是活动 tab 且侧栏展开 → 收栏（开关语义）；否则打开/聚焦。
        // hero 页等无会话在屏时 openTab 抛错 → 静默（此时中栏也没有容器，行为对齐）。
        open: function () {
          try {
            var active = sbRight.active();
            if (active && active.kind === SB_CREATOR_KIND && sbRight.isExpanded()) sbRight.toggleExpanded();
            else sbRight.openTab(SB_CREATOR_KIND);
          } catch (err) { /* 无停靠面：静默 */ }
        },
        // split：点章开文章页 tab（去重/聚焦语义见 openReaderFn；返回开没开成）。
        openReader: openReaderFn,
        dispose: function () { disposers.forEach(function (d) { try { d(); } catch (e2) { /* 单个失败不阻断 */ } }); },
      };
    }

    // ── 引导卡（无 novel 工作区 / 未初始化）：maoying init 提示 + 复制 ──────
    function GuideCard(props) {
      var title = props.title || tt("guide.defaultTitle");
      var desc = props.desc || tt("guide.defaultDesc");
      var _b = useState(false), busy = _b[0], setBusy = _b[1];
      function doCopy() {
        setBusy(true);
        copyText("maoying init").then(function (ok) {
          if (ok) toast.ok(tt("guide.copied"));
          else toast.warn(tt("guide.copyFailed"));
        }).finally(function () { setBusy(false); });
      }
      return h("div", { className: "myt-card myt-guide" },
        h("h2", { className: "myt-guideTitle" }, title),
        h("p", { className: "myt-guideText" }, desc),
        h("div", { className: "myt-guideCode" },
          h("code", { className: "myt-guideCodeText" }, "maoying init"),
          h("button", { type: "button", className: "myt-btn myt-copyBtn", disabled: busy, onClick: doCopy }, busy ? tt("guide.copying") : tt("guide.copyCmd"))));
    }

    // ── 骨架 / 错误 / 空态小件 ──────────────────────────────────────────────
    function SkelPage() {
      return h("div", { className: "myt-stack" },
        h("div", { className: "myt-skelCard" }, h("div", { className: "myt-skel myt-skelRow", style: { width: "40%" } }), h("div", { className: "myt-skel myt-skelRow", style: { width: "72%" } }), h("div", { className: "myt-skel myt-skelRow", style: { width: "56%" } })),
        h("div", { className: "myt-grid" }, h("div", { className: "myt-skelCard" }), h("div", { className: "myt-skelCard" })));
    }
    function ErrorStrip(props) {
      return h("div", { className: "myt-strip myt-stripError" },
        h("span", { className: "myt-stripIcon" }, ic("IconWarningOutlineRegular", 14)),
        h("span", { className: "myt-stripText" }, props.text),
        props.onRetry ? h("button", { type: "button", className: "myt-btn", style: { marginLeft: "auto" }, onClick: props.onRetry }, tt("common.retry")) : null);
    }
    function Empty(props) { return h("div", { className: "myt-empty" }, props.text || tt("common.empty")); }

    // tab 内容错误边界：任何 tab / 阅读页渲染抛错都降级为卡内错误态（错误摘要
    // + 重试按钮），不再把整个面板炸成白屏。错误边界只有 class 组件能做
    // （getDerivedStateFromError / componentDidCatch），此处破例用 class。
    class TabErrorBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { err: null };
        this.retry = this.retry.bind(this);
      }
      static getDerivedStateFromError(err) {
        return { err: err }; // 渲染抛错 → 下一次 render 走降级分支
      }
      componentDidCatch(err) {
        // 只记控制台：卡内已有降级 UI，toast 通道留给请求错误，不重复打扰。
        if (typeof console !== "undefined" && console.warn) console.warn("maoying: 分区渲染出错:", err);
      }
      retry() {
        this.setState({ err: null });
        if (typeof this.props.onRetry === "function") this.props.onRetry(); // 顺手重拉快照，坏数据一并刷掉
      }
      render() {
        var err = this.state.err;
        if (!err) return this.props.children;
        var msg = String((err && err.message) || err || tt("common.unknownErr"));
        return h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("errBoundary.title"))),
          h("div", { className: "myt-muted", style: { overflowWrap: "anywhere" } }, tf("errBoundary.summary", { msg: truncate(msg, 300) })),
          h("div", { className: "myt-heroMeta" },
            h("button", { type: "button", className: "myt-btn", onClick: this.retry }, tt("common.retry"))));
      }
    }

    // ── 页面骨架：顶栏（工作区下拉 + 刷新 + 关闭）+ tab 条 + 内容区 ─────────
    // 数据流：workspaces 与 state 每次打开面板都重拉（懒挂载下关闭不卸载，
    // 见下方 activate 监听）；state 另跟随选中工作区；写操作 POST 成功后
    // 整份重拉 state（不乐观更新）。选择记 localStorage('maoying.workspace')。
    function PageShell(props) {
      var onClose = props.onClose;
      var sbProbe = typeof props.sbProbe === "function" ? props.sbProbe : function () { return !!props.sbReady; }; // 活探测：旧调用只传布尔时兜底
      var openReaderTab = props.openReaderTab; // split 形态点章开右侧栏文章页 tab；null/缺省=不可用 // 宿主带右侧栏服务（sidebarRightTabs/sidebarRight）才可切右栏形态
      var _ws = useState(null), workspaces = _ws[0], setWorkspaces = _ws[1]; // null = 拉取中
      var _we = useState(""), wsErr = _we[0], setWsErr = _we[1];
      var _sel = useState(function () { return lsGet(WS_STORAGE_KEY) || ""; }), selWs = _sel[0], setSelWs = _sel[1];
      var _sn = useState(null), snap = _sn[0], setSnap = _sn[1];
      var _ld = useState(true), loading = _ld[0], setLoading = _ld[1];
      var _se = useState(""), stateErr = _se[0], setStateErr = _se[1];
      var _tb = useState("overview"), tab = _tb[0], setTab = _tb[1];
      // 章节阅读页（整页视图，替代原右侧抽屉）：null = 列表态。
      var _rd = useState(null), readerFile = _rd[0], setReaderFile = _rd[1];
      // 面板重开序号：每次 activate 广播自增，透传 ChapterReader 驱动本章重拉。
      var _rs = useState(0), reopenSeq = _rs[0], setReopenSeq = _rs[1];
      // 系统设置：字号档位持久化 + 面板整体缩放（portal 节点读同一 CSS 变量）。
      var _sm = useState(false), showSettings = _sm[0], setShowSettings = _sm[1];
      var _fs = useState(function () {
        var stored = lsGet(FONT_SCALE_KEY) || "1";
        return FONT_SCALES.some(function (o) { return o[0] === stored; }) ? stored : "1"; // 旧档位（1.8/2）回落 100%
      }), fontScale = _fs[0], setFontScale = _fs[1];
      var _lg = useState(function () {
        var stored = lsGet(LANG_KEY) || "zh";
        return UI_LANGS.some(function (o) { return o[0] === stored; }) ? stored : "zh";
      }), lang = _lg[0], setLang = _lg[1];
      // 打开形态（split/middle/sidebar）：localStorage 记忆，系统设置里切换。
      // 切换不强拆已开的面板/页面，对下一次打开生效。
      var _om = useState(getOpenMode), openMode = _om[0], setOpenMode = _om[1];
      useEffect(function () {
        UI_LANG = lang;
        lsSet(LANG_KEY, lang);
      }, [lang]);
      useEffect(function () {
        if (typeof document !== "undefined" && document.documentElement) {
          document.documentElement.style.setProperty("--myt-zoom", fontScale);
        }
        lsSet(FONT_SCALE_KEY, fontScale);
      }, [fontScale]);

      // 弹层定位不再测量视口矩形：MaskPortal 直接 portal 进实例根（InstanceScope），
      // 弹层 absolute inset:0 铺满所属实例，居中基准天然随实例走，旧 --myt-anchor-*/
      // --myt-mask-* 全局变量机制整体退役。

      // 选中校正：记忆的工作区必须仍在列表且 hasNovel，否则落回首个 hasNovel。
      var effectiveWs = (function () {
        if (!workspaces) return "";
        var hit = null;
        for (var i = 0; i < workspaces.length; i++) {
          var w = workspaces[i];
          if (w.path === selWs && w.hasNovel) { hit = w; break; }
        }
        if (hit) return hit.path;
        for (var j = 0; j < workspaces.length; j++) {
          if (workspaces[j].hasNovel) return workspaces[j].path;
        }
        return "";
      })();

      var loadWorkspaces = useCallback(function () {
        setWsErr("");
        return apiGet("workspaces").then(function (d) {
          var list = Array.isArray(d && d.workspaces) ? d.workspaces : [];
          // hasNovel 排前，各自按 name 稳定排序（spec §4：hasNovel 排前）。
          list.sort(function (a, b) {
            if (!!a.hasNovel !== !!b.hasNovel) return a.hasNovel ? -1 : 1;
            return String(a.name || a.path || "").localeCompare(String(b.name || b.path || ""), "zh-CN");
          });
          setWorkspaces(list);
          return list;
        }).catch(function (err) {
          setWsErr(err.message);
          setWorkspaces([]);
        });
      }, []);
      var stateSeqRef = useRef(0); // state 请求序号：快速切工作区时丢弃过期响应
      var loadState = useCallback(function (root) {
        var seq = ++stateSeqRef.current; // 先自增再发请求；早退分支也作废在途旧响应
        if (!root) { setSnap(null); setStateErr(""); setLoading(false); return; }
        setLoading(true);
        setStateErr("");
        return apiGet("state", { path: root }).then(function (d) {
          if (seq !== stateSeqRef.current) return; // 过期响应：已有更新的请求在途，丢弃
          setSnap(d && d.ok ? d : null);
        }).catch(function (err) {
          if (seq !== stateSeqRef.current) return;
          setSnap(null);
          setStateErr(err.message);
        }).finally(function () {
          if (seq === stateSeqRef.current) setLoading(false); // 过期收尾不碰加载态
        });
      }, []);
      var reload = useCallback(function () {
        return effectiveWs ? loadState(effectiveWs) : Promise.resolve();
      }, [effectiveWs, loadState]);

      // 新版检测（模仿 dsh-paoding）：面板打开时拉一次（服务端有 1h 缓存），
      // updateAvailable 才渲染徽章；失败静默，不打扰任何主流程。
      var _ver = useState(null), ver = _ver[0], setVer = _ver[1];
      useEffect(function () {
        apiGet("update-check").then(function (d) {
          if (d && d.current) setVer(d); // 常态也显示当前版本号；有新版再亮徽章
        }).catch(function () {});
      }, []);
      // 一键升级状态机：""（可点）→ "installing"（安装中，按钮禁用）→
      // "installed"（已装完待重启，按钮永久禁用、新版徽章收起）。可预期失败
      // （dev-link / pnpm-missing / pnpm 出错）回落 "" 允许重试；服务端短路
      // up-to-date（本地已不落后线上）也回落 ""，按钮恢复可点、不进 installed 态。
      // 全局 maoying CLI 顺带更新结果（服务端 globalCli 字段）拼成 toast 第二句
      // （\n 换行，配合 base.css myt-toastText 的 pre-line 显示）：
      //   - ok 且真更新了（from → to）：「全局 maoying CLI a → b」；
      //   - skipped 'missing'（用户没装全局 CLI）/ 'same'（已同版）：不提，零噪音；
      //   - ok:false：如实报「全局 CLI 更新失败：{error}」，不改动主文案的成功语义
      //     （profile 已装好，重启照常生效）。
      function globalCliNote(d) {
        var g = d && d.globalCli;
        if (!g) return "";
        if (g.ok) {
          if (g.skipped) return "";
          return "\n" + tf("toast.selfUpdate.globalOk", { from: g.from || "?", to: g.to || "?" });
        }
        return "\n" + tf("toast.selfUpdate.globalFail", { error: g.error || tt("common.unknownErr") });
      }
      var _up = useState(""), upState = _up[0], setUpState = _up[1];
      function runSelfUpdate() {
        if (upState !== "") return;
        setUpState("installing");
        // 不走 apiPost：成功提示要带新版本号、失败按 kind 分流文案，且超时
        // 单独放宽（服务端 profile pnpm 最长 180s + 全局 npm 独立 120s，统一
        // 60s 会先掐断，见常量处注释）。
        maoyingApi("self-update", {}, SELF_UPDATE_TIMEOUT_MS).then(function (d) {
          if (d && d.ok && d.kind === "up-to-date") {
            // 短路：profile 没装任何东西，但全局 CLI 仍可能要跟进（globalCliNote
            // 拼第二句）；按钮恢复可点；版本徽章留给 update-check 自行收敛。
            setUpState("");
            toast.ok(tf("toast.selfUpdate.upToDate", { ver: (d && d.from) || "?" }) + globalCliNote(d));
          } else if (d && d.ok) {
            setUpState("installed");
            // 硬约束照实说：装完只是磁盘换新，运行中的进程仍是旧代码。
            toast.ok(tf("toast.selfUpdate.ok", { ver: (d && d.to) || "?" }) + globalCliNote(d));
          } else if (d && d.kind === "dev-link") {
            setUpState("");
            toast.warn(tt("toast.selfUpdate.devLink"));
          } else if (d && d.kind === "pnpm-missing") {
            // 服务端 message 已带可操作出路（corepack enable / 手动命令），直显不截断；
            // 拿不到 message 才回落本地通用文案。
            setUpState("");
            toast.err(tf("toast.prefix", { msg: (d && d.error) || tt("toast.selfUpdate.pnpmMissing") }));
          } else {
            setUpState("");
            toast.err(tf("toast.prefix", { msg: (d && d.error) || tt("common.unknownErr") }));
          }
        }).catch(function (err) {
          setUpState("");
          toast.err(tf("toast.prefix", { msg: err.message }));
        });
      }
      // 手动检测更新：update-check 只在面板打开时拉一次，页面开久了拿不到
      // 新判定（服务端还有 1h 缓存）——这里带 fresh=1 让服务端绕过缓存现测。
      // 不走 apiGet：成功要带版本号、失败要报「检测失败」，apiGet 会先统一
      // toast 一遍错误再 rethrow，这里直连 maoyingApi 与 runSelfUpdate 同一
      // 理由（避免双份错误糊屏）；超时沿用统一 60s（服务端 10s 就收敛）。
      // 错误瘦身：服务端 error 可能是三路全败的长串排障文案，只取首句，
      // 首句仍超 ~80 字符再截断加省略号，别糊屏。
      function shortErrText(msg) {
        var s = String(msg || "").trim();
        var end = s.indexOf("。");
        if (end !== -1) s = s.slice(0, end);
        if (s.length > 80) s = s.slice(0, 79) + "…";
        return s || tt("common.unknownErr");
      }
      var _verChecking = useState(false), verChecking = _verChecking[0], setVerChecking = _verChecking[1];
      function runVerCheck() {
        if (verChecking) return;
        setVerChecking(true);
        maoyingApi("update-check?fresh=1").then(function (d) {
          if (d && d.current) setVer(d); // 徽章与一键升级按钮随 setVer 自然出现/消失
          if (d && d.updateAvailable) {
            toast.ok(tf("toast.selfUpdate.found", { ver: (d && d.latest) || "?" }));
          } else if (d && !d.error) {
            toast.ok(tf("toast.selfUpdate.upToDate", { ver: (d && d.current) || "?" }));
          } else {
            toast.err(tf("toast.selfUpdate.checkFail", { msg: shortErrText(d && d.error) }));
          }
        }).catch(function (err) {
          toast.err(tf("toast.selfUpdate.checkFail", { msg: shortErrText(err && err.message) }));
        }).finally(function () {
          setVerChecking(false); // 无论成败按钮都恢复可点
        });
      }
      useEffect(function () { loadWorkspaces(); }, [loadWorkspaces]);
      // 每次打开面板都重拉工作区列表与整份 state 快照：懒挂载下关闭只是摘掉
      // active 属性，组件不卸载，上面的 mount effect 整个页面生命周期只跑一
      // 次，期间外部（CLI / agent / 其他面板）新建/删除的工作区、改动的小说
      // 内容在重开时看不见——state 原本只跟 effectiveWs 走，同工作区重开不
      // 会重拉，用户得手点右上角刷新。mountPanel 每次打开都会广播
      // dsh-panel-activate（source: "maoying"），借它触发三重重拉：workspaces、
      // state 快照、阅读页本章（reopenSeq 自增）；首次打开的广播早于本组件挂
      // 载（render 异步调度），收不到也无妨——mount effect 已覆盖首拉。其余
      // 面板的同名广播按 source 过滤掉。重拉不动编辑中的草稿：loadState 本就
      // 不碰草稿，阅读页走 silent 刷新（见 ChapterReader）。
      useEffect(function () {
        var onActivate = function (event) {
          var source = event && event.detail && event.detail.source;
          if (source !== "maoying") return;
          loadWorkspaces();
          reload(); // 重开即最新小说内容，不必手点右上角刷新
          setReopenSeq(function (n) { return n + 1; });
          // 工作区记忆也可能被别的实例（tab↔overlay 互切后的常驻方）改过：
          // 重开时回读，防 effectiveWs 兜底回落到第一个 hasNovel 而不认用户选择
          var memo = lsGet(WS_STORAGE_KEY) || "";
          setSelWs(function (cur) { return memo !== cur ? memo : cur; });
        };
        document.addEventListener(ACTIVATE_EVENT, onActivate);
        return function () { document.removeEventListener(ACTIVATE_EVENT, onActivate); };
      }, [loadWorkspaces, reload]);
      // 右侧栏形态的「重开」入口：tab 重新可见时 CreatorTabBody 把 activateSeq
      // 自增传进来，触发与 activate 广播等价的三重重拉。0/undefined（overlay
      // 形态、首次挂载）不动作；处理函数走 ref 避免把易变的 reload 依赖进来
      // （否则切工作区也会误触发一轮重拉）。
      var actHandlersRef = useRef({ loadWorkspaces: loadWorkspaces, reload: reload });
      actHandlersRef.current = { loadWorkspaces: loadWorkspaces, reload: reload };
      useEffect(function () {
        var seq = props.activateSeq;
        if (!seq) return;
        actHandlersRef.current.loadWorkspaces();
        actHandlersRef.current.reload();
        setReopenSeq(function (n) { return n + 1; });
      }, [props.activateSeq]);
      useEffect(function () { loadState(effectiveWs); }, [effectiveWs, loadState]);
      // 校正后的选择回写记忆（首次打开 / 记忆失效时自动落位）。
      useEffect(function () {
        if (effectiveWs && effectiveWs !== selWs) { setSelWs(effectiveWs); lsSet(WS_STORAGE_KEY, effectiveWs); }
      }, [effectiveWs, selWs]);

      function chooseWs(e) {
        var path = e && e.target ? e.target.value : "";
        if (path) lsSet(WS_STORAGE_KEY, path);
        setSelWs(path);
      }
      function chooseOpenMode(m) {
        if (!openModeIsValid(m)) return;
        if (!sbProbe() && m !== "middle") return; // 老宿主：UI 已置灰，这里双保险（用点现探，服务晚到即解锁）
        lsSet(OPEN_MODE_KEY, m);
        setOpenMode(m);
      }
      // split 形态：章节改开右侧栏文章页 tab（复导航聚焦已有 tab 并推新
      // params）；路由不成立（middle/sidebar 形态、句柄缺席、无工作区）返回
      // false，调用方回落面板内整页阅读。脏退出守卫与 gotoTab 同源（DIRTY_EXIT
      // 是模块级共享标志）：tab 里编辑中点 overlay 章节行，文章页按 file:revision
      // 换 key 重挂，草稿会不经确认就丢——路由前先确认；gotoTab 已确认过的
      // 调用走 opts 旁路防双弹；宿主干掉原生 confirm 时放行（草稿仍有 30s 自
      // 动保存兜底），不让守卫本身把点击链炸断。取消时返回 true（视为已处理），
      // 调用方不得回落 setReaderFile 把章开进本实例。右栏接不住（hero 页无会
      // 话在屏 openTab 抛错、句柄缺席）时回落 setReaderFile 面板内整页，绝不
      // 静默吞掉一次点击。
      function openChapterExternal(file, opts) {
        // 形态现读 localStorage，不读本实例 openMode state——overlay 关闭只是
        // display:none、React 实例常驻，state 会停在别的实例（tab/新 overlay）
        // 后来改过的旧值，路由就跟着旧形态走错了。
        if (getOpenMode() !== "split" || !openReaderTab || !effectiveWs) return false;
        if (!(opts && opts.dirtyConfirmed) && DIRTY_EXIT.dirty) {
          if (typeof window.confirm === "function" && !window.confirm(tt("common.dirtyExit"))) return true;
        }
        if (!openReaderTab(file, effectiveWs)) setReaderFile(file);
        return true;
      }
      function gotoTab(next, chapterFile) {
        // 脏退出守卫：任一编辑面（DIRTY_EXIT.dirty）有未保存草稿先确认，取消
        // 则留在原地——切 tab 会卸载组件，草稿本来会被静默丢弃。
        if (DIRTY_EXIT.dirty && !window.confirm(tt("common.dirtyExit"))) return;
        setTab(next);
        if (next === "chapters" && chapterFile && openChapterExternal(chapterFile, { dirtyConfirmed: true })) return; // split：文章页进右侧栏（脏退出已在上方确认过）
        setReaderFile(next === "chapters" && chapterFile ? chapterFile : null);
      }

      var novelWorkspaces = (workspaces || []).filter(function (w) { return w.hasNovel; });
      var body = null;
      if (workspaces === null) {
        body = h(SkelPage); // 首拉未回：骨架，不闪引导卡
      } else if (!effectiveWs) {
        // 全无 novel 工作区：引导卡（maoying init + 复制）。
        body = h("div", { className: "myt-stack" },
          wsErr ? ErrorStrip({ text: tf("shell.wsListFailed", { msg: wsErr }), onRetry: loadWorkspaces }) : null,
          h(GuideCard, {
            title: tt("guide.noWsTitle"),
            desc: tt("guide.noWsDesc"),
          }));
      } else if (loading && !snap) {
        body = h(SkelPage);
      } else if (stateErr) {
        body = h(ErrorStrip, { text: tf("shell.stateFailed", { msg: stateErr }), onRetry: reload });
      } else if (snap && snap.found === false) {
        body = h(GuideCard, {
          title: tt("guide.notInitTitle"),
          desc: tt("guide.notInitDesc"),
        });
      } else if (snap) {
        var tabProps = { snap: snap, reload: reload, wsPath: effectiveWs };
        if (readerFile) body = h(ChapterReader, { file: readerFile, snap: snap, reload: reload, wsPath: effectiveWs, refreshSeq: reopenSeq, onBack: function () { setReaderFile(null); } });
        else if (tab === "chapters") body = h(ChaptersTab, Object.assign({ onOpenChapter: function (f) { if (!openChapterExternal(f)) setReaderFile(f); } }, tabProps));
        else if (tab === "characters") body = h(CharactersTab, tabProps);
        else if (tab === "foreshadows") body = h(ForeshadowsTab, tabProps);
        else if (tab === "relations") body = h(RelationsTab, tabProps);
        else if (tab === "timeline") body = h(TimelineTab, tabProps);
        else if (tab === "world") body = h(WorldTab, tabProps);
        else if (tab === "style") body = h(StyleTab, tabProps);
        else if (tab === "index") body = h(IndexTab, tabProps);
        else body = h(OverviewTab, Object.assign({ gotoTab: gotoTab }, tabProps));
      }

      return h("div", { className: "myt-shell" },
        h("header", { className: "myt-header" },
          h("div", null,
            h("h1", { className: "myt-title" }, "毛颖创作台",
              ver && ver.current ? h("span", { className: "myt-verTag", title: tt("header.curVerTitle") }, ver.current) : null,
              // 「检测更新」与新版提示互斥：无新版（或检测失败拿不到判定）时才
              // 出描边胶囊，手动触发 fresh=1 现测（常态只在开面板时拉一次，页面
              // 开久判定陈旧），检测中禁用防连点；有新版时收起，让位给下面的
              // 新版徽章 +「一键升级」。
              !(ver && ver.updateAvailable)
                ? h("button", {
                    type: "button", className: "myt-verCheck", disabled: verChecking,
                    title: verChecking ? tt("header.checkingUpdate") : tt("header.checkUpdate"),
                    onClick: runVerCheck,
                  }, verChecking ? tt("header.checkingUpdate") : tt("header.checkUpdate"))
                : null,
              ver && ver.updateAvailable
                ? [
                    // 徽章（跳发布页）+「一键升级」按钮双元素；装完（installed）
                    // 徽章收起——磁盘已是新版，别再引导去发布页——按钮变
                    // 「已安装，待重启」保持禁用，重启 DeepSeek 换新进程后才消失。
                    upState !== "installed"
                      ? h("a", { key: "b", className: "myt-verBadge", href: ver.releaseUrl || "#", target: "_blank", rel: "noreferrer", title: tf("header.upgradeTip", { cur: ver.current }) },
                          tf("header.newVersion", { ver: ver.latest }))
                      : null,
                    h("button", {
                      key: "u", type: "button", className: "myt-verUpgrade",
                      disabled: upState !== "",
                      title: upState === "installed" ? tt("header.upgradedTitle") : tt("header.upgradeTitle"),
                      onClick: runSelfUpdate,
                    },
                      upState === "installing" ? tt("header.upgrading") : upState === "installed" ? tt("header.upgraded") : tt("header.upgradeBtn")),
                  ]
                : null,
              // 系统设置齿轮：从右上角动作区移入标题行，挂在版本区之后（版本号
              // /检测更新/徽章/一键升级之后），点击开设置弹层。
              h("button", {
                type: "button", className: "myt-btn myt-btnIcon myt-verGear",
                title: tt("header.settings"), "aria-label": tt("header.settings"),
                onClick: function () { setShowSettings(true); },
              }, ic("IconSettingsOutlineRegular", 14))),
            h("p", { className: "myt-subtitle" }, tt("header.subtitle"))),
          h("div", { className: "myt-headActions" },
            workspaces && novelWorkspaces.length
              ? [h("span", { className: "myt-wsLabel", key: "l" }, tt("header.workspace")),
                 h("select", { className: "myt-wsSelect", key: "s", value: effectiveWs, onChange: chooseWs, "aria-label": tt("header.wsAria") },
                   workspaces.map(function (w, i) {
                     return h("option", { key: w.path || i, value: w.path || "", disabled: !w.hasNovel },
                       (w.hasNovel ? "" : tt("header.noNovel")) + (w.name || w.path || tt("header.untitled")));
                   }))]
              : null,
            h("button", { type: "button", className: "myt-btn myt-btnIcon", title: tt("header.refresh"), "aria-label": tt("header.refresh"), disabled: loading, onClick: reload }, ic("IconRefreshOutlineRegular", 14)),
            h("button", { type: "button", className: "myt-closeBtn", "aria-label": tt("header.closeAria"), title: tt("header.closeTitle"), onClick: onClose }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×")))),
        readerFile ? null : h("nav", { className: "myt-tabs", "aria-label": tt("tabs.aria") },
          TABS.map(function (t) {
            return h("button", {
              key: t[0], type: "button", className: "myt-tab", "data-active": tab === t[0] ? "true" : undefined,
              onClick: function () { gotoTab(t[0]); },
            }, tt(t[1]));
          })),
        h("div", { className: "myt-body" },
          h("div", { className: "myt-page" },
            snap && Array.isArray(snap.warnings) && snap.warnings.length ? WarningsStrip(snap.warnings) : null,
            // 错误边界包住 tab 内容：key 随 tab / 阅读页变化重挂，切分区自动清错误态。
            h(TabErrorBoundary, { key: readerFile ? "reader:" + readerFile : tab, onRetry: reload }, body))),
        showSettings ? h(SettingsModal, {
          // 字号/语言/形态显示值全部现读 localStorage：常驻实例的 state 可能
          // 被别的实例改过（同 openMode 陈旧 state 一类），弹层开着即取真值；
          // onPick 落 localStorage + setState 双路刷新。
          scale: (function () { var stored = lsGet(FONT_SCALE_KEY); return FONT_SCALES.some(function (o) { return o[0] === stored; }) ? stored : fontScale; })(),
          onPick: setFontScale,
          lang: (function () { var stored = lsGet(LANG_KEY) || "zh"; return UI_LANGS.some(function (o) { return o[0] === stored; }) ? stored : lang; })(),
          onPickLang: setLang,
          mode: showSettings ? getOpenMode() : openMode,
          onPickMode: chooseOpenMode,
          sbProbe: sbProbe,
          onClose: function () { setShowSettings(false); },
        }) : null,
        h(ToastHostOwned));
    }

    // warnings 黄条（坏文件清单，spec §3：面板顶部显示）。
    function WarningsStrip(warnings) {
      return h("div", { className: "myt-strip myt-stripWarn" },
        h("span", { className: "myt-stripIcon" }, ic("IconWarningOutlineRegular", 14)),
        h("span", { className: "myt-stripText" },
          h("div", null, h("strong", null, tt("warnings.title"))),
          warnings.map(function (w, i) { return h("div", { key: i }, "· " + String(w)); })));
    }

    // 静态体检黄条：checkProject 的原始问题清单（快照侧会把越枚举 status
    // 归一成 pending，人工改坏在快照里看不出来，这里照 CLI check 同源透出）。
    // 含 error 级问题时叠加强调 class（纯 CSS，见 base.css）。
    function CheckStrip(problems) {
      var errs = 0;
      for (var i = 0; i < problems.length; i++) { if (problems[i] && problems[i].level === "error") errs++; }
      return h("div", { className: "myt-strip myt-stripWarn" + (errs > 0 ? " myt-stripCheckErr" : "") },
        h("span", { className: "myt-stripIcon" }, ic("IconWarningOutlineRegular", 14)),
        h("span", { className: "myt-stripText" },
          h("div", null, h("strong", null, tf("check.title", { n: fmtNum(problems.length), err: fmtNum(errs), warn: fmtNum(problems.length - errs) }))),
          problems.slice(0, 8).map(function (p, i) {
            return h("div", { key: i }, "· [" + String((p && p.level) || "") + "] " + String((p && p.file) || "") + ": " + String((p && p.message) || ""));
          }),
          h("div", null, tt("check.fullHint"))));
    }

    // ── 概览 tab：project 卡（含「编辑」书稿元信息，原小说设置并入）+ 统计卡
    // + 最近更新 ─────────────────────────────────────────────────────────────
    function OverviewTab(props) {
      var snap = props.snap;
      var reload = props.reload;
      var gotoTab = props.gotoTab;
      var wsPath = props.wsPath;
      var project = snap.project || {};
      // 编辑态：true 时 hero 卡切换为书稿元信息表单（ProjectMetaForm）。
      var _ed = useState(false), editing = _ed[0], setEditing = _ed[1];
      // 分卷规划账源文件直达（0.1.20 写面）：volumes.yml 整文件可编辑。
      var _src = useState(null), srcRel = _src[0], setSrcRel = _src[1];
      var totals = snap.totals || {};
      var byStatus = totals.byStatus || {};
      var _b = useState(false), phaseBusy = _b[0], setPhaseBusy = _b[1];
      var phaseIdx = PHASES.indexOf(project.phase);
      var nextPhase = phaseIdx !== -1 && phaseIdx < PHASES.length - 1 ? PHASES[phaseIdx + 1] : null;
      // 共创模式徽章：快照 mode 缺失（老项目无该键）或越枚举时不显示。
      var modeEntry = null;
      for (var mi = 0; mi < MODES.length; mi++) { if (MODES[mi][0] === project.mode) { modeEntry = MODES[mi]; break; } }
      // 静态体检黄条：仅 found 时拉 check 路由（未初始化没有可查的东西）。
      // 工作区切换与每次 reload 都换新 snap → effect 重跑即重查；请求序号防
      // 过期响应（快速切工作区时在途旧响应不得落进新工作区的黄条）。
      var _ck = useState(null), checkProblems = _ck[0], setCheckProblems = _ck[1];
      var checkSeqRef = useRef(0);
      useEffect(function () {
        if (!snap || !snap.found || !wsPath) { setCheckProblems(null); return; }
        var seq = ++checkSeqRef.current; // 先自增再发请求；早退分支也作废在途旧响应
        apiGet("check", { path: wsPath }).then(function (d) {
          if (seq !== checkSeqRef.current) return; // 过期响应：已有更新的请求在途，丢弃
          setCheckProblems(d && d.ok && Array.isArray(d.problems) ? d.problems : []);
        }).catch(function () {
          if (seq !== checkSeqRef.current) return;
          setCheckProblems(null); // 拉取失败不显示黄条（toast 已由 apiGet 统一提示）
        });
      }, [snap, wsPath]);
      function advancePhase() {
        if (!nextPhase || phaseBusy) return;
        setPhaseBusy(true);
        apiPost("phase", { path: props.wsPath, phase: nextPhase }).then(reload).catch(function () {}).finally(function () { setPhaseBusy(false); });
      }
      var recent = (snap.chapters || []).slice().sort(function (a, b) { return (b.num || 0) - (a.num || 0); }).slice(0, 5);
      var volumes = snap.volumes || [];
      return h("div", { className: "myt-stack" },
        checkProblems && checkProblems.length ? CheckStrip(checkProblems) : null,
        editing
          // 编辑态：hero 卡整体换成元信息表单（保存/取消在表单卡内）。
          ? h(ProjectMetaForm, { snap: snap, wsPath: wsPath, reload: reload, onDone: function () { setEditing(false); } })
          : h("div", { className: "myt-card myt-hero" },
              [
                h("div", { className: "myt-heroMeta", key: "meta" },
                  project.author ? h("span", { className: "myt-muted" }, tf("overview.author", { name: project.author })) : null,
                  project.genre ? h("span", { className: "myt-badge" }, project.genre) : null,
                  project.length ? h("span", { className: "myt-badge" }, project.length) : null,
                  project.language ? h("span", { className: "myt-badge" }, project.language) : null,
                  h("button", { type: "button", className: "myt-btn myt-heroEdit", title: tt("overview.editTip"), "aria-label": tt("overview.editTip"), onClick: function () { setEditing(true); } },
                    ic("IconEditOutlineRegular", 13), tt("overview.edit"))),
                h("h2", { className: "myt-heroTitle", key: "title" }, orDash(project.title)),
                h("div", { className: "myt-heroMeta", key: "phase" },
                  phasePill(project.phase),
                  modeEntry ? [
                    h("span", { className: "myt-muted", key: "modeLabel" }, tt("novel.fMode")),
                    h("span", { className: "myt-badge", key: "modeBadge", title: tt("mode." + modeEntry[1]) }, tt("modeShort." + modeEntry[1])),
                  ] : null,
                  nextPhase ? h("button", { type: "button", className: "myt-btn", disabled: phaseBusy, onClick: advancePhase, title: tf("phase.advanceTitle", { next: tt("phase." + nextPhase) }) }, phaseBusy ? tt("phase.advancing") : tt("phase.advance")) : h("span", { className: "myt-muted" }, project.phase ? tt("phase.final") : null)),
                project.description ? h("p", { className: "myt-heroDesc", key: "desc" }, project.description) : null,
              ]),
        h("div", { className: "myt-statRow" },
          h("div", { className: "myt-card myt-stat" }, h("span", { className: "myt-statNum" }, fmtNum(totals.words)), h("span", { className: "myt-statLabel" }, tt("overview.totalWords"))),
          h("div", { className: "myt-card myt-stat" }, h("span", { className: "myt-statNum" }, fmtNum(totals.chapters)), h("span", { className: "myt-statLabel" }, tt("overview.totalChapters"))),
          h("div", { className: "myt-card myt-stat" },
            h("span", { className: "myt-statNum" }, fmtNum((snap.characters || []).length)),
            h("span", { className: "myt-statLabel" }, tt("overview.characters"))),
          h("div", { className: "myt-card myt-stat" },
            h("span", { className: "myt-statNum" }, fmtNum((snap.foreshadows || []).filter(function (f) { return f.status === "planted" || f.status === "progressing"; }).length)),
            h("span", { className: "myt-statLabel" }, tt("overview.openForeshadows")))),
        h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("overview.statusDist"))),
          h("div", { className: "myt-distBar", "aria-hidden": "true" }, STATUS_FLOW.map(function (s) {
            var n = byStatus[s] || 0;
            return n > 0 ? h("div", { key: s, className: "myt-distSeg", "data-status": s, style: { flexGrow: n } }) : null;
          })),
          h("div", { className: "myt-heroMeta" }, STATUS_FLOW.map(function (s) {
            return h("span", { key: s, className: "myt-muted" }, tt("status." + s) + " " + (byStatus[s] || 0));
          }))),
        volumes.length ? h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("overview.volumes")),
            h("span", { className: "myt-boardCount" }, volumes.length),
            srcEditBtn("volumes.yml", function () { setSrcRel("volumes.yml"); })),
          h("div", { className: "myt-stack" }, volumes.map(function (v, i) {
            return h("div", { key: v.id || i, className: "myt-worldGroup" },
              h("div", { className: "myt-listHead" },
                h("span", { className: "myt-worldName" }, (v.id ? v.id + " · " : "") + orDash(v.title)),
                v.chapters ? h("span", { className: "myt-tag" }, v.chapters) : null),
              v.summary ? h("div", { className: "myt-worldDesc" }, v.summary) : null);
          }))) : null,
        h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("overview.recent"))),
          recent.length
            ? h("div", { className: "myt-recentList" }, recent.map(function (ch) {
                return h("button", { key: ch.file, type: "button", className: "myt-recentRow", onClick: function () { gotoTab("chapters", ch.file); } },
                  statusBadge(ch.status, project.mode),
                  h("span", { className: "myt-chTitle" }, orDash(ch.title)),
                  h("span", { className: "myt-chPath" }, chWhere(ch)),
                  h("span", { className: "myt-wordsCell" }, tf("common.charCount", { n: fmtNum(ch.words) })));
              }))
             : h(Empty, { text: tt("chapters.empty") })),
        srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null);
    }

    // ── 轻量 Markdown 渲染（零依赖）：先整体 HTML 转义再施加 md 变换，杜绝
    // 注入；支持标题/加粗/斜体/删除线/行内码/围栏码/引用/有序无序列表/分隔线/
    // 链接/GFM 管道表格/段落换行。供章纲、世界观条目等 md 阅读位使用，正文
    // 手稿仍走 pre。 ──
    function escapeHtml(s) {
      // 单引号也转义：属性当前虽全双引号，零成本防御纵深。
      return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }
    // 链接 scheme 白名单：仅放行 http/https 绝对地址与无 scheme 的相对路径 /
    // 锚点 / //协议相对；javascript:/data:/vbscript: 等一律拒绝（调用方落纯文本）。
    function isSafeLinkUrl(url) {
      var m = String(url || "").match(/^([a-zA-Z][a-zA-Z0-9+.\-]*):/);
      return !m || /^https?$/i.test(m[1]);
    }
    function inlineMd(s) {
      // 行内码占位保护：先抽出 `code` 区间换成哨兵占位符，加粗/斜体/删除线/
      // 链接不再命中码内文本（否则 `*x*` 会被二次加格式），最后回填。
      // 哨兵用 NUL 控制符 + 固定前缀：正文已过 escapeHtml，不可能出现该序列。
      var codes = [];
      var out = String(s).replace(/`([^`]+)`/g, function (_m, code) {
        codes.push("<code>" + code + "</code>");
        return "\u0000MYTCODE" + (codes.length - 1) + "\u0000";
      })
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/__([^_]+)__/g, "<strong>$1</strong>")
        .replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
        .replace(/~~([^~]+)~~/g, "<del>$1</del>")
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_m, txt, url) {
          if (!isSafeLinkUrl(url)) return _m; // 白名单外：原样落纯文本，不生成 href
          return '<a href="' + url + '" target="_blank" rel="noreferrer">' + txt + "</a>";
        });
      return out.replace(/\u0000MYTCODE(\d+)\u0000/g, function (_m, i) { return codes[Number(i)] || ""; });
    }
    // ── GFM 管道表格辅助：输入行均已过 escapeHtml（反斜杠原样保留），只做
    // 结构识别与切格，单元格文本最终仍走 inlineMd，不自建未转义通道。 ──
    // 分隔行解析：仅由 |、:、-、空白组成，去掉首尾 | 后按 | 切出 ≥1 段、每段
    // :?-{1,}:?（--- / :--- / ---: / :---:）；是分隔行则返回各列对齐标记
    // （'l'|'c'|'r'|''，与表头单元格一一对应），否则 null。
    function tableSepAligns(line) {
      if (!/^[\s:|-]+$/.test(line) || line.indexOf("-") === -1) return null;
      var trimmed = String(line).trim();
      if (trimmed.charAt(0) === "|") trimmed = trimmed.slice(1);
      if (trimmed.charAt(trimmed.length - 1) === "|") trimmed = trimmed.slice(0, -1);
      var segs = trimmed.split("|");
      var aligns = [];
      for (var k = 0; k < segs.length; k++) {
        var seg = segs[k].trim();
        if (!/^:?-{1,}:?$/.test(seg)) return null;
        aligns.push(seg.charAt(0) === ":" && seg.charAt(seg.length - 1) === ":" ? "c"
          : seg.charAt(seg.length - 1) === ":" ? "r"
          : seg.charAt(0) === ":" ? "l" : "");
      }
      return aligns;
    }
    // 表格行切格：转义管道 \| 先换哨兵（NUL 前缀序列，正文不可能出现）再按 |
    // 切，逐格 trim 后回填为字面 |；首尾空单元（外圈竖线）丢弃。
    function splitTableCells(line) {
      var raw = String(line).replace(/\\\|/g, "\u0000MYTPIPE").split("|");
      var cells = [];
      for (var k = 0; k < raw.length; k++) cells.push(raw[k].trim().replace(/\u0000MYTPIPE/g, "|"));
      while (cells.length && cells[0] === "") cells.shift();
      while (cells.length && cells[cells.length - 1] === "") cells.pop();
      return cells;
    }
    // 表格起始：当前行含 |、下一行是分隔行，且表头至少一个非空单元格。
    function isTableStart(lines, i) {
      if (i + 1 >= lines.length || lines[i].indexOf("|") === -1) return false;
      var aligns = tableSepAligns(lines[i + 1]);
      if (!aligns) return false;
      var head = splitTableCells(lines[i]);
      // GFM 规范：表头列数须与分隔行列数相等才认表——否则「含 | 的段落行 +
      // --- 分隔线」会被误吞成表头（数据行列数宽容是另一回事，见 renderMd）。
      if (head.length !== aligns.length || head.length === 0) return false;
      for (var k = 0; k < head.length; k++) { if (head[k] !== "") return true; }
      return false;
    }
    // 对齐落 class（th/td 共用，不用 inline style，深浅色主题只吃令牌）。
    function tableAlignCls(a) {
      if (a === "l") return ' class="myt-ta-l"';
      if (a === "c") return ' class="myt-ta-c"';
      if (a === "r") return ' class="myt-ta-r"';
      return "";
    }
    function renderMd(src) {
      var lines = escapeHtml(src).split(/\r?\n/);
      var html = [];
      var i = 0;
      while (i < lines.length) {
        var line = lines[i];
        if (/^```/.test(line)) {
          var code = [];
          i++;
          while (i < lines.length && !/^```/.test(lines[i])) { code.push(lines[i]); i++; }
          i++; // 吃掉收尾 ```（缺失也吞到尾）
          html.push('<pre class="myt-mdCode"><code>' + code.join("\n") + "</code></pre>");
          continue;
        }
        if (/^\s*$/.test(line)) { i++; continue; }
        var h2 = line.match(/^(#{1,6})\s+(.*)$/);
        if (h2) {
          var lv = h2[1].length;
          html.push('<h' + lv + ' class="myt-mdH">' + inlineMd(h2[2]) + "</h" + lv + ">");
          i++; continue;
        }
        if (/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { html.push('<hr class="myt-mdHr">'); i++; continue; }
        if (/^\s*&gt;\s?/.test(line)) {
          var quote = [];
          while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) { quote.push(inlineMd(lines[i].replace(/^\s*&gt;\s?/, ""))); i++; }
          html.push('<blockquote class="myt-mdQuote">' + quote.join("<br>") + "</blockquote>");
          continue;
        }
        var ul = line.match(/^\s*[-*+]\s+(.*)$/);
        if (ul) {
          var items = [];
          while (i < lines.length) {
            var m1 = lines[i].match(/^\s*[-*+]\s+(.*)$/);
            if (!m1) break;
            items.push("<li>" + inlineMd(m1[1]) + "</li>");
            i++;
          }
          html.push('<ul class="myt-mdList">' + items.join("") + "</ul>");
          continue;
        }
        var ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
        if (ol) {
          var oitems = [];
          while (i < lines.length) {
            var m2 = lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
            if (!m2) break;
            oitems.push("<li>" + inlineMd(m2[1]) + "</li>");
            i++;
          }
          html.push('<ol class="myt-mdList">' + oitems.join("") + "</ol>");
          continue;
        }
        // GFM 管道表格：表头行 + |---|---| 分隔行 + 数据行。数据行逐行吃到
        // 空行 / 不含 | 的行 / 其它块起始（围栏/标题/引用/列表/hr）为止；列数
        // 不齐宽容渲染（缺列补空 td、多列照渲染，对齐按列号取、越界无 class）。
        if (isTableStart(lines, i)) {
          var aligns = tableSepAligns(lines[i + 1]);
          var headCells = splitTableCells(lines[i]);
          i += 2; // 吃掉表头行与分隔行
          var bodyCells = [];
          while (i < lines.length && lines[i].indexOf("|") !== -1 && !/^\s*$/.test(lines[i]) && !/^```|^#{1,6}\s|^\s*&gt;|^\s*[-*+]\s|^\s*\d+[.)]\s|^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])) {
            bodyCells.push(splitTableCells(lines[i]));
            i++;
          }
          var ths = [];
          for (var t = 0; t < headCells.length; t++) ths.push("<th" + tableAlignCls(aligns[t]) + ">" + inlineMd(headCells[t]) + "</th>");
          var trs = [];
          for (t = 0; t < bodyCells.length; t++) {
            var tds = [];
            for (var d = 0; d < Math.max(headCells.length, bodyCells[t].length); d++) {
              tds.push("<td" + tableAlignCls(aligns[d]) + ">" + inlineMd(bodyCells[t][d] || "") + "</td>");
            }
            trs.push("<tr>" + tds.join("") + "</tr>");
          }
          // 宽表由 .myt-mdTableWrap 横向滚动；th/td 对齐全走 myt-ta-* class。
          html.push('<div class="myt-mdTableWrap"><table class="myt-mdTable"><thead><tr>' + ths.join("") + "</tr></thead><tbody>" + trs.join("") + "</tbody></table></div>");
          continue;
        }
        var para = [line];
        i++;
        // 段落兜底遇到表格起始（|a|b| + |---|---|）也要截断：段落后紧跟表格时
        // 表格独立成块，不把管道行并进段落（GitHub 行为）。
        while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^```|^\s*&gt;|^\s*[-*+]\s|^\s*\d+[.)]\s|^#{1,6}\s/.test(lines[i]) && !isTableStart(lines, i)) {
          para.push(lines[i]); i++;
        }
        html.push('<p class="myt-mdP">' + inlineMd(para.join("<br>")) + "</p>");
      }
      // 块间直接相连不补 "\n"：落点容器（.myt-outlineBody / .myt-worldDesc）是
      // white-space:pre-wrap，块间再塞换行会渲染成额外空行 → 双倍间距；
      // 块间距已由 .myt-md* 各自 margin 承担。
      return html.join("");
    }
    function MdView(props) {
      return h("div", {
        className: "myt-md" + (props.className ? " " + props.className : ""),
        dangerouslySetInnerHTML: { __html: renderMd(props.text || "") },
      });
    }

    // ── 系统设置：字号五档（面板整体 zoom，抽屉/弹层 portal 节点同缩放）──────
    var FONT_SCALE_KEY = "maoying.fontScale";
    var FONT_SCALES = [["1", "100%"], ["1.1", "110%"], ["1.2", "120%"], ["1.3", "130%"], ["1.4", "140%"], ["1.5", "150%"]];
    // ── 界面语言（系统设置可选中文/English）：UI_LANG 为模块级当前语言，
    // PageShell 在 lang state 变化时改写它并整树重渲。tt/tf 是唯一取词口：
    // zh 词典的值必须与历史硬编码文案逐字一致（中文界面零回归），en 词典
    // 不留中文；词典缺键回落 key 本身（便于渐进迁移，一眼看出漏网串）。 ──
    var LANG_KEY = "maoying.lang";
    var UI_LANGS = [["zh", "中文"], ["en", "English"]];
    var UI_LANG = "zh";
    var I18N = {
      zh: {
        "shell.title": "毛颖创作台", "header.subtitle": "网文项目可视化与状态流转 · 正文/章纲可编辑保存",
        "header.curVerTitle": "当前版本", "header.upgradeTip": "当前 {cur}，点击打开新版发布页", "header.newVersion": "有新版 {ver} ↗",
        "header.upgradeBtn": "一键升级", "header.upgrading": "安装中…", "header.upgraded": "已安装，待重启",
        "header.upgradeTitle": "用 pnpm 安装 npm 最新版（最长约 3 分钟），装完需重启 DeepSeek 生效",
        "header.upgradedTitle": "已安装新版，重启 DeepSeek 后生效",
        "header.checkUpdate": "检测更新", "header.checkingUpdate": "检测中…",
        "toast.selfUpdate.ok": "已安装 {ver}，重启 DeepSeek 后生效",
        "toast.selfUpdate.upToDate": "已是最新版（{ver}）",
        "toast.selfUpdate.globalOk": "全局 maoying CLI {from} → {to}", "toast.selfUpdate.globalFail": "全局 CLI 更新失败：{error}",
        "toast.selfUpdate.devLink": "开发目录安装，请 git pull 更新", "toast.selfUpdate.pnpmMissing": "未找到 pnpm，请手动安装",
        "toast.selfUpdate.found": "发现新版 {ver}", "toast.selfUpdate.checkFail": "检测失败：{msg}",
        "header.workspace": "工作区", "header.wsAria": "选择工作区", "header.noNovel": "（无 novel）", "header.untitled": "未命名",
        "header.settings": "系统设置", "header.refresh": "重新拉取", "header.closeAria": "关闭创作台", "header.closeTitle": "关闭",
        "tabs.aria": "创作台分区",
        "tabs.overview": "概览", "tabs.chapters": "章节", "tabs.characters": "角色", "tabs.foreshadows": "伏笔", "tabs.relations": "关系图",
        "tabs.timeline": "时间线", "tabs.world": "设定", "tabs.style": "写作风格", "tabs.index": "索引板",
        "style.note": "写手 / 大纲师 / 审校以此为准；改完即生效",
        "style.editTip": "编辑写作风格基准（novel/style.md）",
        "style.empty": "novel/style.md 还没有创建。写手/大纲师/审校读取风格基准时将拿不到本文；可先用插件内置的通用网文默认基线创建，再按本书题材修改。",
        "style.createFromTpl": "用默认基线创建",
        "style.loadFailed": "写作风格读取失败：{msg}",
        "shell.wsListFailed": "工作区列表拉取失败：{msg}", "shell.stateFailed": "快照拉取失败：{msg}",
        "guide.noWsTitle": "还没有可用的小说工作区", "guide.noWsDesc": "任一工作区根目录下出现 novel/project.yml 即自动入选；先用命令初始化目录骨架：",
        "guide.notInitTitle": "该工作区尚未初始化小说项目", "guide.notInitDesc": "工作区根目录下没有 novel/project.yml。在该工作区根目录执行：",
        "guide.defaultTitle": "该工作区还没有小说项目", "guide.defaultDesc": "在下面给出的命令里初始化目录骨架（或把已有 novel 目录放进工作区根），然后刷新本面板。",
        "guide.copied": "已复制 maoying init", "guide.copyFailed": "复制失败，请手动选择命令文本", "guide.copying": "复制中…", "guide.copyCmd": "复制命令",
        "common.retry": "重试", "common.empty": "暂无数据", "common.uncategorized": "未分类", "common.charCount": "{n} 字",
        "common.closeTip": "关闭提示", "common.unknownErr": "未知错误", "common.priorityTitle": "优先级：{pri}", "common.priorityAria": "优先级{pri}",
        "common.dirtyExit": "有未保存的修改，离开将丢失。确定要放弃吗？",
        "common.chapterNum": "第 {n} 章", "pri.high": "高", "pri.normal": "中", "pri.low": "低",
        "toast.prefix": "毛颖创作台：{msg}", "toast.success": "操作成功", "toast.indexRebuilt": "索引已重建（{n} 章）",
        "toast.chapterStatus": "章节状态已更新", "toast.chapterCreated": "已从章纲建章「{title}」（待写）", "toast.foreshadowStatus": "伏笔状态已更新", "toast.phaseAdvanced": "阶段已推进到「{phase}」",
        "toast.styleSaved": "写作风格已保存", "toast.chapterSaved": "章节正文已保存", "toast.outlineSaved": "章纲已保存",
        "src.modalAria": "源文件编辑", "src.closeAria": "关闭源文件编辑",
        "src.editSource": "编辑源文件", "src.editSourceTip": "编辑源文件：{rel}",
        "src.deleteFile": "删除文件", "src.deleteTip": "删除文件：{rel}",
        "src.loading": "源文件加载中…", "src.loadFailed": "源文件读取失败：{msg}",
        "src.editHint": "直接编辑文件全文；保存时做结构校验（账本 yml 须解析为条目数组、md 实体卡须带 frontmatter 围栏），语义问题交给保存后的静态体检。",
        "edit.conflict409": "保存冲突：文件在编辑期间被外部修改（{msg}）。草稿已保留，请选择处理方式。",
        "edit.conflictDrop": "载入磁盘版（放弃草稿）", "edit.conflictKeep": "基于最新版重改",
        "src.slugLabel": "文件名 slug", "src.slugPh": "如 lin-waner（小写字母/数字与 -）", "src.slugInvalid": "slug 只接受小写字母/数字与 -，且以字母或数字开头",
        "src.createHint": "内容已按模板预填，可修改后再创建。", "src.create": "创建", "src.creating": "创建中…",
        "src.confirmTitle": "确认删除", "src.confirmText": "即将删除 {rel}。此操作不可逆——后悔靠 git 回滚；删除后静态体检会把指向它的悬空引用（伏笔/时间线/关系等）标为问题。",
        "src.confirmDelete": "确认删除", "src.deleting": "删除中…",
        "toast.fileSaved": "已保存 {rel}", "toast.fileCreated": "已创建 {rel}", "toast.fileDeleted": "已删除 {rel}",
        "reader.createOutline": "新建章纲", "reader.deleteChapter": "删除章节",
        "outline.deleteBtn": "删除章纲",
        "char.createBtn": "新建角色", "world.createBtn": "新建设定", "world.createScienceBtn": "新建科学设定",
        "api.notJson": "响应不是 JSON（HTTP {code}）", "api.timeout": "请求超时（{s} 秒）",
        "status.pending": "待写", "status.writing": "写作中", "status.review": "审校中", "status.accepted": "已定稿", "status.rawSuffix": "（{raw}）",
        "stage.pending": "等开写", "stage.writing": "写作中", "stage.review": "等审校报告", "stage.accepted": "已定稿", "stage.awaitAuthor": "等作者交稿",
        "phase.idea": "立意", "phase.setting": "设定", "phase.outline": "大纲", "phase.writing": "写作", "phase.review": "审校",
        "phase.consistency": "一致性", "phase.export": "导出", "phase.unset": "未设阶段",
        "phase.advanceTitle": "推进到「{next}」", "phase.advance": "推进阶段", "phase.advancing": "推进中…", "phase.final": "已是最终阶段",
        "foreshadow.planted": "埋设", "foreshadow.progressing": "推进中", "foreshadow.resolved": "已回收", "foreshadow.abandoned": "已弃用",
        "foreshadow.advance": "推进", "foreshadow.resolve": "回收", "foreshadow.abandon": "弃用", "foreshadow.advancing": "推进中…",
        "foreshadow.plantedUnmarked": "埋设章未标", "foreshadow.resolvedAt": "回收于 {ch}", "foreshadow.priorityLabel": "优先级 {pri}",
        "foreshadow.backfill": "回填", "foreshadow.backfillTip": "从作者正文回填", "foreshadow.missingStatus": "缺 status",
        "foreshadow.noIdTip": "该条目缺 id，无法写状态",
        "foreshadow.noStatusTip": "该条目缺 status 行，服务端会拒绝流转（409）；请先在 foreshadows.yml 补上 status",
        "foreshadow.empty": "foreshadows.yml 还没有伏笔条目", "foreshadow.colEmpty": "空",
        "clue.clue": "线索", "clue.redHerring": "红鲱鱼", "clue.inference": "推理", "clue.question": "疑问",
        "sci.known": "已确证", "sci.extrapolation": "推演", "sci.hypothesis": "假说", "world.unlabeled": "未标级",
        "warnings.title": "部分文件解析异常（已跳过）：",
        "check.title": "静态体检：{n} 项（错误 {err} / 警告 {warn}）", "check.fullHint": "全量结果请在终端运行 maoying check 查看",
        "index.title": "索引板（clue-board / memories）", "index.rebuild": "重建索引", "index.rebuilding": "重建中…",
        "index.rebuildTip": "按 CLI index 同一逻辑重建 index.yml", "index.clueBoard": "线索板", "index.clueEmpty": "clue-board.yml 还没有条目",
        "index.memBoard": "记忆板", "index.memEmpty": "memories.yml 还没有条目", "index.promise": "承诺线",
        "timeline.empty": "timeline.yml 还没有时间线条目", "timeline.importance": "重要度 {n}", "timeline.linkedChapter": "关联章节：{ch}",
        "world.title": "世界观条目", "world.empty": "world/ 目录还没有设定条目", "world.science": "科学设定",
        "world.scienceEmpty": "science/ 目录还没有科学设定", "world.research": "资料检索", "world.ref": "参考 {n}：{r}",
        "world.researchEmpty": "research/ 目录还没有考据资料", "world.subTabsAria": "设定分区", "world.catTabsAria": "世界观分类",
        "relations.title": "角色关系图", "relations.counts": "{n} 节点 · {m} 关系",
        "relations.help": "拖节点固定位置 · 滚轮或 ＋/－ 按钮缩放 · 双击复位 · 悬停边看关系描述 · 右上角按钮全屏",
        "relations.unlinkedTitle": "未入图角色（无关系边）", "relations.noData": "没有角色或关系数据，无法绘图",
        "relations.edgeTipPrefix": "{type}：", "relations.noDesc": "（无描述）",
        "relations.zoomIn": "放大", "relations.zoomOut": "缩小", "relations.fs": "全屏", "relations.exitFs": "退出全屏",
        "char.empty": "characters/ 目录还没有角色卡",
        "role.protagonist": "主角", "role.antagonist": "反派", "role.supporting": "配角", "role.minor": "龙套",
        "char.field.age": "年龄", "char.field.gender": "性别", "char.field.appearance": "外貌", "char.field.personality": "性格",
        "char.field.background": "背景", "char.field.motivation": "动机", "char.field.arc": "成长弧", "char.field.psychology": "心理曲线",
        "char.years": "{n} 岁", "char.linePersonality": "性格 ", "char.lineMotivation": "动机 ",
        "char.modalAria": "角色详情", "char.closeAria": "关闭角色卡", "char.markers": "标记", "char.file": "文件",
        "overview.author": "作者：{name}", "overview.totalWords": "总字数（CJK）", "overview.totalChapters": "章节总数",
        "overview.characters": "角色数", "overview.openForeshadows": "未回收伏笔", "overview.statusDist": "章节状态分布", "overview.recent": "最近章节",
        "overview.volumes": "分卷规划",
        "overview.edit": "编辑", "overview.editTip": "编辑书稿元信息",
        "chapters.empty": "chapters/ 目录还没有章节文件", "chapters.writeQueue": "按单写作", "chapters.rowTip": "点击打开该章",
        "chapters.outlineWords": "章纲 {n} 字", "chapters.all": "全部", "chapters.thVolume": "卷 · 章", "chapters.thTitle": "标题",
        "chapters.thStatus": "状态", "chapters.thWords": "字数", "chapters.thSummary": "梗概", "chapters.rowReadTip": "点击阅读正文",
        "chapters.emptyFiltered": "该状态下没有章节",
        "chapters.outlineRowTip": "点击查看章纲全文", "chapters.noChapter": "未建章", "chapters.createBtn": "建章", "chapters.creating": "建章中…",
        "chapters.createTip": "在 chapters/ 下按章纲建一章（status=pending，正文待写）",
        "chapters.emptyWithOutlines": "chapters/ 目录还没有章节文件；下方「按单写作」已列出未建章章纲",
        "reader.back": "返回", "reader.backTip": "返回章节列表", "reader.copyPath": "复制路径", "reader.copyPathTip": "复制章节文件路径",
        "reader.edit": "编辑", "reader.editTip": "编辑章节正文（frontmatter 保留不动）",
        "reader.save": "保存", "reader.titlePlaceholder": "章节标题（可改）", "reader.bodyEditHint": "直接编辑正文：改动约 30 秒自动保存；回车换行自动加段首两个全角空格缩进。frontmatter（--- 围栏）保留不动；文件被外部改过时保存会被拒绝并给出处理出口。", "reader.autoSaved": "已自动保存（{time}）", "reader.wordsNoPunct": "不含标点 {n} 字", "reader.wordsWithPunct": "含标点 {n} 字", "reader.fontSmaller": "缩小字号", "reader.fontLarger": "放大字号", "reader.font": "字体", "reader.fontDefault": "系统默认", "reader.readMode": "阅读模式", "reader.editFullscreen": "全屏编辑", "reader.editExitFullscreen": "退出全屏",
        "outline.editTip": "编辑章纲", "outline.editHint": "直接编辑章纲全文；编辑期间文件被外部改过时保存会被拒绝，并放回磁盘最新内容。",
        "reader.copied": "已复制章节文件路径", "reader.copyFailed": "复制失败，请手动选择路径文本", "reader.loadFailed": "正文读取失败：{msg}",
        "reader.noOutline": "暂无章纲", "reader.emptyBody": "（空章节）", "reader.finalState": "已定稿（终态）", "reader.statusFlow": "状态流转：",
        "reader.flowing": "流转中…", "reader.advanceTo": "推进到「{next}」",
        "outline.title": "章纲对照", "outline.empty": "（章纲为空）", "outline.collapseTip": "收起章纲", "outline.expandTip": "展开章纲",
        "outline.modalAria": "章纲全文", "outline.closeAria": "关闭章纲", "outline.loading": "章纲加载中…", "outline.loadFailed": "章纲读取失败：{msg}",
        "novel.metaTitle": "书稿元信息", "novel.metaNote": "对应 novel/project.yml · 行尾注释会原样保留",
        "novel.fTitle": "书名", "novel.titlePh": "如：长夜余火", "novel.fAuthor": "作者", "novel.authorPh": "笔名",
        "novel.fGenre": "题材", "novel.genrePh": "如：东方玄幻 / 都市异能 / 历史架空", "novel.fLength": "预期篇幅",
        "novel.lengthPh": "如：约100万字 / 300章", "novel.fLanguage": "正文语言", "novel.fPhase": "工作流阶段", "novel.fMode": "共创模式",
        "novel.fDesc": "一句话简介", "novel.descPh": "写封面文案时可直接引用", "novel.titleRequired": "书名不能为空",
        "mode.aiDraft": "AI 代笔（AI 写正文）", "mode.coWrite": "逐章共创（按章指派谁写）", "mode.authorDraft": "作者亲笔（AI 只备料审稿）",
        "modeShort.aiDraft": "AI 代笔", "modeShort.coWrite": "逐章共创", "modeShort.authorDraft": "作者亲笔",
        "novel.saving": "保存中…", "novel.save": "保存设置", "novel.cancel": "取消",
        "settings.title": "系统设置", "settings.closeAria": "关闭设置", "settings.language": "语言",
        "settings.openMode": "打开方式", "settings.modeSplit": "分栏", "settings.modeMiddle": "中间栏", "settings.modeSidebar": "右侧栏",
        "settings.openModeHint": "创作台与文章页各自的落位：分栏=创作台中间栏 + 文章页右侧栏；中间栏=两者都在中间栏；右侧栏=两者都在右侧栏。切换对下一次打开生效。",
        "settings.openModeUnsupported": "当前宿主版本不带右侧栏，右栏形态不可用。",
        "readerTab.snapFailed": "文章页快照拉取失败，请重试。",
        "settings.languageHint": "界面文字随语言选项切换，立即生效并记忆。", "settings.fontScale": "字号",
        "settings.fontScaleHint": "按当前字号的百分比缩放整个创作台，立即生效并记忆。",
        "errBoundary.title": "该分区渲染出错", "errBoundary.summary": "错误摘要：{msg}",
        "dim.cognitiveFrame": "认知框架", "dim.emotionalAnchor": "情感锚点", "dim.worldTexture": "世界质感",
        "dim.suspense": "悬念", "dim.interpersonalTension": "人际张力",
      },
      en: {
        "shell.title": "Maoying Studio", "header.subtitle": "Web-novel project dashboard & status flow · chapter text & outlines editable",
        "header.curVerTitle": "Current version", "header.upgradeTip": "Current {cur} — click to open the release page", "header.newVersion": "New version {ver} ↗",
        "header.upgradeBtn": "Upgrade now", "header.upgrading": "Installing…", "header.upgraded": "Installed — restart pending",
        "header.upgradeTitle": "Install the latest npm release with pnpm (up to ~3 min); takes effect after restarting DeepSeek",
        "header.upgradedTitle": "New version installed — takes effect after restarting DeepSeek",
        "header.checkUpdate": "Check updates", "header.checkingUpdate": "Checking…",
        "toast.selfUpdate.ok": "Installed {ver} — takes effect after restarting DeepSeek",
        "toast.selfUpdate.upToDate": "Already up to date ({ver})",
        "toast.selfUpdate.globalOk": "Global maoying CLI {from} → {to}", "toast.selfUpdate.globalFail": "Global CLI update failed: {error}",
        "toast.selfUpdate.devLink": "Installed from a dev directory — update with git pull", "toast.selfUpdate.pnpmMissing": "pnpm not found — install it manually",
        "toast.selfUpdate.found": "New version {ver} found", "toast.selfUpdate.checkFail": "Check failed: {msg}",
        "header.workspace": "Workspace", "header.wsAria": "Select workspace", "header.noNovel": "(no novel)", "header.untitled": "Untitled",
        "header.settings": "Settings", "header.refresh": "Refresh", "header.closeAria": "Close Maoying Studio", "header.closeTitle": "Close",
        "tabs.aria": "Studio sections",
        "tabs.overview": "Overview", "tabs.chapters": "Chapters", "tabs.characters": "Characters", "tabs.foreshadows": "Foreshadowing", "tabs.relations": "Relations",
        "tabs.timeline": "Timeline", "tabs.world": "Worldbuilding", "tabs.style": "Style", "tabs.index": "Index Board",
        "style.note": "Writer / outliner / reviewer all follow this baseline; changes take effect immediately",
        "style.editTip": "Edit the style baseline (novel/style.md)",
        "style.empty": "novel/style.md does not exist yet — the writer / outliner / reviewer will find no style baseline. Create it from the plugin's default web-novel baseline, then adapt it to this book.",
        "style.createFromTpl": "Create from default baseline",
        "style.loadFailed": "Failed to load the style baseline: {msg}",
        "shell.wsListFailed": "Failed to load workspace list: {msg}", "shell.stateFailed": "Failed to load snapshot: {msg}",
        "guide.noWsTitle": "No novel workspace available yet", "guide.noWsDesc": "A workspace is picked up automatically once novel/project.yml exists at its root; initialize the directory scaffold with this command first:",
        "guide.notInitTitle": "No novel project in this workspace yet", "guide.notInitDesc": "novel/project.yml is missing at the workspace root. Run this at the workspace root:",
        "guide.defaultTitle": "No novel project in this workspace yet", "guide.defaultDesc": "Initialize the directory scaffold with the command below (or drop an existing novel/ directory into the workspace root), then refresh this panel.",
        "guide.copied": "Copied maoying init", "guide.copyFailed": "Copy failed — select the command text manually", "guide.copying": "Copying…", "guide.copyCmd": "Copy command",
        "common.retry": "Retry", "common.empty": "No data", "common.uncategorized": "Uncategorized", "common.charCount": "{n} chars",
        "common.closeTip": "Dismiss notification", "common.unknownErr": "Unknown error", "common.priorityTitle": "Priority: {pri}", "common.priorityAria": "Priority {pri}",
        "common.dirtyExit": "You have unsaved changes that will be lost. Discard them?",
        "common.chapterNum": "Ch. {n}", "pri.high": "High", "pri.normal": "Normal", "pri.low": "Low",
        "toast.prefix": "Maoying Studio: {msg}", "toast.success": "Success", "toast.indexRebuilt": "Index rebuilt ({n} chapters)",
        "toast.chapterStatus": "Chapter status updated", "toast.chapterCreated": "Created chapter \"{title}\" from the outline (pending)", "toast.foreshadowStatus": "Foreshadowing status updated", "toast.phaseAdvanced": "Phase advanced to {phase}",
        "toast.styleSaved": "Style baseline saved", "toast.chapterSaved": "Chapter text saved", "toast.outlineSaved": "Outline saved",
        "src.modalAria": "Source file editor", "src.closeAria": "Close source editor",
        "src.editSource": "Edit source file", "src.editSourceTip": "Edit source file: {rel}",
        "src.deleteFile": "Delete file", "src.deleteTip": "Delete file: {rel}",
        "src.loading": "Loading source file…", "src.loadFailed": "Failed to load source file: {msg}",
        "src.editHint": "Edit the whole file; saving runs structural validation (ledger yml must parse as an entry array, md entity cards must carry frontmatter fences) — semantics are left to the static check after saving.",
        "edit.conflict409": "Save conflict: the file was changed externally while editing ({msg}). Your draft is kept — choose how to proceed.",
        "edit.conflictDrop": "Load disk version (discard draft)", "edit.conflictKeep": "Rebase onto latest",
        "src.slugLabel": "File slug", "src.slugPh": "e.g. lin-waner (lowercase letters/digits and -)", "src.slugInvalid": "Slug accepts lowercase letters/digits and - only, starting with a letter or digit",
        "src.createHint": "Pre-filled from the template — adjust it, then create.", "src.create": "Create", "src.creating": "Creating…",
        "src.confirmTitle": "Confirm delete", "src.confirmText": "About to delete {rel}. This is irreversible — recovery is via git rollback; afterwards the static check will flag dangling references to it (foreshadows / timeline / relations etc.).",
        "src.confirmDelete": "Delete", "src.deleting": "Deleting…",
        "toast.fileSaved": "Saved {rel}", "toast.fileCreated": "Created {rel}", "toast.fileDeleted": "Deleted {rel}",
        "reader.createOutline": "Create outline", "reader.deleteChapter": "Delete chapter",
        "outline.deleteBtn": "Delete outline",
        "char.createBtn": "New character", "world.createBtn": "New world entry", "world.createScienceBtn": "New science entry",
        "api.notJson": "Response is not JSON (HTTP {code})", "api.timeout": "Request timed out ({s} s)",
        "status.pending": "Pending", "status.writing": "Writing", "status.review": "Review", "status.accepted": "Accepted", "status.rawSuffix": "({raw})",
        "stage.pending": "Awaiting draft", "stage.writing": "Writing", "stage.review": "Awaiting review report", "stage.accepted": "Accepted", "stage.awaitAuthor": "Awaiting author's manuscript",
        "phase.idea": "Idea", "phase.setting": "Setting", "phase.outline": "Outline", "phase.writing": "Writing", "phase.review": "Review",
        "phase.consistency": "Consistency", "phase.export": "Export", "phase.unset": "No phase",
        "phase.advanceTitle": "Advance to {next}", "phase.advance": "Advance phase", "phase.advancing": "Advancing…", "phase.final": "Final phase",
        "foreshadow.planted": "Planted", "foreshadow.progressing": "In Progress", "foreshadow.resolved": "Resolved", "foreshadow.abandoned": "Abandoned",
        "foreshadow.advance": "Advance", "foreshadow.resolve": "Resolve", "foreshadow.abandon": "Abandon", "foreshadow.advancing": "Advancing…",
        "foreshadow.plantedUnmarked": "Planting chapter unmarked", "foreshadow.resolvedAt": "Resolved in {ch}", "foreshadow.priorityLabel": "Priority {pri}",
        "foreshadow.backfill": "Backfill", "foreshadow.backfillTip": "Backfilled from the author's manuscript", "foreshadow.missingStatus": "missing status",
        "foreshadow.noIdTip": "This entry has no id — its status cannot be written",
        "foreshadow.noStatusTip": "This entry has no status line, the server will reject the transition (409); add a status in foreshadows.yml first",
        "foreshadow.empty": "No entries in foreshadows.yml yet", "foreshadow.colEmpty": "Empty",
        "clue.clue": "Clue", "clue.redHerring": "Red herring", "clue.inference": "Inference", "clue.question": "Question",
        "sci.known": "Confirmed", "sci.extrapolation": "Extrapolation", "sci.hypothesis": "Hypothesis", "world.unlabeled": "Unrated",
        "warnings.title": "Some files failed to parse (skipped):",
        "check.title": "Static check: {n} issue(s) ({err} errors / {warn} warnings)", "check.fullHint": "Run maoying check in a terminal for the full report",
        "index.title": "Index Board (clue-board / memories)", "index.rebuild": "Rebuild index", "index.rebuilding": "Rebuilding…",
        "index.rebuildTip": "Rebuild index.yml with the same logic as the CLI index command", "index.clueBoard": "Clue board", "index.clueEmpty": "No entries in clue-board.yml yet",
        "index.memBoard": "Memory board", "index.memEmpty": "No entries in memories.yml yet", "index.promise": "Promise thread",
        "timeline.empty": "No entries in timeline.yml yet", "timeline.importance": "Importance {n}", "timeline.linkedChapter": "Related chapter: {ch}",
        "world.title": "Worldbuilding entries", "world.empty": "No worldbuilding entries in world/ yet", "world.science": "Science settings",
        "world.scienceEmpty": "No science entries in science/ yet", "world.research": "Research", "world.ref": "Ref {n}: {r}",
        "world.researchEmpty": "No research notes in research/ yet", "world.subTabsAria": "Worldbuilding sections", "world.catTabsAria": "Worldbuilding categories",
        "relations.title": "Character relations", "relations.counts": "{n} nodes · {m} relations",
        "relations.help": "Drag a node to pin it · scroll or the ＋/－ buttons to zoom · double-click to reset · hover an edge for its description · top-right button for full screen",
        "relations.unlinkedTitle": "Unlinked characters (no relation edges)", "relations.noData": "No character or relation data to draw",
        "relations.edgeTipPrefix": "{type}: ", "relations.noDesc": "(no description)",
        "relations.zoomIn": "Zoom in", "relations.zoomOut": "Zoom out", "relations.fs": "Full screen", "relations.exitFs": "Exit full screen",
        "char.empty": "No character cards in characters/ yet",
        "role.protagonist": "Protagonist", "role.antagonist": "Antagonist", "role.supporting": "Supporting", "role.minor": "Minor",
        "char.field.age": "Age", "char.field.gender": "Gender", "char.field.appearance": "Appearance", "char.field.personality": "Personality",
        "char.field.background": "Background", "char.field.motivation": "Motivation", "char.field.arc": "Character arc", "char.field.psychology": "Psychology",
        "char.years": "Age {n}", "char.linePersonality": "Personality ", "char.lineMotivation": "Motivation ",
        "char.modalAria": "Character details", "char.closeAria": "Close character card", "char.markers": "Tags", "char.file": "File",
        "overview.author": "Author: {name}", "overview.totalWords": "Total characters (CJK)", "overview.totalChapters": "Chapters",
        "overview.characters": "Characters", "overview.openForeshadows": "Unresolved foreshadowing", "overview.statusDist": "Chapter status breakdown", "overview.recent": "Recent chapters",
        "overview.volumes": "Volume plan",
        "overview.edit": "Edit", "overview.editTip": "Edit manuscript metadata",
        "chapters.empty": "No chapter files in chapters/ yet", "chapters.writeQueue": "Writing Queue", "chapters.rowTip": "Click to open this chapter",
        "chapters.outlineWords": "Outline {n} chars", "chapters.all": "All", "chapters.thVolume": "Vol · Ch", "chapters.thTitle": "Title",
        "chapters.thStatus": "Status", "chapters.thWords": "Words", "chapters.thSummary": "Summary", "chapters.rowReadTip": "Click to read",
        "chapters.emptyFiltered": "No chapters with this status",
        "chapters.outlineRowTip": "Click to view the full outline", "chapters.noChapter": "No chapter", "chapters.createBtn": "Create", "chapters.creating": "Creating…",
        "chapters.createTip": "Create a pending chapter in chapters/ from this outline (body to be written)",
        "chapters.emptyWithOutlines": "No chapter files in chapters/ yet — the Writing Queue below lists outlines without chapters",
        "reader.back": "Back", "reader.backTip": "Back to chapter list", "reader.copyPath": "Copy path", "reader.copyPathTip": "Copy chapter file path",
        "reader.edit": "Edit", "reader.editTip": "Edit the chapter text (frontmatter is preserved)",
        "reader.save": "Save", "reader.titlePlaceholder": "Chapter title (editable)", "reader.bodyEditHint": "Edit the chapter text directly: changes auto-save after ~30s; Enter starts a new paragraph indented with two full-width spaces. The frontmatter (--- fence) is preserved; if the file was changed externally, saving is rejected with recovery options.", "reader.autoSaved": "Auto-saved ({time})", "reader.wordsNoPunct": "{n} chars (no punct.)", "reader.wordsWithPunct": "{n} chars (incl. punct.)", "reader.fontSmaller": "Smaller text", "reader.fontLarger": "Larger text", "reader.font": "Font", "reader.fontDefault": "System default", "reader.readMode": "Read mode", "reader.editFullscreen": "Fullscreen editing", "reader.editExitFullscreen": "Exit fullscreen",
        "outline.editTip": "Edit outline", "outline.editHint": "Edit the outline text directly; if the file was changed externally while editing, saving is rejected and the latest content is restored.",
        "reader.copied": "Copied chapter file path", "reader.copyFailed": "Copy failed — select the path text manually", "reader.loadFailed": "Failed to load chapter text: {msg}",
        "reader.noOutline": "No chapter outline", "reader.emptyBody": "(empty chapter)", "reader.finalState": "Accepted (final)", "reader.statusFlow": "Status:",
        "reader.flowing": "Transitioning…", "reader.advanceTo": "Advance to {next}",
        "outline.title": "Outline", "outline.empty": "(outline is empty)", "outline.collapseTip": "Collapse outline", "outline.expandTip": "Expand outline",
        "outline.modalAria": "Chapter outline", "outline.closeAria": "Close outline", "outline.loading": "Loading outline…", "outline.loadFailed": "Failed to load outline: {msg}",
        "novel.metaTitle": "Manuscript metadata", "novel.metaNote": "Maps to novel/project.yml · trailing comments are preserved",
        "novel.fTitle": "Title", "novel.titlePh": "e.g. The Long Night", "novel.fAuthor": "Author", "novel.authorPh": "Pen name",
        "novel.fGenre": "Genre", "novel.genrePh": "e.g. Eastern fantasy / Urban powers / Alternate history", "novel.fLength": "Planned length",
        "novel.lengthPh": "e.g. ~1M characters / 300 chapters", "novel.fLanguage": "Text language", "novel.fPhase": "Workflow phase", "novel.fMode": "Co-writing mode",
        "novel.fDesc": "One-line synopsis", "novel.descPh": "Can be quoted directly in cover copy", "novel.titleRequired": "Title is required",
        "mode.aiDraft": "AI ghostwriting (AI drafts the prose)", "mode.coWrite": "Chapter-by-chapter co-writing (assign a writer per chapter)", "mode.authorDraft": "Author writes (AI only preps and reviews)",
        "modeShort.aiDraft": "AI draft", "modeShort.coWrite": "Co-write", "modeShort.authorDraft": "Author writes",
        "novel.saving": "Saving…", "novel.save": "Save", "novel.cancel": "Cancel",
        "settings.title": "Settings", "settings.closeAria": "Close settings", "settings.language": "Language",
        "settings.openMode": "Open in", "settings.modeSplit": "Split", "settings.modeMiddle": "Center", "settings.modeSidebar": "Sidebar",
        "settings.openModeHint": "Where the studio and the article editor open: Split = studio in the center column + article in the right sidebar; Center = both in the center column; Sidebar = both in the right sidebar. Applies to the next open.",
        "settings.openModeUnsupported": "This host has no right sidebar; sidebar modes are unavailable.",
        "readerTab.snapFailed": "Failed to load the article snapshot; please retry.",
        "settings.languageHint": "UI text follows the language option; it applies immediately and is remembered.", "settings.fontScale": "Font size",
        "settings.fontScaleHint": "Scales the whole studio as a percentage of the current font size; applies immediately and is remembered.",
        "errBoundary.title": "This section failed to render", "errBoundary.summary": "Error summary: {msg}",
        "dim.cognitiveFrame": "Cognitive Frame", "dim.emotionalAnchor": "Emotional Anchor", "dim.worldTexture": "World Texture",
        "dim.suspense": "Suspense", "dim.interpersonalTension": "Interpersonal Tension",
      },
    };
    function tt(key) {
      var d = I18N[UI_LANG] || I18N.zh;
      var v = d[key];
      if (v === undefined) v = I18N.zh[key];
      return v === undefined ? key : v;
    }
    function tf(key, vars) {
      var s = tt(key);
      if (vars) for (var k in vars) s = s.split("{" + k + "}").join(String(vars[k]));
      return s;
    }
    function SettingsModal(props) {
      var scale = props.scale;
      var onPick = props.onPick;
      var lang = props.lang;
      var onPickLang = props.onPickLang;
      var mode = props.mode;
      var onPickMode = props.onPickMode;
      var sbProbe = typeof props.sbProbe === "function" ? props.sbProbe : function () { return !!props.sbReady; };
      var onClose = props.onClose;
      return h(MaskPortal, {
        className: "myt-settingsMask",
        onMouseDown: function (e) { if (e.target === e.currentTarget) onClose(); },
      },
        h("div", { className: "myt-settings", role: "dialog", "aria-modal": "true", "aria-label": tt("settings.title") },
          h("div", { className: "myt-settingsHead" },
            h("h3", { className: "myt-settingsTitle" }, tt("settings.title")),
            h("button", { type: "button", className: "myt-closeBtn", "aria-label": tt("settings.closeAria"), onClick: onClose }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×"))),
          h("div", { className: "myt-settingsBody" },
            h("div", { className: "myt-settingsLabel" }, tt("settings.language")),
            h("div", { className: "myt-setRow" }, UI_LANGS.map(function (o) {
              return h("button", {
                key: o[0], type: "button", className: "myt-setOpt", "data-active": lang === o[0] ? "true" : undefined,
                onClick: function () { onPickLang(o[0]); },
              }, o[1]);
            })),
            h("div", { className: "myt-settingsHint" }, tt("settings.languageHint")),
            h("div", { className: "myt-settingsLabel" }, tt("settings.fontScale")),
            h("div", { className: "myt-setRow" }, FONT_SCALES.map(function (o) {
              return h("button", {
                key: o[0], type: "button", className: "myt-setOpt", "data-active": scale === o[0] ? "true" : undefined,
                onClick: function () { onPick(o[0]); },
              }, o[1]);
            })),
            h("div", { className: "myt-settingsHint" }, tt("settings.fontScaleHint")),
            // 打开形态三选一：宿主缺右侧栏服务时右栏两项置灰（title 说明原因）。
            h("div", { className: "myt-settingsLabel" }, tt("settings.openMode")),
            h("div", { className: "myt-setRow" }, OPEN_MODES.map(function (o) {
              var locked = !sbProbe() && o[0] !== "middle"; // 弹层每次开/渲染都现探，服务晚到自动解锁
              return h("button", {
                key: o[0], type: "button", className: "myt-setOpt", disabled: locked,
                "data-active": mode === o[0] ? "true" : undefined,
                title: locked ? tt("settings.openModeUnsupported") : undefined,
                onClick: function () { onPickMode(o[0]); },
              }, tt(o[1]));
            })),
            h("div", { className: "myt-settingsHint" }, tt("settings.openModeHint")))));
    }

    // ── 章节阅读页（整页视图，替代右侧抽屉）：返回按钮 + 章纲对照 + 正文 +
    // 五维 + 状态流转。原抽屉是 position:fixed 侧弹层，在桌面端会被侧边栏
    // 遮挡；整页视图天然在面板文档流内，无遮挡问题。0.1.19 起正文/章纲可在
    // 本页编辑保存；0.1.22 起正文改自动保存（回车自动段首缩进 + 空章节/写作中
    // 直开编辑态，防抖 0.1.23 起放宽到 30s、手动保存同样停留编辑态），章纲仍
    // 手动保存；409 人工改动保护链路照 StyleTab。──
    function ChapterReader(props) {
      var file = props.file;
      var wsPath = props.wsPath;
      var snap = props.snap;
      var reload = props.reload;
      var reopenSeq = props.refreshSeq || 0; // 面板重开序号（PageShell 广播自增）
      var onBack = props.onBack;
      var _d = useState(null), detail = _d[0], setDetail = _d[1]; // {loading, data, err}
      var _b = useState(false), flowBusy = _b[0], setFlowBusy = _b[1];
      // 编辑态：draft 是受控草稿，只在进入编辑与切章时初始化——重渲染与
      // detail 重拉都不碰它，否则打字会被中途清掉。olDraft 同构管章纲对照栏。
      var _ed = useState(false), editing = _ed[0], setEditing = _ed[1];
      var _dr = useState(""), draft = _dr[0], setDraft = _dr[1];
      var _oe = useState(false), olEditing = _oe[0], setOlEditing = _oe[1];
      var _odr = useState(""), olDraft = _odr[0], setOlDraft = _odr[1];
      var _bb = useState(false), bodyBusy = _bb[0], setBodyBusy = _bb[1];
      var _ob = useState(false), olBusy = _ob[0], setOlBusy = _ob[1];
      var _be = useState(""), bodyErr = _be[0], setBodyErr = _be[1];
      var _oerr = useState(""), olErr = _oerr[0], setOlErr = _oerr[1];
      // 409 冲突态：true 时编辑区亮出「载入磁盘版 / 基于最新版重改」两个出口，
      // 草稿绝不丢（见 saveBody/saveOutline 的 catch）。
      var _bc = useState(false), bodyConflict = _bc[0], setBodyConflict = _bc[1];
      var _oc = useState(false), olConflict = _oc[0], setOlConflict = _oc[1];
      // 正文自动保存（0.1.22 引入；0.1.23 起手动保存同样写入时刻）：最近一次
      // 保存成功的时刻（HH:MM:SS），缀在编辑 hint 后；切章时清零。
      var _as = useState(""), autoSavedAt = _as[0], setAutoSavedAt = _as[1];
      // 章节标题编辑（0.1.25）：编辑器顶部输入框的草稿与进入编辑态时的基线——
      // 与正文一次原子保存（chapter-save 的可选 title），不做独立保存链。
      var _td = useState(""), titleDraft = _td[0], setTitleDraft = _td[1];
      var detailSeqRef = useRef(0); // chapter 请求序号：快速切章时丢弃过期响应
      // 409 后的一次性重置标记：loadDetail 带回磁盘真值时把草稿放回最新内容
      // （只在保存冲突「放弃草稿」出口置位；顶栏刷新、状态流转等其他重拉不动
      // 正在编辑的草稿）。
      var bodyResetRef = useRef(false);
      var olResetRef = useRef(false);
      // 进入编辑态时的原文基线：草稿 ≠ 基线即脏，供取消/返回的退出确认。
      var bodyBaseRef = useRef("");
      var olBaseRef = useRef("");
      // 进入编辑态时的标题基线（0.1.25）：titleDraft ≠ 基线即标题脏。
      var titleBaseRef = useRef("");
      // 当前选中章的实时值：在途保存/流转/建章回调用它比对闭包里的旧 file，
      // 不一致则跳过 UI 状态回填，防旧章数据覆写新章视图（B 标题+A正文）。
      var fileRef = useRef(file);
      fileRef.current = file;
      // editing 实时值：loadDetail 是 useCallback 闭包，直接读 editing state 是
      // 过期值——空章节/写作中直开编辑态的守卫必须走 ref。
      var editingRef = useRef(false);
      editingRef.current = editing;
      // 空章节/写作中直开去重：记本次访问已自动进入过编辑态的 file，同章不反复
      // 打扰（手动取消退出后不再自动重进）；切章清空，切走再切回可再次进入。
      var autoEditRef = useRef("");
      // 回车缩进的光标恢复：setDraft 提交换行+缩进后 DOM 未更新，下一轮渲染
      // （draft 已就位）再把光标挪到插入的缩进之后；areaRef 指向正文 textarea。
      var pendingCaretRef = useRef(null);
      var areaRef = useRef(null);
      // 行号栏（0.1.26）：gutterNumsRef 是滚动 transform 的平移层，mirrorRef 是
      // 软换行镜像——每个逻辑行一个子 div，offsetTop 即行号该落的视觉位置。
      var gutterNumsRef = useRef(null);
      var mirrorRef = useRef(null);
      var _lt = useState([]), lineTops = _lt[0], setLineTops = _lt[1];
      // 编辑器字体清单：id 唯一；字体名是专有名词、两种界面语言共用不进 I18N
      // 词典（ui 档的下拉文案走 reader.fontDefault）；stack 空串 = 系统默认
      // （不下发 fontFamily，走 CSS inherit），也是读值越枚举时的回落项。霞鹜
      // 文楷本机未安装时沿字体栈逐级回落（同栈前款 → Noto Serif CJK SC → serif）。
      // 阅读（只读正文 pre）与书写（编辑器 textarea/镜像）共用同一份选择，
      // stack 由 editFontStack 单源派发（见 fsButtons 与各 inline style）。
      var EDIT_FONTS = [
        { id: "ui", label: "系统默认", stack: "" },
        { id: "hei", label: "黑体", stack: "-apple-system, \"PingFang SC\", \"Microsoft YaHei\", \"Noto Sans CJK SC\", sans-serif" },
        { id: "song", label: "宋体", stack: "\"Songti SC\", \"STSong\", \"SimSun\", \"Noto Serif CJK SC\", serif" },
        { id: "kai", label: "楷体", stack: "\"Kaiti SC\", \"STKaiti\", \"KaiTi\", \"Noto Serif CJK SC\", serif" },
        { id: "fs", label: "仿宋", stack: "\"STFangsong\", \"FangSong\", \"Noto Serif CJK SC\", serif" },
        { id: "lxgw", label: "霞鹜文楷", stack: "\"LXGW WenKai Screen\", \"LXGW WenKai\", \"Noto Serif CJK SC\", serif" },
      ];
      // 编辑器字号（0.1.26）：px 绝对档位 ±2、钳 9–27，localStorage 全局记忆
      // （跨章共享一份，键 myt-edit-fs）；行高与 gutter 数字字号在渲染体按比例
      // 派生（editLh/editGutterFs 单源），textarea 与镜像同值才不错行号。
      var _efs = useState(function () {
        var v = 0;
        try { v = parseInt(localStorage.getItem("myt-edit-fs"), 10); } catch (err) {}
        return v >= 9 && v <= 27 ? v : 13;
      }), editFs = _efs[0], setEditFs = _efs[1];
      // 编辑器字体（未发版）：下拉全局记忆一份（跨章共享，键 myt-edit-font，
      // 与字号档位 myt-edit-fs 同款模式）；读值不在 EDIT_FONTS 清单回落 "ui"，
      // 写经 lsSet 兜 try/catch（隐私模式只本会话生效不炸）。
      var _efont = useState(function () {
        var v = lsGet("myt-edit-font");
        for (var fi = 0; fi < EDIT_FONTS.length; fi++) { if (EDIT_FONTS[fi].id === v) return v; }
        return "ui";
      }), editFont = _efont[0], setEditFont = _efont[1];
      function pickEditFont(id) {
        setEditFont(id);
        lsSet("myt-edit-font", id);
      }
      function bumpEditFs(d) {
        setEditFs(function (prev) {
          var next = Math.min(27, Math.max(9, prev + d));
          if (next !== prev) { try { localStorage.setItem("myt-edit-fs", String(next)); } catch (err) {} }
          return next;
        });
      }
      // 全屏编辑（0.1.26）：纯视觉层——编辑卡整体搬进 MaskPortal 覆盖层（portal
      // 进实例根，老宿主无 createPortal 时原地渲染兜底），不动编辑态/保存链/
      // 脏检查任何语义；不走 Fullscreen API（宿主 webview 里 fixed/absolute 覆盖
      // 层更稳，关系图的 canvas 全屏是特例）。
      var _ff = useState(false), fsFull = _ff[0], setFsFull = _ff[1];
      // 0.1.20 写面：新建章纲（无章纲态）/ 删除章节 / 删除章纲（各带确认弹层）。
      var stem = file.replace(/\.md$/i, "");
      var stemOk = /^v\d+-c\d+$/.test(stem); // 章纲 rel 挂钩 vXX-cXXX stem，不合规范不亮按钮
      var _co = useState(false), coBusy = _co[0], setCoBusy = _co[1];
      var _dc = useState(false), delChapterOpen = _dc[0], setDelChapterOpen = _dc[1];
      var _do = useState(false), delOutlineOpen = _do[0], setDelOutlineOpen = _do[1];
      function createOutline() {
        if (coBusy || !stemOk) return;
        setCoBusy(true);
        // 骨架照 spec 六件章纲的其中五件预填（章尾钩子独立成节，留给写的人
        // 展开成 `## 钩子`）；服务端只验形状，成败提示走 toast 通道。
        apiPost("file-create", { path: wsPath, rel: "outlines/" + stem + ".md", text: outlineTemplateOf(ch, stem) })
          .then(function () { return reload().then(function () {
            // 时序守卫：建章期间切了章——快照照刷，旧章详情不回填新章视图。
            if (fileRef.current === file) return loadDetail(file);
          }); })
          .catch(function () {}).finally(function () { setCoBusy(false); });
      }
      var loadDetail = useCallback(function (f, opts) {
        var seq = ++detailSeqRef.current;
        if (!f) { setDetail(null); return; }
        // silent：不闪骨架的原地刷新（章纲保存后对齐字数 chip 用），草稿不受影响
        if (!(opts && opts.silent)) setDetail({ loading: true, data: null, err: "" });
        apiGet("chapter", { path: wsPath, file: f }).then(function (d) {
          if (seq !== detailSeqRef.current) return; // 过期响应：已在看另一章，丢弃
          setDetail({ loading: false, data: d, err: "" });
          if (bodyResetRef.current) {
            bodyResetRef.current = false;
            var body0 = d && typeof d.body === "string" ? d.body : "";
            bodyBaseRef.current = body0; // 放回的磁盘真值即新基线（脏检查归零）
            setDraft(body0);
          }
          if (olResetRef.current) {
            olResetRef.current = false;
            var ol0 = d && d.outline && typeof d.outline.body === "string" ? d.outline.body : "";
            olBaseRef.current = ol0;
            setOlDraft(ol0);
          }
          // 空章节/写作中直开编辑态（0.1.22 空章节、0.1.25 扩到写作中）：
          // 正文待写（body 全空白）或 frontmatter.status === "writing" 的章打开
          // 即进编辑，不再经顶部「编辑」按钮中转。三重守卫缺一不可——正在编辑
          // 绝不打扰（409 放弃草稿等编辑中重拉天然被排除）、同章本轮只自动进
          // 一次、其余章节照常走「编辑」按钮。状态读 GET 出参 d.frontmatter，
          // 不用渲染体的 ch——loadDetail 是 useCallback 闭包，ch 是过期值。
          // 空正文预填两个全角空格让首段也有段首缩进（基线与预填同值：不判脏、
          // 纯缩进占位不触发自动保存落盘）；写作中非空正文 draft/基线都取磁盘
          // 原文不预填。空正文优先判定：两条件同时满足走预填路径。
          if (!editingRef.current && autoEditRef.current !== f && d && typeof d.body === "string" &&
              (d.body.trim() === "" || (d.frontmatter && d.frontmatter.status === "writing"))) {
            autoEditRef.current = f;
            var autoBody = d.body.trim() === "" ? "　　" : d.body; // 空正文预填缩进，非空原文直入
            bodyBaseRef.current = autoBody;
            var autoTitle = (d.frontmatter && d.frontmatter.title) || ""; // 标题基线同源初始化（0.1.25）
            titleBaseRef.current = autoTitle;
            setTitleDraft(autoTitle);
            setDraft(autoBody);
            setEditing(true);
            setBodyErr("");
          }
        }).catch(function (err) {
          if (seq !== detailSeqRef.current) return;
          setDetail({ loading: false, data: null, err: err.message });
        });
      }, [wsPath]);
      useEffect(function () { loadDetail(file); }, [file, loadDetail]);
      // 面板重开（reopenSeq 递增）：重拉本章让磁盘最新内容即时可见。编辑中
      // 走 silent——不闪骨架、不打断 textarea，draft 只在 409 冲突重置路径才
      // 动（上方注释的纪律不变）；阅读态非 silent，换血后照常渲染新正文。
      useEffect(function () {
        // 重开面板算新一轮访问：直开去重清空，空章节/写作中重开再次自动进编辑态。
        if (reopenSeq > 0) { autoEditRef.current = ""; loadDetail(file, { silent: editing }); }
      }, [reopenSeq]);
      // 切章必须退出编辑态并清草稿：草稿属于「那一章的那一次编辑」，跨章带过
      // 去会把 A 章的文字存进 B 章文件。
      useEffect(function () {
        setEditing(false); setDraft(""); setBodyErr(""); setBodyBusy(false); bodyResetRef.current = false; setBodyConflict(false);
        setOlEditing(false); setOlDraft(""); setOlErr(""); setOlBusy(false); olResetRef.current = false; setOlConflict(false);
        bodyBaseRef.current = ""; olBaseRef.current = ""; titleBaseRef.current = "";
        autoEditRef.current = ""; setAutoSavedAt(""); setTitleDraft(""); setLineTops([]); // 直开去重、保存时刻、标题草稿与行号随切章清零，新章新一轮
      }, [file]);
      // 脏标记上报：Shell 的切 tab 守卫（gotoTab）读 DIRTY_EXIT 拦截；本组件
      // 不随切 tab 卸载（整页视图），标记随每轮渲染同步，卸载时清零。
      useEffect(function () {
        DIRTY_EXIT.dirty = (editing && (draft !== bodyBaseRef.current || titleDraft !== titleBaseRef.current)) || (olEditing && olDraft !== olBaseRef.current); // 标题草稿计入脏（0.1.25）
        return function () { DIRTY_EXIT.dirty = false; };
      });
      var ch = null;
      var chapters = (snap && snap.chapters) || [];
      for (var i = 0; i < chapters.length; i++) { if (chapters[i].file === file) { ch = chapters[i]; break; } }
      function advance() {
        if (!ch) return;
        var idx = STATUS_FLOW.indexOf(ch.status);
        var next = idx !== -1 && idx < STATUS_FLOW.length - 1 ? STATUS_FLOW[idx + 1] : null;
        if (!next || flowBusy) return;
        setFlowBusy(true);
        apiPost("chapter-status", { path: wsPath, file: ch.file, status: next })
          .then(function () { return reload(); })
          .then(function () {
            // 时序守卫：流转期间切了章——快照照刷（无害），旧章详情不回填。
            if (fileRef.current === ch.file) return loadDetail(ch.file);
          })
          .catch(function () {}).finally(function () { setFlowBusy(false); });
      }
      function copyChapterPath() {
        copyText(chapterAbsPath(snap && snap.novelDir, file)).then(function (ok) {
          if (ok) toast.ok(tt("reader.copied"));
          else toast.warn(tt("reader.copyFailed"));
        });
      }
      function startBodyEdit() {
        if (!detail.data || typeof detail.data.body !== "string") return;
        setBodyErr("");
        setAutoSavedAt(""); // 上一次编辑会话的自动保存时刻不带进新一轮
        var t0 = (detail.data.frontmatter && detail.data.frontmatter.title) || ""; // 标题基线同源初始化（0.1.25）
        titleBaseRef.current = t0;
        setTitleDraft(t0);
        bodyBaseRef.current = detail.data.body; // 进入编辑态即记基线，供脏检查
        setDraft(detail.data.body);
        setEditing(true);
      }
      function cancelBodyEdit() {
        if (bodyBusy) return; // 保存在途不许退出：避免卸载后 setState
        if ((draft !== bodyBaseRef.current || titleDraft !== titleBaseRef.current) && !window.confirm(tt("common.dirtyExit"))) return; // 脏退出先确认（正文或标题，0.1.25）
        setEditing(false); setDraft(""); setBodyErr(""); setBodyConflict(false); setTitleDraft(""); setFsFull(false); // 退出编辑必清全屏标志：残留 true 会让「全屏中取消」后再进编辑直接全屏
      }
      // 返回章节列表：正文/标题或章纲任一有未保存草稿，先确认再退。
      function leaveReader() {
        if ((editing && (draft !== bodyBaseRef.current || titleDraft !== titleBaseRef.current)) || (olEditing && olDraft !== olBaseRef.current)) {
          if (!window.confirm(tt("common.dirtyExit"))) return;
        }
        onBack();
      }
      function saveBody() {
        if (bodyBusy || !detail.data) return;
        // 标题（0.1.25）：与正文一次原子保存——基线有变才随载荷发 title（undefined
        // 经 JSON.stringify 自然丢弃，服务端缺省不动 title 行）；trim 后空串 422
        // 在本地先拦（复用 novel.titleRequired），不发无效请求。
        var newTitle = titleDraft !== titleBaseRef.current ? titleDraft.trim() : undefined;
        if (newTitle !== undefined && newTitle === "") { setBodyErr(tt("novel.titleRequired")); return; }
        setBodyBusy(true); setBodyErr("");
        var bodyToSave = draft; // 调用点快照：在途期间继续打字的文本不该被误标已保存
        // 失败经卡内 bodyErr 呈现（silent 抑制 apiPost 同文 toast）；成功提示仍走 toast。
        apiPost("chapter-save", { path: wsPath, file: file, body: bodyToSave, base_hash: detail.data.hash, title: newTitle }, { silent: true }).then(function (res) {
          // 时序守卫：保存期间切了章——旧章结果不得覆写当前 detail（快照 reload 无害照做）。
          if (fileRef.current === file) {
            // 写后指纹即下一轮基线（连续保存不再被自家 409 拦住）；本地 data 同步
            // 为新正文/新标题，编辑器即时看到刚落盘的内容（不等重拉，防闪回旧文）。
            setDetail({ loading: false, data: Object.assign({}, detail.data, {
              body: bodyToSave,
              hash: res && typeof res.hash === "string" ? res.hash : detail.data.hash,
              frontmatter: newTitle !== undefined ? Object.assign({}, detail.data.frontmatter || {}, { title: newTitle }) : detail.data.frontmatter,
            }), err: "" });
            bodyBaseRef.current = bodyToSave; // 写盘内容即新基线：连续保存不假脏
            if (newTitle !== undefined) titleBaseRef.current = newTitle; // 标题基线同刀推进
            setBodyConflict(false);
            // 0.1.23 起手动/自动保存统一：都停留编辑态续写、不清草稿——手动点保存
            // 与自动保存等价，只是人工触发；退出编辑态只走「取消」（保存后草稿
            // 已回基线，脏检查归零，无确认直退）。
            setAutoSavedAt(new Date().toTimeString().slice(0, 8));
          }
          return reload(); // 字数/统计随正文变，快照由 reload 刷新
        }).catch(function (err) {
          if (fileRef.current !== file) return; // 切章后的过期失败：不打扰当前章
          if (err && err.status === 409) {
            // 409 = 章节文件在进入编辑态后被外部改过：草稿绝不丢——保留编辑态
            // 与草稿原文，报冲突并亮两个出口（放弃草稿载入磁盘版 / 基于磁盘
            // 最新版重改），由用户选择，不再静默重拉覆盖草稿。
            setBodyConflict(true);
            setBodyErr(tf("edit.conflict409", { msg: err.message }));
          } else {
            setBodyErr(err.message); // 其他失败（网络抖动等）不动草稿，只报错。
          }
        }).finally(function () { setBodyBusy(false); });
      }
      // 正文自动保存调度（0.1.22 引入；0.1.23 防抖 2s → 30s——写作中途的短暂
      // 停顿不再频繁落盘）：无 dep 数组，每轮渲染重排——任何一次渲染都先清掉
      // 上一个 30s 定时器再按最新 draft 重排，连续打字永远差 30s 才落盘；切章、
      // 409 冲突、保存在途不排。draft 回到基线（刚保存/刚进编辑）不动作；纯缩进
      // 占位（trim 为空）不落盘，且旧「已保存」时刻一并撤下。setAutoSavedAt("")
      // 传同值时 React 不重渲，不会循环。
      useEffect(function () {
        if (!editing || bodyConflict || bodyBusy) return;
        if (!detail || !detail.data) return;
        // 正文与标题都回基线才不动作；纯缩进占位（trim 为空）不落盘——含义：
        // 空章节只改标题时不进自动保存，等手动保存一次原子落盘（标题挂在
        // chapter-save 上，不值得为它单独发一轮正文空串写）。
        if ((draft === bodyBaseRef.current && titleDraft === titleBaseRef.current) || draft.trim() === "") {
          if (draft !== bodyBaseRef.current || titleDraft !== titleBaseRef.current) setAutoSavedAt(""); // 有未保存改动但不满足自动保存：旧时刻不亮
          return;
        }
        setAutoSavedAt(""); // 新改动入列，清掉旧的「已保存」标
        var t = setTimeout(function () { if (fileRef.current === file) saveBody(); }, 30000);
        return function () { clearTimeout(t); };
      });
      // 回车缩进的光标恢复：DOM 换新后把光标放到插入的「\n　　」缩进之后，
      // 打字位置即视觉位置；无待恢复请求（普通打字）直接跳过。
      useEffect(function () {
        if (pendingCaretRef.current == null) return;
        var pos = pendingCaretRef.current; pendingCaretRef.current = null;
        var ta = areaRef.current;
        if (ta) { ta.selectionStart = ta.selectionEnd = pos; }
      }, [draft]);
      // 编辑器自动长高（0.1.22）+ 行号测量（0.1.26）：排版对齐只读正文（字体
      // 可选、字号档位可调，编辑与只读同源同字体），高度随内容长上去，至少
      // 320px；非编辑态（textarea
      // 已卸载）跳过。行号走镜像测量——正文一行一段且段落很长，textarea 软换行
      // 把一个逻辑行折成多个视觉行，等距排号必然错位；镜像 div 与编辑区同字体/
      // 行高/padding/换行规则、宽度用 ta.clientWidth 校准（含 padding 不含边框，
      // 镜像无 border 故内容宽即此），逐逻辑行量 offsetTop（含镜像 12px padding
      // 顶，行号与首行文字天然齐）。ResizeObserver 跟宽高变化（面板缩放、字号
      // 六档、拖窗口）重测；量高→RO 再触发→量出同高即收敛，无环。
      // dep 带上 editFs/editFont/fsFull：字号或字体变→软换行重排→必须重测
      // （RO 只兜宽高变化，字体切换宽高未必变，显式 dep 与 editFs 同理）；
      // 进/出全屏→镜像宽度
      // 与长高逻辑换挡——全屏态高度由 flex 接管（清掉 inline height），退屏后
      // 本 effect 重跑恢复自动长高。
      // 0.1.34 加固：useLayoutEffect 绘制前重排行号（消灭缩放后旧坐标闪帧），
      // 双 rAF 复测兜宿主迟到布局，测量顺带重同步滚动 transform（钳位场景）。
      useLayoutEffect(function () {
        var ta = areaRef.current;
        var mirror = mirrorRef.current;
        if (!editing || !ta || !mirror) return;
        var warned = false; // 发散只警告一次，避免刷屏
        var measure = function () {
          mirror.style.width = ta.clientWidth + "px";
          setLineTops(Array.prototype.map.call(mirror.children, function (el) { return el.offsetTop; }));
          if (fsFull) {
            ta.style.height = ""; // 全屏：高度交给覆盖层布局（CSS height:100%）
          } else {
            ta.style.height = "auto";
            ta.style.height = Math.max(320, ta.scrollHeight + 2) + "px";
          }
          // 滚动钳位重同步：缩放后内容变矮、浏览器夹紧 scrollTop 不发 scroll 事件，
          // 行号层 transform 会停在旧值——每次测量后按当前 scrollTop 直接对齐。
          var g = gutterNumsRef.current;
          if (g) g.style.transform = "translateY(" + (-ta.scrollTop) + "px)";
        };
        var diverged = function () {
          if (warned) return;
          if (Math.abs((mirror.scrollHeight || 0) - (ta.scrollHeight || 0)) > 2) {
            warned = true;
            try { console.warn("[maoying] 行号镜像与编辑区高度不一致", { taH: ta.scrollHeight, mirrorH: mirror.scrollHeight, fs: editFs, lh: Math.round(editFs * 22 / 13), w: ta.clientWidth }); } catch (err2) {}
          }
        };
        measure();
        // 双 rAF 复测：字号/字体/面板缩放变更后，宿主 webview 可能有迟到布局
        // （字体换装、zoom 应用次序），主动再测两轮收敛，不依赖 RO 是否触发。
        var r1 = requestAnimationFrame(function () { measure(); diverged(); });
        var r2 = requestAnimationFrame(function () {
          r1 = requestAnimationFrame(function () { measure(); diverged(); });
        });
        var ro = new ResizeObserver(function () { measure(); });
        ro.observe(ta);
        return function () {
          cancelAnimationFrame(r1);
          cancelAnimationFrame(r2);
          ro.disconnect();
        };
      }, [draft, editing, editFs, editFont, fsFull]);
      // 409 出口①：放弃草稿——磁盘真值放回编辑器（bodyResetRef 一次性重置链路）。
      function dropBodyDraft() {
        if (bodyBusy) return;
        setBodyConflict(false); setBodyErr("");
        bodyResetRef.current = true;
        loadDetail(file);
      }
      // 409 出口②：基于磁盘最新版重改——只把 detail 换成磁盘最新（拿到新
      // base_hash），草稿原样留在编辑器，用户改完再存即用新基线。
      function rebaseBodyDraft() {
        if (bodyBusy) return;
        var seq = ++detailSeqRef.current;
        apiGet("chapter", { path: wsPath, file: file }).then(function (d) {
          if (seq !== detailSeqRef.current) return; // 过期响应：已切章，丢弃
          setDetail({ loading: false, data: d, err: "" });
          setBodyConflict(false); setBodyErr("");
        }).catch(function (err2) {
          if (seq !== detailSeqRef.current) return;
          setBodyErr(err2.message); // 重拉失败：冲突态保留，出口仍在可重试
        });
      }
      function startOutlineEdit() {
        var ol = detail.data && detail.data.outline;
        if (!ol || typeof ol.body !== "string") return;
        setOlErr("");
        setOlDraft(ol.body);
        setOlEditing(true);
      }
      function cancelOutlineEdit() {
        if (olBusy) return;
        if (olDraft !== olBaseRef.current && !window.confirm(tt("common.dirtyExit"))) return; // 脏退出先确认
        setOlEditing(false); setOlDraft(""); setOlErr(""); setOlConflict(false);
      }
      function saveOutline() {
        var ol = detail.data && detail.data.outline;
        if (olBusy || !ol) return;
        setOlBusy(true); setOlErr("");
        // 失败经卡内 olErr 呈现（silent 抑制 apiPost 同文 toast）；成功提示仍走 toast。
        apiPost("outline-save", { path: wsPath, file: file, body: olDraft, base_hash: ol.hash }, { silent: true }).then(function (res) {
          if (fileRef.current === file) { // 时序守卫：同 saveBody
            setDetail({ loading: false, data: Object.assign({}, detail.data, {
              outline: Object.assign({}, ol, { body: olDraft, hash: res && typeof res.hash === "string" ? res.hash : ol.hash }),
            }), err: "" });
            setOlConflict(false);
            setOlEditing(false); setOlDraft("");
          }
          // 章纲字数 chip 客户端不算 CJK——silent 重拉静默对齐，不闪骨架。
          return reload().then(function () {
            if (fileRef.current === file) return loadDetail(file, { silent: true });
          });
        }).catch(function (err) {
          if (fileRef.current !== file) return; // 切章后的过期失败：不打扰当前章
          if (err && err.status === 409) {
            // 409 = 章纲文件被外部改过：草稿绝不丢，两个出口同 saveBody。
            setOlConflict(true);
            setOlErr(tf("edit.conflict409", { msg: err.message }));
          } else {
            setOlErr(err.message);
          }
        }).finally(function () { setOlBusy(false); });
      }
      // 409 出口①：放弃章纲草稿——磁盘真值放回编辑器（olResetRef 一次性重置链路）。
      function dropOutlineDraft() {
        if (olBusy) return;
        setOlConflict(false); setOlErr("");
        olResetRef.current = true;
        loadDetail(file);
      }
      // 409 出口②：基于磁盘最新版重改——只换 detail 拿新 base_hash，章纲草稿
      // 原样留在编辑器，改完再存即用新基线。
      function rebaseOutlineDraft() {
        if (olBusy) return;
        var seq = ++detailSeqRef.current;
        apiGet("chapter", { path: wsPath, file: file }).then(function (d) {
          if (seq !== detailSeqRef.current) return;
          setDetail({ loading: false, data: d, err: "" });
          setOlConflict(false); setOlErr("");
        }).catch(function (err2) {
          if (seq !== detailSeqRef.current) return;
          setOlErr(err2.message); // 重拉失败：冲突态保留，出口仍在可重试
        });
      }
      // 章纲编辑钩子（传给 OutlinePanel；无章纲返回 null = 只读，不给编辑入口——
      // v1 不做面板新建章纲文件）。conflict/drop/rebase：409 两出口透传。
      function outlineEditor() {
        if (!detail.data || !detail.data.outline) return null;
        return { active: olEditing, draft: olDraft, busy: olBusy, err: olErr, conflict: olConflict, start: startOutlineEdit, change: setOlDraft, cancel: cancelOutlineEdit, save: saveOutline, drop: dropOutlineDraft, rebase: rebaseOutlineDraft };
      }
      // 编辑中正文的实时 CJK 字数（0.1.23，hint 行常显）：与 lib/novel-parse.mjs
      // 的 countCjk 同口径——基本区 + 扩展 A + 扩展 B，u 标志按码点匹配（增补平面
      // 生僻字不漏计），面板本地数与服务端全库字数对得上。
      var draftCjk = draft.match(/[\u4e00-\u9fff\u3400-\u4dbf\u{20000}-\u{2a6df}]/gu);
      var draftWords = draftCjk ? draftCjk.length : 0;
      // 含标点口径（0.1.26 双数并显）：去空白后的全部码点数。必须带 u 标志按
      // 码点计数——扩展 B 生僻字是代理对，String.length 会按 2 计；match(/\S/u)
      // 覆盖标点、ASCII 字母数字与全半角符号等一切非空白，中文作者码字视角。
      var draftAllChars = (draft.match(/\S/gu) || []).length;
      // 行号栏宽度（0.1.26）：随最大行号位数自适应，最少 2 位起步；gutter 宽与
      // 镜像 left 用同一 gutterCh，同源不漂移。
      var gutterCh = Math.max(2, String(lineTops.length).length) + 2;
      // 字号档位派生（0.1.26）：行高与 gutter 数字按比例——textarea 与镜像的
      // inline style 必须同源同值，否则行号错位；gutter ch 宽随其 font-size 缩放。
      var editLh = Math.round(editFs * 22 / 13);
      var editGutterFs = Math.round(11 * editFs / 13);
      var fsPct = Math.round(editFs / 13 * 100);
      // 字体栈派生（未发版）：EDIT_FONTS 内查 stack，越枚举回落空串 = inherit。
      // 换字体不改行高公式（editLh 照旧）——镜像与 textarea 同值即可行号不错位；
      // 字体变→软换行重排→测量 effect dep 已带 editFont 显式重测。gutter 行号
      // 数字维持 UI 字体不动（tabular-nums 等宽已有）。
      var editFontStack = "";
      for (var efi = 0; efi < EDIT_FONTS.length; efi++) { if (EDIT_FONTS[efi].id === editFont) { editFontStack = EDIT_FONTS[efi].stack; break; } }
      // 字体下拉 + A−/比例/A+ 按钮组（0.1.26 起 A−/A+，字体下拉未发版加在最前）：
      // 非全屏在卡内工具行、全屏挪进覆盖层头部，两处同一构建器保证行为一致；
      // 比例常显 muted 小字。
      function fsButtons() {
        return [
          h("select", { key: "font", className: "myt-editFontSel",
            title: tt("reader.font"), "aria-label": tt("reader.font"),
            value: editFont, onChange: function (e) { pickEditFont(e.target.value); } },
            EDIT_FONTS.map(function (f) {
              return h("option", { key: f.id, value: f.id }, f.id === "ui" ? tt("reader.fontDefault") : f.label);
            })),
          h("button", { key: "minus", type: "button", className: "myt-btn",
            title: tt("reader.fontSmaller"), "aria-label": tt("reader.fontSmaller"),
            onClick: function () { bumpEditFs(-2); } }, "A−"),
          h("span", { key: "pct", className: "myt-editFsPct" }, fsPct + "%"),
          h("button", { key: "plus", type: "button", className: "myt-btn",
            title: tt("reader.fontLarger"), "aria-label": tt("reader.fontLarger"),
            onClick: function () { bumpEditFs(2); } }, "A+"),
        ];
      }
      // 编辑卡（0.1.26 起全屏）：标题 + 工具行 + 行号编辑区 + hint + 按钮行。
      // 全屏时同一棵树包进 MaskPortal 覆盖层（portal 进实例根；无 portal 的老
      // 宿主原地渲染兜底）——React 换父重挂，textarea 内容全部来自 state（draft/
      // titleDraft），不丢稿；Esc/遮罩/头部按钮退出只是视觉还原。
      var bodyEditNode = !editing ? null : (fsFull
        ? h(MaskPortal, { className: "myt-editFsOverlay",
            onMouseDown: function (e) { if (e.target === e.currentTarget) setFsFull(false); } },
            h("div", { className: "myt-editFsShell", role: "dialog", "aria-modal": "true", "aria-label": tt("reader.editFullscreen") },
              h("div", { className: "myt-editFsHead" },
                h("div", { className: "myt-editFsGroup" }, fsButtons()),
                // 阅读模式：复用取消链路退只读（cancelBodyEdit 顺带清 fsFull，覆盖层随编辑树卸载）
                h("button", { type: "button", className: "myt-btn",
                  title: tt("reader.readMode"), "aria-label": tt("reader.readMode"),
                  onClick: cancelBodyEdit }, tt("reader.readMode")),
                h("button", { type: "button", className: "myt-btn",
                  title: tt("reader.editExitFullscreen"), "aria-label": tt("reader.editExitFullscreen"),
                  onClick: function () { setFsFull(false); } }, tt("reader.editExitFullscreen"))),
              h("div", { className: "myt-bodyEdit myt-editFsCard" },
                h("input", { type: "text", className: "myt-chapterEditTitle", value: titleDraft,
                  placeholder: tt("reader.titlePlaceholder"), "aria-label": tt("reader.titlePlaceholder"), spellCheck: false,
                  onChange: function (e) { setTitleDraft(e.target.value); } }),
                h("div", { className: "myt-editWrap" },
                  h("div", { className: "myt-editGutter", "aria-hidden": "true", style: { width: gutterCh + "ch", fontSize: editGutterFs + "px" } },
                    h("div", { ref: gutterNumsRef, className: "myt-editNums" },
                      lineTops.map(function (top, i) { return h("span", { key: i, style: { top: top + "px", fontSize: editGutterFs + "px", lineHeight: editLh + "px" } }, String(i + 1)); }))),
                  h("textarea", {
                    ref: areaRef,
                    className: "myt-chapterEditArea", rows: 20, spellCheck: false,
                    style: { fontSize: editFs + "px", lineHeight: editLh + "px", fontFamily: editFontStack === "" ? undefined : editFontStack }, // 字体单源下发（两份编辑树同款），系统默认不下发走 inherit
                    value: draft, onChange: function (e) { setDraft(e.target.value); },
                    onScroll: function (e) {
                      var g = gutterNumsRef.current; // 滚动同步：行号层随 scrollTop 平移
                      if (g && e.target) g.style.transform = "translateY(" + (-e.target.scrollTop) + "px)";
                    },
                    onKeyDown: function (e) {
                      if (e.key === "Escape" && fsFull) { e.preventDefault(); setFsFull(false); return; } // 全屏态 Esc 退出
                      if (e.key !== "Enter") return;
                      if (e.keyCode === 229) return; // IME 组态中
                      if (e.nativeEvent && e.nativeEvent.isComposing) return; // 中文输入法回车选词
                      var ta = e.target;
                      var s = ta.selectionStart, en = ta.selectionEnd;
                      if (typeof s !== "number" || typeof en !== "number") return; // 退化环境交给默认
                      e.preventDefault();
                      var next = ta.value.slice(0, s) + "\n　　" + ta.value.slice(en);
                      pendingCaretRef.current = s + 3; // "\n" + 两个全角空格
                      setDraft(next);
                    },
                  }),
                  h("div", { ref: mirrorRef, className: "myt-editMirror", "aria-hidden": "true", style: { left: gutterCh + "ch", fontSize: editFs + "px", lineHeight: editLh + "px", fontFamily: editFontStack === "" ? undefined : editFontStack } },
                    draft.split("\n").map(function (line, i) { return h("div", { key: i }, line === "" ? "\u200b" : line); }))),
                h("div", { className: "myt-editHint" },
                  tt("reader.bodyEditHint"),
                  " · " + tf("reader.wordsNoPunct", { n: fmtNum(draftWords) }),
                  " · " + tf("reader.wordsWithPunct", { n: fmtNum(draftAllChars) }),
                  autoSavedAt ? " · " + tf("reader.autoSaved", { time: autoSavedAt }) : null),
                bodyErr ? h(ErrorStrip, { text: bodyErr }) : null,
                bodyConflict ? h("div", { className: "myt-setActions" },
                  h("button", { type: "button", className: "myt-btn", disabled: bodyBusy, onClick: dropBodyDraft }, tt("edit.conflictDrop")),
                  h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: bodyBusy, onClick: rebaseBodyDraft }, tt("edit.conflictKeep"))) : null,
                h("div", { className: "myt-setActions" },
                  h("button", { type: "button", className: "myt-btn", disabled: bodyBusy, onClick: cancelBodyEdit }, tt("novel.cancel")),
                  h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: bodyBusy, onClick: saveBody }, bodyBusy ? tt("novel.saving") : tt("reader.save"))))))
        : h("div", { className: "myt-bodyEdit" },
            // 章节标题输入框（0.1.25）：与正文一次原子保存，非独立保存链
            h("input", { type: "text", className: "myt-chapterEditTitle", value: titleDraft,
              placeholder: tt("reader.titlePlaceholder"), "aria-label": tt("reader.titlePlaceholder"), spellCheck: false,
              onChange: function (e) { setTitleDraft(e.target.value); } }),
            // 工具行（0.1.26）：字号 A−/比例/A+ 与全屏开关，右对齐 muted 小字——
            // 独立成行放标题框与编辑区之间（不挤占全宽标题输入框）
            h("div", { className: "myt-editTools" },
              fsButtons(),
              h("span", { className: "myt-editToolsSep", "aria-hidden": "true" }, "｜"),
              h("button", { type: "button", className: "myt-btn",
                title: tt("reader.editFullscreen"), "aria-label": tt("reader.editFullscreen"),
                onClick: function () { setFsFull(true); } }, tt("reader.editFullscreen")),
              // 阅读模式：复用取消链路退只读（脏稿先确认 common.dirtyExit）
              h("span", { className: "myt-editToolsSep", "aria-hidden": "true" }, "｜"),
              h("button", { type: "button", className: "myt-btn",
                title: tt("reader.readMode"), "aria-label": tt("reader.readMode"),
                onClick: cancelBodyEdit }, tt("reader.readMode"))),
            // 行号栏 + 编辑区一体卡（0.1.26）：gutter 量出每逻辑行的视觉 offsetTop
            // 排号（镜像测量，见上方 effect），滚动用 transform 平移同步；隐藏
            // 镜像与 textarea 同排版规则，供测量，不渲染语义内容（aria-hidden）。
            h("div", { className: "myt-editWrap" },
              h("div", { className: "myt-editGutter", "aria-hidden": "true", style: { width: gutterCh + "ch", fontSize: editGutterFs + "px" } },
                h("div", { ref: gutterNumsRef, className: "myt-editNums" },
                  lineTops.map(function (top, i) { return h("span", { key: i, style: { top: top + "px", fontSize: editGutterFs + "px", lineHeight: editLh + "px" } }, String(i + 1)); }))),
              h("textarea", {
                ref: areaRef,
                className: "myt-chapterEditArea", rows: 20, spellCheck: false,
                style: { fontSize: editFs + "px", lineHeight: editLh + "px", fontFamily: editFontStack === "" ? undefined : editFontStack }, // 字体单源下发，系统默认不下发走 inherit
                value: draft, onChange: function (e) { setDraft(e.target.value); },
                onScroll: function (e) {
                  var g = gutterNumsRef.current; // 滚动同步：行号层随 scrollTop 平移
                  if (g && e.target) g.style.transform = "translateY(" + (-e.target.scrollTop) + "px)";
                },
                onKeyDown: function (e) {
                  if (e.key === "Escape" && fsFull) { e.preventDefault(); setFsFull(false); return; } // 全屏态 Esc 退出
                  // 回车 = 换行 + 段首两个全角空格（网文段落缩进惯例）；IME
                  // 组态中的回车是选词确认，不得劫持。
                  if (e.key !== "Enter") return;
                  if (e.keyCode === 229) return; // IME 组态中
                  if (e.nativeEvent && e.nativeEvent.isComposing) return; // 中文输入法回车选词
                  var ta = e.target;
                  var s = ta.selectionStart, en = ta.selectionEnd;
                  if (typeof s !== "number" || typeof en !== "number") return; // 退化环境交给默认
                  e.preventDefault();
                  var next = ta.value.slice(0, s) + "\n　　" + ta.value.slice(en);
                  pendingCaretRef.current = s + 3; // "\n" + 两个全角空格
                  setDraft(next);
                },
              }),
              h("div", { ref: mirrorRef, className: "myt-editMirror", "aria-hidden": "true", style: { left: gutterCh + "ch", fontSize: editFs + "px", lineHeight: editLh + "px", fontFamily: editFontStack === "" ? undefined : editFontStack } },
                draft.split("\n").map(function (line, i) { return h("div", { key: i }, line === "" ? "\u200b" : line); }))),
            h("div", { className: "myt-editHint" },
              tt("reader.bodyEditHint"),
              " · " + tf("reader.wordsNoPunct", { n: fmtNum(draftWords) }), // 不含标点=CJK，与服务端全库字数/章节表同口径（0.1.23 实时、0.1.26 起双数并显）
              " · " + tf("reader.wordsWithPunct", { n: fmtNum(draftAllChars) }), // 含标点=去空白全部码点
              autoSavedAt ? " · " + tf("reader.autoSaved", { time: autoSavedAt }) : null),
            bodyErr ? h(ErrorStrip, { text: bodyErr }) : null,
            bodyConflict ? h("div", { className: "myt-setActions" },
              h("button", { type: "button", className: "myt-btn", disabled: bodyBusy, onClick: dropBodyDraft }, tt("edit.conflictDrop")),
              h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: bodyBusy, onClick: rebaseBodyDraft }, tt("edit.conflictKeep"))) : null,
            h("div", { className: "myt-setActions" },
              h("button", { type: "button", className: "myt-btn", disabled: bodyBusy, onClick: cancelBodyEdit }, tt("novel.cancel")),
              h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: bodyBusy, onClick: saveBody }, bodyBusy ? tt("novel.saving") : tt("reader.save")))));
      return h("div", { className: "myt-reader" },
        h("div", { className: "myt-readerBar" },
          h("button", { type: "button", className: "myt-btn", onClick: leaveReader, title: tt("reader.backTip") },
            ic("IconChevronRightOutlineRegular", 13), tt("reader.back")),
          h("h2", { className: "myt-readerTitle" }, ch ? chFullTitle(ch) : file),
          ch ? statusBadge(ch.status, snap && snap.project ? snap.project.mode : undefined) : null,
          h("div", { className: "myt-readerBarActions" },
            !editing && detail !== null && detail.data !== null && !detail.err ? h("button", {
              type: "button", className: "myt-btn myt-copyBtn",
              title: tt("reader.editTip"), "aria-label": tt("reader.editTip"),
              onClick: startBodyEdit,
            }, ic("IconEditOutlineRegular", 13), tt("reader.edit")) : null,
            h("button", {
              type: "button", className: "myt-btn myt-copyBtn",
              title: tt("reader.copyPathTip"), "aria-label": tt("reader.copyPathTip"),
              onClick: copyChapterPath,
            }, ic("IconCopyOutlineRegular", 13), tt("reader.copyPath")),
            // 删除章节（0.1.20 写面）：服务端不做二次确认，弹层在下方强制；
            // 删除成功 → 重拉快照 + 退出阅读页回列表（章节已不存在）。
            h("button", {
              type: "button", className: "myt-btn myt-btnDanger",
              title: tt("reader.deleteChapter"), "aria-label": tt("reader.deleteChapter"),
              onClick: function () { setDelChapterOpen(true); },
            }, tt("reader.deleteChapter")))),
        h("div", { className: "myt-readerBody" },
          !detail || detail.loading ? h("div", { className: "myt-stack" }, h("div", { className: "myt-skel myt-skelRow" }), h("div", { className: "myt-skel myt-skelRow", style: { width: "80%" } }), h("div", { className: "myt-skel myt-skelRow", style: { width: "64%" } }))
            : detail.err ? h(ErrorStrip, { text: tf("reader.loadFailed", { msg: detail.err }), onRetry: function () { loadDetail(file); } })
              : [
                  (function () {
                    var ol = detail.data && detail.data.outline;
                    return ol ? h(OutlinePanel, { key: "outline", outline: ol, editor: outlineEditor(), onDelete: stemOk ? function () { setDelOutlineOpen(true); } : null })
                      : [
                          h("div", { key: "outline-none", className: "myt-outlineEmpty" }, tt("reader.noOutline")),
                          // 新建章纲（0.1.20 写面）：outlines/<stem>.md 原不存在才走到
                          // 这里；预填五件内容骨架，建好即重拉详情点亮章纲对照栏。
                          stemOk ? h("button", {
                            key: "outline-create", type: "button", className: "myt-btn",
                            disabled: coBusy, title: tt("reader.createOutline"), "aria-label": tt("reader.createOutline"),
                            onClick: createOutline,
                          }, coBusy ? tt("src.creating") : tt("reader.createOutline")) : null,
                        ];
                  })(),
                  editing ? bodyEditNode
                    : h("pre", { key: "body", className: "myt-chapterBody", style: { fontFamily: editFontStack === "" ? undefined : editFontStack } }, (detail.data && detail.data.body) || tt("reader.emptyBody")),
                ],
          ch ? h("div", { className: "myt-dimGrid" }, FIVE_DIMS.map(function (dim) {
            return h("div", { key: dim[0], className: "myt-dim" },
              h("div", { className: "myt-dimLabel" }, dim[1]),
              h("div", { className: "myt-dimText" }, orDash(ch[dim[0]])));
          })) : null),
        ch ? h("div", { className: "myt-readerFoot" },
          (function () {
            var idx = STATUS_FLOW.indexOf(ch.status);
            var next = idx !== -1 && idx < STATUS_FLOW.length - 1 ? STATUS_FLOW[idx + 1] : null;
            if (!next) return h("span", { className: "myt-muted" }, tt("reader.finalState"));
            return [h("span", { className: "myt-muted", key: "t" }, tt("reader.statusFlow")),
              h("button", { key: "b", type: "button", className: "myt-btn myt-btnPrimary", disabled: flowBusy, onClick: advance },
                flowBusy ? tt("reader.flowing") : tf("reader.advanceTo", { next: tt("status." + next) }))];
          })()) : null,
        delChapterOpen ? h(ConfirmModal, {
          title: tt("reader.deleteChapter"),
          text: tf("src.confirmText", { rel: "chapters/" + file }),
          onCancel: function () { setDelChapterOpen(false); },
          onConfirm: function () {
            return apiPost("file-delete", { path: wsPath, rel: "chapters/" + file }).then(function () {
              setDelChapterOpen(false);
              return reload().then(onBack); // 章已删：重拉快照后退出阅读页回列表
            });
          },
        }) : null,
        delOutlineOpen ? h(ConfirmModal, {
          title: tt("outline.deleteBtn"),
          text: tf("src.confirmText", { rel: "outlines/" + stem + ".md" }),
          onCancel: function () { setDelOutlineOpen(false); },
          onConfirm: function () {
            return apiPost("file-delete", { path: wsPath, rel: "outlines/" + stem + ".md" }).then(function () {
              setDelOutlineOpen(false);
              return reload().then(function () { return loadDetail(file); }); // 章纲栏熄灭、空态亮出
            });
          },
        }) : null);
    }

    // ── 书稿元信息编辑表单（概览「编辑」按钮展开）：可视化 project.yml 平
    // 键并保存。mode/phase 走枚举下拉，自由文本走输入框；保存走 project-save
    // 路由（服务端校验 + 保注释改写），成功后重拉快照并经 onDone 退出编辑态。
    // 表单初值（与磁盘真值同源）：首次载入与 409 重置共用同一形状。
    function settingsFormOf(project) {
      project = project || {};
      return {
        title: project.title || "", author: project.author || "", genre: project.genre || "",
        length: project.length || "", language: project.language || "zh",
        phase: PHASES.indexOf(project.phase) !== -1 ? project.phase : "idea",
        mode: project.mode || "ai-draft",
        description: project.description || "",
      };
    }
    // 快照 root 与工作区 path 同源但形态可能有差（尾斜杠等），比对前归一。
    function normRoot(s) { return String(s || "").replace(/[\\/]+$/, ""); }
    function ProjectMetaForm(props) {
      var snap = props.snap;
      var wsPath = props.wsPath;
      var reload = props.reload;
      var onDone = props.onDone;
      var project = snap.project || {};
      var _f = useState(function () { return settingsFormOf(project); }), form = _f[0], setForm = _f[1];
      // 保存基线：表单载入时的 project.yml 指纹（snap.project_hash）。服务端
      // 拿它检测表单载入后的外部改动（作者手改 / agent 推进 phase），命中即
      // 409 拒写——没有它，保存会静默覆盖同名键、丢掉人工改动。
      var baseHashRef = useRef(snap && typeof snap.project_hash === "string" ? snap.project_hash : null);
      // 409 后的一次性重置标记：reload 带回新快照时把表单与基线放回磁盘真值。
      // 只在保存失败路径置位——顶栏刷新等其他 reload 不碰正在编辑的表单。
      var pendingResetRef = useRef(false);
      useEffect(function () {
        var hash = snap && typeof snap.project_hash === "string" ? snap.project_hash : null;
        if (pendingResetRef.current) {
          pendingResetRef.current = false;
          setForm(settingsFormOf(snap && snap.project));
          baseHashRef.current = hash;
          return;
        }
        // 空闲跟随：快照确属当前工作区（root 对得上，跨工作区切换的在途旧
        // 快照不认）且表单未被用户动过（与磁盘逐键同值）时，把基线对齐本快照
        // ——本组件不随工作区切换重挂，基线若还攥着旧工作区的 hash，保存必被
        // 自家 409 拦住（假冲突）。用户已编辑则不打扰，外部改动由保存 409 兜底。
        if (!snap || !snap.found || normRoot(snap.root) !== normRoot(wsPath)) return;
        var disk = settingsFormOf(snap.project);
        for (var k in disk) {
          if (String(form[k]) !== String(disk[k])) return;
        }
        baseHashRef.current = hash;
      }, [snap, wsPath]);
      var _b = useState(false), busy = _b[0], setBusy = _b[1];
      var _e = useState(""), saveErr = _e[0], setSaveErr = _e[1];
      // 脏检查：表单与磁盘初值（进入编辑态时的 project 快照）逐键比对，任一
      // 不同即脏——取消退出确认与 Shell 切 tab 拦截共用。上报卸载即清零。
      var diskForm = settingsFormOf(project);
      var dirty = (function () {
        for (var k in diskForm) { if (String(form[k]) !== String(diskForm[k])) return true; }
        return false;
      })();
      useEffect(function () {
        DIRTY_EXIT.dirty = dirty;
        return function () { DIRTY_EXIT.dirty = false; };
      });
      function set(k, v) { setForm(Object.assign({}, form, (function () { var o = {}; o[k] = v; return o; })())); }
      function save() {
        if (busy) return;
        if (!String(form.title || "").trim()) { setSaveErr(tt("novel.titleRequired")); return; }
        setBusy(true); setSaveErr("");
        // 失败经卡内 saveErr 呈现（silent 抑制 apiPost 同文 toast）；成功提示仍走 toast。
        apiPost("project-save", { path: wsPath, values: form, base_hash: baseHashRef.current }, { silent: true }).then(function (res) {
          // 写后指纹即下一轮基线：不等 reload 快照就先接住——连续两次保存时
          // 第二次若还回传载入时的旧指纹，会被自家 409 拦住（假冲突）。
          if (res && typeof res.project_hash === "string") baseHashRef.current = res.project_hash;
          return reload();
        }).catch(function (err) {
          setSaveErr(err.message);
          // 409 = project.yml 在表单载入后被外部改过：重拉快照并一次性把表单
          // 放回磁盘真值，别让用户在过期基线上继续盲改。其他失败（网络抖动
          // 等）不动表单，保留正在编辑的内容。
          if (err && err.status === 409) {
            pendingResetRef.current = true;
            reload();
          }
        }).finally(function () { setBusy(false); });
      }
      function field(label, key, placeholder, textarea) {
        var value = form[key] || "";
        return h("label", { className: "myt-setField" },
          h("span", { className: "myt-setFieldLabel" }, label),
          textarea
            ? h("textarea", { className: "myt-setInput myt-setArea", rows: 3, placeholder: placeholder, value: value,
                onChange: function (e) { set(key, e.target.value); } })
            : h("input", { type: "text", className: "myt-setInput", placeholder: placeholder, value: value,
                onChange: function (e) { set(key, e.target.value); } }));
      }
      function picker(label, key, opts) {
        var value = form[key] || "";
        return h("label", { className: "myt-setField" },
          h("span", { className: "myt-setFieldLabel" }, label),
          h("select", { className: "myt-setInput myt-setSelect", value: value, onChange: function (e) { set(key, e.target.value); } },
            opts.map(function (o) { return h("option", { key: o[0], value: o[0] }, o[1]); })));
      }
      function cancel() {
        if (busy) return; // 保存在途不许退出：避免卸载后 setState
        if (dirty && !window.confirm(tt("common.dirtyExit"))) return; // 脏退出先确认
        onDone();
      }
      return h("div", { className: "myt-stack" },
        h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" },
            h("h3", { className: "myt-cardTitle" }, tt("novel.metaTitle")),
            h("span", { className: "myt-muted" }, tt("novel.metaNote"))),
          h("div", { className: "myt-setGrid" },
            field(tt("novel.fTitle"), "title", tt("novel.titlePh")),
            field(tt("novel.fAuthor"), "author", tt("novel.authorPh")),
            field(tt("novel.fGenre"), "genre", tt("novel.genrePh")),
            field(tt("novel.fLength"), "length", tt("novel.lengthPh")),
            picker(tt("novel.fLanguage"), "language", [["zh", "中文"], ["en", "English"], ["ja", "日本語"]]),
            picker(tt("novel.fPhase"), "phase", PHASES.map(function (p) { return [p, tt("phase." + p)]; })),
            picker(tt("novel.fMode"), "mode", [["ai-draft", tt("mode.aiDraft")], ["co-write", tt("mode.coWrite")], ["author-draft", tt("mode.authorDraft")]]),
            field(tt("novel.fDesc"), "description", tt("novel.descPh"), true))),
        saveErr ? h(ErrorStrip, { text: saveErr }) : null,
        h("div", { className: "myt-setActions" },
          h("button", { type: "button", className: "myt-btn", disabled: busy, onClick: cancel },
            tt("novel.cancel")),
          h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: busy, onClick: save },
            busy ? tt("novel.saving") : tt("novel.save"))));
    }

    // ── 章节 tab：状态筛选 pills + 表格 + 行抽屉（正文阅读/编辑 + 五维 + 流转）────
    var FIVE_DIMS = [
      ["cognitive_frame", tt("dim.cognitiveFrame")], ["emotional_anchor", tt("dim.emotionalAnchor")], ["world_texture", tt("dim.worldTexture")],
      ["suspense", tt("dim.suspense")], ["interpersonal_tension", tt("dim.interpersonalTension")],
    ];
    // 章纲对照栏（五期）：outline 非空时渲染可折叠原文（默认展开，样式与正文
    // 区分）；共享常量避免重渲染时折叠态意外重置——组件随抽屉挂载，切章即重
    // 挂回默认展开。0.1.19 起带编辑钩子（editor 由 ChapterReader 注入，null =
    // 只读）：编辑态整段 textarea 替换 MdView，保存走 outline-save（hash 旧版
    // 检测）；无章纲不给编辑入口（v1 不做面板新建章纲文件）。
    function OutlinePanel(props) {
      var outline = props.outline;
      var ed = props.editor || null; // { active, draft, busy, err, start, change, cancel, save }
      var _op = useState(true), openState = _op[0], setOpen = _op[1];
      var open = ed !== null && ed.active === true ? true : openState; // 编辑态强制展开
      var body = outline && typeof outline.body === "string" && outline.body.trim() !== "" ? outline.body : tt("outline.empty");
      return h("div", { className: "myt-outlinePanel" },
        h("button", {
          type: "button", className: "myt-outlineHead",
          "aria-expanded": open ? "true" : "false",
          title: open ? tt("outline.collapseTip") : tt("outline.expandTip"),
          onClick: function () { setOpen(!openState); },
        },
          h("span", { className: "myt-outlineTitle" }, tt("outline.title")),
          typeof (outline && outline.words) === "number" ? h("span", { className: "myt-outlineWords" }, tf("common.charCount", { n: fmtNum(outline.words) })) : null,
          // 编辑入口：head 是 <button>，里面不能再套 button——span + role 补键盘语义
          ed !== null && !ed.active ? h("span", {
            className: "myt-outlineEditBtn", role: "button", tabIndex: 0,
            title: tt("outline.editTip"), "aria-label": tt("outline.editTip"),
            onClick: function (e) { e.stopPropagation(); ed.start(); },
            onKeyDown: function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); ed.start(); } },
          }, ic("IconEditOutlineRegular", 12), tt("reader.edit")) : null,
          // 删除章纲（0.1.20 写面）：同 head-span 形态；确认弹层由 ChapterReader 渲染。
          props.onDelete && ed !== null && !ed.active ? h("span", {
            className: "myt-outlineEditBtn myt-outlineDelBtn", role: "button", tabIndex: 0,
            title: tt("outline.deleteBtn"), "aria-label": tt("outline.deleteBtn"),
            onClick: function (e) { e.stopPropagation(); props.onDelete(); },
            onKeyDown: function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); props.onDelete(); } },
          }, tt("outline.deleteBtn")) : null,
          h("span", { className: "myt-outlineChevron", "aria-hidden": "true" },
            ic(open ? "IconChevronDownOutlineRegular" : "IconChevronRightOutlineRegular", 14))),
        open ? (ed !== null && ed.active
          ? h("div", { className: "myt-outlineEdit" },
              h("textarea", {
                className: "myt-setInput myt-setArea myt-outlineArea", rows: 10, spellCheck: false,
                value: ed.draft, onChange: function (e) { ed.change(e.target.value); },
              }),
              h("div", { className: "myt-editHint" }, tt("outline.editHint")),
              ed.err ? h(ErrorStrip, { text: ed.err }) : null,
              ed.conflict ? h("div", { className: "myt-setActions" },
                h("button", { type: "button", className: "myt-btn", disabled: ed.busy, onClick: ed.drop }, tt("edit.conflictDrop")),
                h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: ed.busy, onClick: ed.rebase }, tt("edit.conflictKeep"))) : null,
              h("div", { className: "myt-setActions" },
                h("button", { type: "button", className: "myt-btn", disabled: ed.busy, onClick: ed.cancel }, tt("novel.cancel")),
                h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: ed.busy, onClick: ed.save }, ed.busy ? tt("novel.saving") : tt("reader.save"))))
          : h(MdView, { text: body, className: "myt-outlineBody" })) : null);
    }
    // 弹层门户：portal 进所属实例根（InstanceScope 提供的 DOM 节点），弹层
    // absolute inset:0 铺满实例、居中基准随实例走——多实例并存（中栏 overlay
    // 与右侧栏 tab 同屏）互不干扰。旧方案 portal 到 document.body + fixed，
    // 靠全局 --myt-anchor-*/--myt-mask-* 变量描述锚区（多实例互踩），且中栏
    // transform/overflow 会把 fixed 劫持成相对自身并连同裁剪（桌面端「点了
    // 没反应」实测病灶）。取不到门户目标（老宿主无 createPortal / provider
    // 缺位）退回原地渲染：absolute 相对最近定位祖先，行为可接受。
    var InstanceContext = React.createContext ? React.createContext(null) : null;
    // 实例作用域：每份面板挂载（overlay 容器 / 右侧栏 tab 正文）包一层，把
    // 根 DOM 节点作为弹层门户目标发给子树；首帧 el 未就绪先渲染空根，ref
    // 回调触发二渲染后再放行 children。
    function InstanceScope(props) {
      var _el = useState(null), el = _el[0], setEl = _el[1];
      return h(InstanceContext.Provider, { value: el },
        h("div", { ref: setEl, className: props.className },
          el ? props.children : null));
    }
    function MaskPortal(props) {
      var target = useContext && InstanceContext ? useContext(InstanceContext) : null;
      var node = h("div", props);
      if (ReactDOMClient && typeof ReactDOMClient.createPortal === "function" && target) {
        return ReactDOMClient.createPortal(node, target);
      }
      return node;
    }

    // ── 章纲全文弹层（0.1.15）：按单写作的孤儿章纲行点击展开——GET outline
    // 路由取全文，MdView 渲染，words 一并显示；加载中/失败给简单文案，失败
    // 态可重试。请求序号防快速开关弹层时的过期响应（对照 ChapterReader）。──
    function OutlineModal(props) {
      var wsPath = props.wsPath;
      var file = props.file;
      var onClose = props.onClose;
      var _d = useState(null), detail = _d[0], setDetail = _d[1]; // {loading, data, err}
      var seqRef = useRef(0);
      var load = useCallback(function (f) {
        var seq = ++seqRef.current;
        if (!f) { setDetail(null); return; }
        setDetail({ loading: true, data: null, err: "" });
        apiGet("outline", { path: wsPath, file: f }).then(function (d) {
          if (seq !== seqRef.current) return; // 过期响应：弹层已换文件/关闭，丢弃
          setDetail({ loading: false, data: d, err: "" });
        }).catch(function (err) {
          if (seq !== seqRef.current) return;
          setDetail({ loading: false, data: null, err: err.message });
        });
      }, [wsPath]);
      useEffect(function () { load(file); }, [file, load]);
      var words = detail && detail.data && typeof detail.data.words === "number" ? detail.data.words : null;
      return h(MaskPortal, {
        className: "myt-modalMask",
        onMouseDown: function (e) { if (e.target === e.currentTarget) onClose(); },
      },
        h("div", { className: "myt-modalCard", role: "dialog", "aria-modal": "true", "aria-label": tt("outline.modalAria") },
          h("div", { className: "myt-modalHead" },
            h("h2", { className: "myt-modalTitle" }, props.title || file),
            h("div", { className: "myt-heroMeta" },
              words !== null ? h("span", { className: "myt-outlineWords" }, tf("common.charCount", { n: fmtNum(words) })) : null,
              h("button", { type: "button", className: "myt-closeBtn", "aria-label": tt("outline.closeAria"), onClick: onClose }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×")))),
          h("div", { className: "myt-modalBody" },
            !detail || detail.loading ? h("div", { className: "myt-muted" }, tt("outline.loading"))
              : detail.err ? h(ErrorStrip, { text: tf("outline.loadFailed", { msg: detail.err }), onRetry: function () { load(file); } })
                : h(MdView, { text: (detail.data && detail.data.body) || tt("outline.empty"), className: "myt-outlineBody" }))));
    }

    // ── 受管文件通用弹层三件套（0.1.20「全量可编辑写面」）────────────────────
    // 新建实体卡的预填模板（服务端只验形状，内容由客户端模板兜底——spec 各
    // 文件的最小骨架；数据文件按约定中文书写，不随界面语言切换）。
    var MANAGED_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/; // 与服务端 managedRelCheck 同一条正则
    var TPL_CHARACTER = "---\nname: \nrole: supporting\n---\n\n";
    var TPL_WORLD = "---\ncategory: 地点\n---\n\n";
    var TPL_SCIENCE = "---\nlabel: known\n---\n\n";
    function outlineTemplateOf(ch, stem) {
      var num = ch && ch.num ? ch.num : ((stem.match(/c(\d+)/i) || [])[1] || "?");
      var title = ch && ch.title ? " " + ch.title : "";
      return "# 第" + num + "章" + title + " 章纲\n\n- 本章目标：\n- 节拍：\n- 出场角色：\n- 需埋/需收伏笔：\n- 与前章接口：\n";
    }
    // 各 tab 复用的「编辑源文件 / 删除文件」小按钮：title 点名文件路径，
    // 删除走红色按钮（确认弹层由调用方持 state 渲染）。
    function srcEditBtn(rel, onOpen) {
      return h("button", {
        type: "button", className: "myt-btn",
        title: tf("src.editSourceTip", { rel: rel }), "aria-label": tf("src.editSourceTip", { rel: rel }),
        onClick: onOpen,
      }, ic("IconEditOutlineRegular", 13), tt("src.editSource"));
    }
    function srcDeleteBtn(rel, onAsk) {
      return h("button", {
        type: "button", className: "myt-btn myt-btnDanger",
        title: tf("src.deleteTip", { rel: rel }), "aria-label": tf("src.deleteTip", { rel: rel }),
        onClick: onAsk,
      }, tt("src.deleteFile"));
    }
    // 编辑既有受管文件全文。打开即 GET file-source（请求序号防快速开关时的
    // 过期响应，对照 ChapterReader）；保存 POST file-save 带 base_hash 基线，
    // 409 = 编辑期间文件被外部改过——草稿绝不丢：保留草稿报冲突，亮两个出口
    // （放弃草稿载入磁盘版 / 基于磁盘最新版重改），别让用户在过期基线上盲改
    // 也不许静默覆盖草稿。关闭统一走脏检查，未保存草稿先确认。成功后关弹层
    // 并触发调用方 reload（快照重算），成功提示走 apiPost 的 toast 通道。
    function SourceEditorModal(props) {
      var title = props.title;
      var rel = props.rel;
      var wsPath = props.wsPath;
      var onClose = props.onClose;
      var onSaved = props.onSaved;
      var _d = useState(null), detail = _d[0], setDetail = _d[1]; // { data, err }
      var _dr = useState(""), draft = _dr[0], setDraft = _dr[1];
      var _b = useState(false), busy = _b[0], setBusy = _b[1];
      var _e = useState(""), err = _e[0], setErr = _e[1];
      var _c = useState(false), conflict = _c[0], setConflict = _c[1];
      var seqRef = useRef(0);
      // 脏检查基线 = detail.data.text：拉取/重基线都随 data 一致更新，草稿是否
      // 偏离磁盘原文直接可比。上报 DIRTY_EXIT 供 Shell 切 tab 拦截，卸载清零。
      var dirty = !!detail && !!detail.data && draft !== ((detail.data && detail.data.text) || "");
      useEffect(function () {
        DIRTY_EXIT.dirty = dirty;
        return function () { DIRTY_EXIT.dirty = false; };
      });
      function close() {
        if (dirty && !window.confirm(tt("common.dirtyExit"))) return; // 脏退出先确认
        onClose();
      }
      var load = useCallback(function () {
        var seq = ++seqRef.current;
        setDetail(null); setErr(""); setConflict(false);
        apiGet("file-source", { path: wsPath, rel: rel }).then(function (d) {
          if (seq !== seqRef.current) return;
          setDetail({ data: d, err: "" });
          setDraft(d && typeof d.text === "string" ? d.text : "");
        }).catch(function (e2) {
          if (seq !== seqRef.current) return;
          setDetail({ data: null, err: e2 && e2.message ? e2.message : tt("common.unknownErr") });
        });
      }, [wsPath, rel]);
      useEffect(function () { load(); }, [load]);
      function save() {
        if (busy || !detail || !detail.data) return;
        setBusy(true); setErr("");
        // 失败经卡内 err 呈现（silent 抑制 apiPost 同文 toast）；成功提示仍走 toast。
        apiPost("file-save", { path: wsPath, rel: rel, text: draft, base_hash: detail.data.hash }, { silent: true }).then(function () {
          onClose();
          if (onSaved) onSaved();
        }).catch(function (e2) {
          if (e2 && e2.status === 409) {
            // 草稿绝不丢：报冲突并亮两个出口（见顶部注释），不再静默 load 覆盖。
            setConflict(true);
            setErr(tf("edit.conflict409", { msg: e2.message }));
          } else setErr(e2 && e2.message ? e2.message : tt("common.unknownErr"));
        }).finally(function () { setBusy(false); });
      }
      // 409 出口①：放弃草稿——重拉磁盘真值回填（load 原行为）。
      function dropDraft() { setConflict(false); setErr(""); load(); }
      // 409 出口②：基于磁盘最新版重改——只换 detail 拿新 base_hash，草稿原样
      // 留在编辑器，改完再存即用新基线。
      function rebaseDraft() {
        var seq = ++seqRef.current;
        apiGet("file-source", { path: wsPath, rel: rel }).then(function (d) {
          if (seq !== seqRef.current) return;
          setDetail({ data: d, err: "" });
          setConflict(false); setErr("");
        }).catch(function (e3) {
          if (seq !== seqRef.current) return;
          setErr(e3 && e3.message ? e3.message : tt("common.unknownErr")); // 冲突态保留可重试
        });
      }
      return h(MaskPortal, {
          className: "myt-modalMask",
          onMouseDown: function (e) { if (e.target === e.currentTarget && !busy) close(); },
        },
        h("div", { className: "myt-modalCard myt-srcCard", role: "dialog", "aria-modal": "true", "aria-label": tt("src.modalAria") },
          h("div", { className: "myt-modalHead" },
            h("h2", { className: "myt-modalTitle" }, title),
            h("button", { type: "button", className: "myt-closeBtn", "aria-label": tt("src.closeAria"), onClick: close }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×"))),
          h("div", { className: "myt-modalBody" },
            h("div", { className: "myt-srcRel" }, rel),
            h("div", { className: "myt-muted myt-srcHint" }, tt("src.editHint")),
            !detail ? h("div", { className: "myt-muted" }, tt("src.loading"))
              : detail.err ? h(ErrorStrip, { text: tf("src.loadFailed", { msg: detail.err }), onRetry: load })
                : [
                    h("textarea", { key: "a", className: "myt-setInput myt-setArea myt-srcArea", rows: 16, spellCheck: false,
                      value: draft, onChange: function (e) { setDraft(e.target.value); } }),
                    err ? h(ErrorStrip, { key: "e", text: err }) : null,
                    conflict ? h("div", { key: "c", className: "myt-setActions" },
                      h("button", { type: "button", className: "myt-btn", disabled: busy, onClick: dropDraft }, tt("edit.conflictDrop")),
                      h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: busy, onClick: rebaseDraft }, tt("edit.conflictKeep"))) : null,
                    h("div", { key: "s", className: "myt-setActions" },
                      h("button", { type: "button", className: "myt-btn", disabled: busy, onClick: close }, tt("novel.cancel")),
                      h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: busy, onClick: save }, busy ? tt("novel.saving") : tt("novel.save"))),
                  ])));
    }
    // 新建受管 md 实体卡（角色/设定/科学设定共用）：slug 客户端预校（与服务
    // 端同一条正则，错在敲键时就报），内容按模板预填可改；失败（409 已存在等）
    // 留在弹层内报错，草稿不丢——建卡是低频操作，丢一遍模板重填太伤。
    function CreateFileModal(props) {
      var title = props.title;
      var dir = props.dir;
      var template = props.template;
      var wsPath = props.wsPath;
      var onClose = props.onClose;
      var onSaved = props.onSaved;
      var _s = useState(""), slug = _s[0], setSlug = _s[1];
      var _t = useState(template), text = _t[0], setText = _t[1];
      var _b = useState(false), busy = _b[0], setBusy = _b[1];
      var _e = useState(""), err = _e[0], setErr = _e[1];
      var slugOk = MANAGED_SLUG_RE.test(slug);
      function create() {
        if (busy) return;
        if (!slugOk) { setErr(tt("src.slugInvalid")); return; }
        setBusy(true); setErr("");
        // 失败经卡内 err 呈现（silent 抑制 apiPost 同文 toast）；成功提示仍走 toast。
        apiPost("file-create", { path: wsPath, rel: dir + "/" + slug + ".md", text: text }, { silent: true }).then(function () {
          onClose();
          if (onSaved) onSaved();
        }).catch(function (e2) { setErr(e2 && e2.message ? e2.message : tt("common.unknownErr")); })
          .finally(function () { setBusy(false); });
      }
      return h(MaskPortal, {
          className: "myt-modalMask",
          onMouseDown: function (e) { if (e.target === e.currentTarget && !busy) onClose(); },
        },
        h("div", { className: "myt-modalCard", role: "dialog", "aria-modal": "true", "aria-label": title },
          h("div", { className: "myt-modalHead" },
            h("h2", { className: "myt-modalTitle" }, title),
            h("button", { type: "button", className: "myt-closeBtn", "aria-label": tt("src.closeAria"), onClick: onClose }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×"))),
          h("div", { className: "myt-modalBody" },
            h("label", { className: "myt-setField" },
              h("span", { className: "myt-setFieldLabel" }, tt("src.slugLabel")),
              h("input", { type: "text", className: "myt-setInput", placeholder: tt("src.slugPh"), value: slug, spellCheck: false,
                onChange: function (e) { setSlug(e.target.value); setErr(""); } })),
            h("div", { className: "myt-muted myt-srcHint" }, tt("src.createHint")),
            h("textarea", { className: "myt-setInput myt-setArea myt-srcArea", rows: 10, spellCheck: false,
              value: text, onChange: function (e) { setText(e.target.value); } }),
            err ? h(ErrorStrip, { text: err }) : null,
            h("div", { className: "myt-setActions" },
              h("button", { type: "button", className: "myt-btn", disabled: busy, onClick: onClose }, tt("novel.cancel")),
              h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: busy || slug === "", onClick: create }, busy ? tt("src.creating") : tt("src.create"))))));
    }
    // 删除二次确认（服务端不做二次确认，UI 层强制——删除不可逆，文案点名后
    // 悔靠 git、check 会标孤儿引用）。onConfirm 返回 promise，在途禁双击；
    // 成败提示走 apiPost 的 toast 通道。
    function ConfirmModal(props) {
      var title = props.title;
      var text = props.text;
      var onCancel = props.onCancel;
      var onConfirm = props.onConfirm;
      var _b = useState(false), busy = _b[0], setBusy = _b[1];
      function confirm() {
        if (busy) return;
        setBusy(true);
        Promise.resolve(onConfirm()).catch(function () {}).finally(function () { setBusy(false); });
      }
      return h(MaskPortal, {
          className: "myt-modalMask",
          onMouseDown: function (e) { if (e.target === e.currentTarget && !busy) onCancel(); },
        },
        h("div", { className: "myt-modalCard myt-confirmCard", role: "alertdialog", "aria-modal": "true", "aria-label": title },
          h("div", { className: "myt-modalHead" },
            h("h2", { className: "myt-modalTitle" }, title),
            h("button", { type: "button", className: "myt-closeBtn", "aria-label": tt("src.closeAria"), disabled: busy, onClick: onCancel }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×"))),
          h("div", { className: "myt-modalBody" },
            h("div", { className: "myt-confirmText" }, text),
            h("div", { className: "myt-setActions" },
              h("button", { type: "button", className: "myt-btn", disabled: busy, onClick: onCancel }, tt("novel.cancel")),
              h("button", { type: "button", className: "myt-btn myt-btnDanger", disabled: busy, onClick: confirm }, busy ? tt("src.deleting") : tt("src.confirmDelete"))))));
    }

    function ChaptersTab(props) {
      var snap = props.snap;
      var wsPath = props.wsPath;
      var reload = props.reload;
      var onOpen = props.onOpenChapter; // 行点击 → 整页阅读（PageShell.readerFile）
      var project = snap.project || {}; // 状态徽章悬停「在等谁」提示用（author-draft 待写章=等作者交稿）
      var _f = useState("all"), filter = _f[0], setFilter = _f[1];
      var chapters = snap.chapters || [];
      var rows = filter === "all" ? chapters : chapters.filter(function (c) { return c.status === filter; });
      var counts = snap.totals && snap.totals.byStatus ? snap.totals.byStatus : {};
      // 「按单写作」（五期）：state.outlines 与 chapters 联交——有章纲且
      // status=pending 的章，按章纲（卷-章号）序列出，共创模式的主工作清单。
      // 孤儿章纲（chapter 无对应章节文件）照列（0.1.15）：章纲先于正文是共
      // 创常态，未建章行挂「未建章」徽章，行点击看章纲全文、卡上「建章」一
      // 键落 pending 空章（建后走既有 pending 流转）。outlines 快照已按卷-章
      // 号升序，孤儿行与待写章直接保序混排。
      var outlines = snap.outlines || [];
      var chapterByFile = {};
      chapters.forEach(function (c) { chapterByFile[c.file] = c; });
      var writeOrder = [];
      outlines.forEach(function (ol) {
        var ch = ol && ol.chapter ? chapterByFile[ol.chapter] : null;
        if (ch && (ch.status || "pending") === "pending") writeOrder.push({ ch: ch, ol: ol });
        else if (!ch) writeOrder.push({ ol: ol }); // 孤儿章纲：正文未建也入清单
      });
      // 章纲全文弹层：outline 文件名，null 不渲染；建章 in-flight 的文件名。
      var _mo = useState(null), outlineModalFile = _mo[0], setOutlineModalFile = _mo[1];
      var _busy = useState(null), creatingFile = _busy[0], setCreatingFile = _busy[1];
      function createFromOutline(ol, e) {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation(); // 别触发行的弹层
        if (!ol || !ol.file || creatingFile) return;
        setCreatingFile(ol.file);
        // 成败提示走 apiPost 的 toast 通道；成功后重拉快照——新章节进表格、
        // 孤儿行按快照最新联交结果自然消失（与 chapter-status 流转同一模式）。
        apiPost("chapter-create", { path: wsPath, file: ol.file })
          .then(function () { return reload(); })
          .catch(function () {})
          .finally(function () { setCreatingFile(null); });
      }
      return h("div", { className: "myt-stack" },
        writeOrder.length ? h("div", { className: "myt-card myt-writeOrder" },
          h("div", { className: "myt-cardHead" },
            h("h3", { className: "myt-cardTitle" }, tt("chapters.writeQueue")),
            h("span", { className: "myt-boardCount" }, writeOrder.length)),
          h("div", { className: "myt-writeOrderList" }, writeOrder.map(function (item) {
            var ch = item.ch;
            var ol = item.ol;
            if (!ch) {
              // 孤儿章纲行：div 承担行点击（button 里不能再嵌 button），键盘
              // Enter/Space 与 role/tabIndex 补齐可达性。
              var busy = creatingFile === ol.file;
              return h("div", {
                key: "ol:" + ol.file, className: "myt-writeOrderRow", role: "button", tabIndex: 0,
                title: tt("chapters.outlineRowTip"),
                onClick: function () { setOutlineModalFile(ol.file); },
                onKeyDown: function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOutlineModalFile(ol.file); } },
              },
                h("span", { className: "myt-chPath" }, olWhere(ol) || ol.file),
                h("span", { className: "myt-noChapterBadge", title: tt("chapters.createTip") }, tt("chapters.noChapter")),
                ol && typeof ol.excerpt === "string" && ol.excerpt !== ""
                  ? h("span", { className: "myt-writeOrderExcerpt", title: ol.excerpt }, truncate(ol.excerpt, 60)) : null,
                ol && ol.words ? h("span", { className: "myt-wordsCell" }, tf("chapters.outlineWords", { n: fmtNum(ol.words) })) : null,
                h("button", {
                  type: "button", className: "myt-btn", disabled: creatingFile !== null,
                  title: tt("chapters.createTip"),
                  onClick: function (e) { createFromOutline(ol, e); },
                }, busy ? tt("chapters.creating") : tt("chapters.createBtn")));
            }
            return h("button", {
              key: ch.file, type: "button", className: "myt-writeOrderRow",
              title: tt("chapters.rowTip"),
              onClick: function () { onOpen(ch.file); },
            },
              h("span", { className: "myt-chPath" }, chWhere(ch) || ch.file),
              h("span", { className: "myt-chTitle" }, orDash(ch.title)),
              statusBadge(ch.status, project.mode),
              ol && typeof ol.excerpt === "string" && ol.excerpt !== ""
                ? h("span", { className: "myt-writeOrderExcerpt", title: ol.excerpt }, truncate(ol.excerpt, 60)) : null,
              ol && ol.words ? h("span", { className: "myt-wordsCell" }, tf("chapters.outlineWords", { n: fmtNum(ol.words) })) : null);
          }))) : null,
        h("div", { className: "myt-filterRow" },
          [{ k: "all", label: tt("chapters.all"), n: chapters.length }].concat(STATUS_FLOW.map(function (s) {
            return { k: s, label: tt("status." + s), n: counts[s] || 0 };
          })).map(function (f) {
            return h("button", {
              key: f.k, type: "button", className: "myt-filterPill",
              "data-active": filter === f.k ? "true" : undefined,
              onClick: function () { setFilter(f.k); },
            }, f.label + " " + f.n);
          })),
        rows.length ? h("div", { className: "myt-tableWrap" },
          h("table", { className: "myt-table" },
            h("thead", null, h("tr", null,
              h("th", null, tt("chapters.thVolume")), h("th", null, tt("chapters.thTitle")), h("th", null, tt("chapters.thStatus")), h("th", null, tt("chapters.thWords")), h("th", null, tt("chapters.thSummary")))),
            h("tbody", null, rows.map(function (ch) {
              return h("tr", { key: ch.file, onClick: function () { onOpen(ch.file); }, title: tt("chapters.rowReadTip") },
                h("td", null, h("span", { className: "myt-chPath" }, chWhere(ch) || "—")),
                h("td", null, h("span", { className: "myt-chTitle" }, orDash(ch.title))),
                h("td", null, statusBadge(ch.status, project.mode)),
                h("td", null, h("span", { className: "myt-wordsCell" }, fmtNum(ch.words))),
                h("td", null, h("div", { className: "myt-summaryCell myt-muted" }, orDash(ch.summary))));
            }))))
          : (chapters.length ? h(Empty, { text: tt("chapters.emptyFiltered") }) : h(Empty, { text: outlines.length ? tt("chapters.emptyWithOutlines") : tt("chapters.empty") })),
        outlineModalFile ? h(OutlineModal, {
          wsPath: wsPath,
          file: outlineModalFile,
          // 弹层标题用「卷-章」定位（对照 olWhere 显示格式），解析不了退文件名
          title: (function () {
            for (var i = 0; i < outlines.length; i++) { if (outlines[i].file === outlineModalFile) return olWhere(outlines[i]) || outlines[i].file; }
            return outlineModalFile;
          })(),
          onClose: function () { setOutlineModalFile(null); },
        }) : null);
    }

    // ── 角色 tab：卡墙 + 全卡弹层 ───────────────────────────────────────────
    var CHAR_FULL_ROWS = [
      ["age", tt("char.field.age")], ["gender", tt("char.field.gender")], ["appearance", tt("char.field.appearance")], ["personality", tt("char.field.personality")],
      ["background", tt("char.field.background")], ["motivation", tt("char.field.motivation")], ["arc", tt("char.field.arc")],
      ["psychology", tt("char.field.psychology")],
    ];
    function CharactersTab(props) {
      var characters = props.snap.characters || [];
      var wsPath = props.wsPath;
      var reload = props.reload;
      var _m = useState(null), modalFile = _m[0], setModalFile = _m[1];
      // 受管文件三态：编辑 rel / 新建弹层开关 / 删除确认 rel（0.1.20 写面）。
      var _src = useState(null), srcRel = _src[0], setSrcRel = _src[1];
      var _new = useState(false), createOpen = _new[0], setCreateOpen = _new[1];
      var _del = useState(null), delRel = _del[0], setDelRel = _del[1];
      var modal = null;
      for (var i = 0; i < characters.length; i++) { if (characters[i].file === modalFile) { modal = characters[i]; break; } }
      return h("div", { className: "myt-stack" },
        h("div", { className: "myt-cardHead" },
          h("h3", { className: "myt-cardTitle" }, tt("tabs.characters")),
          h("span", { className: "myt-boardCount" }, characters.length),
          h("button", { type: "button", className: "myt-btn", onClick: function () { setCreateOpen(true); } }, tt("char.createBtn"))),
        characters.length ? h("div", { className: "myt-charWall" }, characters.map(function (c) {
          return h("button", { key: c.file, type: "button", className: "myt-card myt-charCard", onClick: function () { setModalFile(c.file); } },
            h("div", { className: "myt-charHead" },
              h("span", { className: "myt-charName" }, orDash(c.name)),
              roleBadge(c.role)),
            h("div", { className: "myt-charMeta" },
              [c.age !== null && c.age !== undefined ? tf("char.years", { n: c.age }) : null, c.gender || null].filter(Boolean).join(" · ") || "—"),
            c.personality ? h("div", { className: "myt-charLine" }, h("span", { className: "myt-charLabel" }, tt("char.linePersonality")), truncate(c.personality, 60)) : null,
            c.motivation ? h("div", { className: "myt-charLine" }, h("span", { className: "myt-charLabel" }, tt("char.lineMotivation")), truncate(c.motivation, 60)) : null);
        })) : h(Empty, { text: tt("char.empty") }),
        modal ? h(MaskPortal, {
          className: "myt-modalMask",
          onMouseDown: function (e) { if (e.target === e.currentTarget) setModalFile(null); },
        },
          h("div", { className: "myt-modalCard", role: "dialog", "aria-modal": "true", "aria-label": tt("char.modalAria") },
            h("div", { className: "myt-modalHead" },
              h("h2", { className: "myt-modalTitle" }, orDash(modal.name)),
              h("div", { className: "myt-heroMeta" },
                roleBadge(modal.role),
                h("button", { type: "button", className: "myt-closeBtn", "aria-label": tt("char.closeAria"), onClick: function () { setModalFile(null); } }, h("span", { className: "myt-closeGlyph", "aria-hidden": "true" }, "×")))),
            h("div", { className: "myt-modalBody" },
              CHAR_FULL_ROWS.map(function (row) {
                return h("div", { key: row[0], className: "myt-kvRow" },
                  h("span", { className: "myt-kvKey" }, row[1]),
                  h("span", { className: "myt-kvVal" }, orDash(modal[row[0]])));
              }),
              h("div", { className: "myt-kvRow" },
                h("span", { className: "myt-kvKey" }, tt("char.markers")),
                h("span", { className: "myt-kvVal myt-tagRow" },
                  (modal.markers || []).length
                    ? modal.markers.map(function (m, i) { return h("span", { key: i, className: "myt-markerTag" }, m); })
                    : "—")),
              h("div", { className: "myt-kvRow" },
                h("span", { className: "myt-kvKey" }, tt("char.file")),
                h("span", { className: "myt-kvVal" }, modal.file || "—")),
              // 源文件直达（0.1.20 写面）：rel 由快照 basename 拼目录前缀。
              h("div", { className: "myt-setActions" },
                h("button", { type: "button", className: "myt-btn", onClick: function () { setSrcRel("characters/" + modal.file); } },
                  ic("IconEditOutlineRegular", 13), tt("src.editSource")),
                h("button", { type: "button", className: "myt-btn myt-btnDanger", onClick: function () { setDelRel("characters/" + modal.file); } },
                  tt("src.deleteFile")))))) : null,
        srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null,
        createOpen ? h(CreateFileModal, { title: tt("char.createBtn"), dir: "characters", template: TPL_CHARACTER, wsPath: wsPath, onClose: function () { setCreateOpen(false); }, onSaved: reload }) : null,
        delRel ? h(ConfirmModal, {
          title: tf("src.deleteTip", { rel: delRel }),
          text: tf("src.confirmText", { rel: delRel }),
          onCancel: function () { setDelRel(null); },
          onConfirm: function () {
            return apiPost("file-delete", { path: wsPath, rel: delRel }).then(function () {
              setDelRel(null);
              if (modalFile && "characters/" + modalFile === delRel) setModalFile(null); // 删的是打开中的卡：详情弹层一并收
              return reload();
            });
          },
        }) : null);
    }

    // ── 伏笔 tab：四列看板（列头计数 + 推进按钮 + priority 色点）────────────
    function ForeshadowsTab(props) {
      var snap = props.snap;
      var reload = props.reload;
      var wsPath = props.wsPath;
      var _b = useState(null), busyId = _b[0], setBusyId = _b[1]; // 在途伏笔 id
      function setStatus(fs, status) {
        if (busyId) return;
        setBusyId(fs.id);
        apiPost("foreshadow-status", { path: wsPath, id: fs.id, status: status })
          .then(reload).catch(function () {}).finally(function () { setBusyId(null); });
      }
      var list = snap.foreshadows || [];
      // 伏笔台账源文件直达（0.1.20 写面）：foreshadows.yml 整文件可编辑。
      var _src = useState(null), srcRel = _src[0], setSrcRel = _src[1];
      return h("div", { className: "myt-stack" },
        h("div", { className: "myt-cardHead" },
          h("h3", { className: "myt-cardTitle" }, tt("tabs.foreshadows")),
          srcEditBtn("foreshadows.yml", function () { setSrcRel("foreshadows.yml"); })),
        list.length ? h("div", { className: "myt-board" }, FS_ORDER.map(function (col) {
          var items = list.filter(function (f) { return (f.status || "planted") === col; });
          return h("div", { key: col, className: "myt-boardCol" },
            h("div", { className: "myt-boardHead" },
              h("span", { className: "myt-boardTitle" }, tt("foreshadow." + col)),
              h("span", { className: "myt-boardCount" }, items.length)),
            items.map(function (fs, i) {
              var next = FS_FLOW[col] || null;
              var busy = busyId === fs.id;
              // status 行缺失（服务端要求每条恰一处 status，写必 409）：禁用流
              // 转/弃用按钮，降级为只读展示并给提示，避免「可点但必失败」。
              var noStatus = !fs.status;
              var noWrite = !fs.id || noStatus;
              var noWriteTip = !fs.id
                ? tt("foreshadow.noIdTip")
                : tt("foreshadow.noStatusTip");
              var chRange = [fs.planted_chapter || tt("foreshadow.plantedUnmarked"), fs.expected_resolve].filter(Boolean).join(" → ");
              // key 索引兜底：无 id 且标题重复时 id||title 相撞会丢行
              return h("div", { key: fs.id || (fs.title + ":" + i), className: "myt-fsCard" },
                h("div", { className: "myt-fsTitle" },
                  priDot(fs.priority), h("span", null, orDash(fs.title) || orDash(fs.id)),
                  // 回填徽章（五期账本回填）：区别于写前规划条目，悬浮见来源。
                  fs.source === "backfill" ? h("span", { className: "myt-backfillBadge", title: tt("foreshadow.backfillTip") }, tt("foreshadow.backfill")) : null,
                  noStatus ? h("span", { className: "myt-fsNoStatus", title: noWriteTip }, tt("foreshadow.missingStatus")) : null),
                h("div", { className: "myt-fsMeta" },
                  h("span", null, col === "resolved" && fs.resolved_chapter ? tf("foreshadow.resolvedAt", { ch: fs.resolved_chapter }) : chRange),
                  fs.priority && fs.priority !== "normal" ? h("span", null, tf("foreshadow.priorityLabel", { pri: ["high", "low", "normal"].indexOf(fs.priority) !== -1 ? tt("pri." + fs.priority) : fs.priority })) : null),
                fs.notes ? h("div", { className: "myt-fsNotes", title: fs.notes }, fs.notes) : null,
                h("div", { className: "myt-fsActions" },
                  next ? h("button", { type: "button", className: "myt-btn", disabled: busy || noWrite, title: noWriteTip, onClick: function () { setStatus(fs, next); } }, busy ? tt("foreshadow.advancing") : (col === "planted" ? tt("foreshadow.advance") : tt("foreshadow.resolve"))) : null,
                  col !== "resolved" && col !== "abandoned"
                    ? h("button", { type: "button", className: "myt-btn myt-btnDanger", disabled: busy || noWrite, title: noWriteTip, onClick: function () { setStatus(fs, "abandoned"); } }, tt("foreshadow.abandon")) : null));
            }),
            items.length ? null : h("div", { className: "myt-muted" }, tt("foreshadow.colEmpty")));
        })) : h(Empty, { text: tt("foreshadow.empty") }),
        srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null);
    }

    // ── 时间线 tab：垂直轴 + importance 点位（1-5 → 大小/深浅）──────────────
    function TimelineTab(props) {
      var items = (props.snap.timeline || []).slice();
      var wsPath = props.wsPath;
      var reload = props.reload;
      // 时间线账本源文件直达（0.1.20 写面）：空态也保留入口——账本空不等于
      // 不可编辑，恰恰是第一条要从这里写进去。
      var _src = useState(null), srcRel = _src[0], setSrcRel = _src[1];
      var head = h("div", { className: "myt-cardHead" },
        h("h3", { className: "myt-cardTitle" }, tt("tabs.timeline")),
        srcEditBtn("timeline.yml", function () { setSrcRel("timeline.yml"); }));
      if (items.length) {
        items.sort(function (a, b) { return String(a.year || "").localeCompare(String(b.year || ""), "zh-CN", { numeric: true }); });
      }
      if (!items.length) {
        return h("div", { className: "myt-stack" },
          head,
          h(Empty, { text: tt("timeline.empty") }),
          srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null);
      }
      return h("div", { className: "myt-stack" },
        head,
        h("div", { className: "myt-card" },
        h("div", { className: "myt-timeline" }, items.map(function (t, i) {
          var imp = Math.min(5, Math.max(1, typeof t.importance === "number" ? t.importance : 3));
          return h("div", { key: i, className: "myt-tlRow" },
            h("div", { className: "myt-tlYear" }, orDash(t.year)),
            h("div", { className: "myt-tlAxis" }, h("span", { className: "myt-tlDot", "data-imp": String(imp), title: tf("timeline.importance", { n: imp }) })),
            h("div", { className: "myt-tlCard" },
              h("div", { className: "myt-tlTitle" }, orDash(t.title)),
              t.description ? h("div", { className: "myt-tlDesc" }, t.description) : null,
              t.chapter ? h("div", { className: "myt-tlChapter" }, tf("timeline.linkedChapter", { ch: t.chapter })) : null));
        }))),
        srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null);
    }

    // ── 设定 tab：world 按 category 分组 + science 三色标签 ─────────────────
    // ── 写作风格 tab：novel/style.md 基准的查看与编辑（写手/大纲师/审校共同
    // 遵守）。挂载/换工作区时 GET style 按需拉取（请求序号防过期响应，对照
    // OverviewTab 的 check effect）；视图态 MdView 渲染全文，缺失时空态卡用
    // 插件模板预填创建；编辑态整文件保存（style-save 携 base_hash，409 人工
    // 改动保护链路：成功接写后新指纹防连续保存假冲突；409 草稿绝不丢——保留
    // 草稿报冲突，亮「载入磁盘版 / 基于最新版重改」两个出口，同 ChapterReader）。
    function StyleTab(props) {
      var wsPath = props.wsPath;
      var _st = useState(null), st = _st[0], setSt = _st[1]; // {loading, data, err}
      var seqRef = useRef(0);
      // 编辑态：draft 为 null = 视图态；字符串 = 编辑中的全文。draftHash 是
      // 进入编辑态（或上次保存成功）时的磁盘指纹，保存时作 base_hash 回传。
      var _dr = useState(null), draft = _dr[0], setDraft = _dr[1];
      var _dh = useState(null), draftHash = _dh[0], setDraftHash = _dh[1];
      var _er = useState(""), editErr = _er[0], setEditErr = _er[1];
      var _b = useState(false), busy = _b[0], setBusy = _b[1];
      // 409 冲突态：true 时编辑区亮出「载入磁盘版 / 基于最新版重改」两个出口。
      var _cf = useState(false), conflict = _cf[0], setConflict = _cf[1];
      // 409 后的一次性重置标记：reload 带回磁盘真值时把编辑器与基线一并重置
      // （只置位于保存冲突路径；顶栏刷新等其他拉取不碰正在编辑的内容）。
      var pendingResetRef = useRef(false);
      // 换工作区：丢弃旧工作区的编辑态与在途编辑结果，再按新工作区重拉。
      var wsRef = useRef(wsPath);
      var load = useCallback(function () {
        var seq = ++seqRef.current; // 先自增再发请求；早退分支也作废在途旧响应
        setSt({ loading: true, data: null, err: "" });
        apiGet("style", { path: wsPath }).then(function (d) {
          if (seq !== seqRef.current) return; // 过期响应：已有更新的请求在途，丢弃
          setSt({ loading: false, data: d, err: "" });
          if (pendingResetRef.current) {
            // 409 冲突出口①「放弃草稿」的重拉：编辑器放回磁盘真值、基线对齐
            // 最新指纹，停留编辑态。
            pendingResetRef.current = false;
            setDraft(d && typeof d.text === "string" ? d.text : "");
            setDraftHash(d && typeof d.hash === "string" ? d.hash : null);
          }
        }).catch(function (err) {
          if (seq !== seqRef.current) return;
          setSt({ loading: false, data: null, err: err.message });
        });
      }, [wsPath]);
      useEffect(function () {
        if (wsRef.current !== wsPath) {
          wsRef.current = wsPath;
          setDraft(null); setDraftHash(null); setEditErr(""); setConflict(false); pendingResetRef.current = false;
        }
        load();
      }, [wsPath, load]);
      function startEdit() {
        if (!st.data || typeof st.data.text !== "string") return;
        setEditErr("");
        setDraftHash(typeof st.data.hash === "string" ? st.data.hash : null);
        setDraft(st.data.text);
      }
      function startFromTemplate() {
        if (!st.data || typeof st.data.template !== "string") return;
        setEditErr("");
        setDraftHash(null); // 文件尚不存在：无基线可护，保存即创建
        setDraft(st.data.template);
      }
      function cancelEdit() {
        if (busy) return; // 保存在途不许退出：避免卸载后 setState
        if (dirty && !window.confirm(tt("common.dirtyExit"))) return; // 脏退出先确认
        setDraft(null); setDraftHash(null); setEditErr(""); setConflict(false);
      }
      function save() {
        if (busy) return;
        setBusy(true); setEditErr("");
        // 失败经卡内 editErr 呈现（silent 抑制 apiPost 同文 toast）；成功提示仍走
        // toast 通道。空文本允许保存（空文件 = 无基准，agent 侧优雅降级）。
        apiPost("style-save", { path: wsPath, text: draft, base_hash: draftHash }, { silent: true }).then(function (res) {
          // 写后指纹即下一轮基线（连续保存不再被自家 409 拦住）；本地数据
          // 同步为新文本，取消编辑退回视图态时看到的已是刚落盘的内容。
          var hash = res && typeof res.hash === "string" ? res.hash : null;
          setDraftHash(hash);
          setConflict(false);
          setSt({ loading: false, data: { found: true, text: draft, hash: hash, template: st.data ? st.data.template : null }, err: "" });
        }).catch(function (err) {
          if (err && err.status === 409) {
            // 409 = style.md 在进入编辑态后被外部改过：草稿绝不丢——报冲突并
            // 亮两个出口（放弃草稿载入磁盘版 / 基于最新版重改），不再静默重置。
            setConflict(true);
            setEditErr(tf("edit.conflict409", { msg: err.message }));
          } else {
            setEditErr(err.message);
          }
        }).finally(function () { setBusy(false); });
      }
      // 409 出口①：放弃草稿——重拉磁盘真值放回编辑器（pendingResetRef 老链路）。
      function dropStyleDraft() {
        if (busy) return;
        setConflict(false); setEditErr("");
        pendingResetRef.current = true;
        load();
      }
      // 409 出口②：基于磁盘最新版重改——只换 data 拿新指纹（draftHash），草稿
      // 原样留在编辑器，改完再存即用新基线。
      function rebaseStyleDraft() {
        if (busy) return;
        var seq = ++seqRef.current;
        apiGet("style", { path: wsPath }).then(function (d) {
          if (seq !== seqRef.current) return;
          setSt({ loading: false, data: d, err: "" });
          setDraftHash(d && typeof d.hash === "string" ? d.hash : null);
          setConflict(false); setEditErr("");
        }).catch(function (err) {
          if (seq !== seqRef.current) return;
          setEditErr(err.message); // 重拉失败：冲突态保留可重试
        });
      }
      var data = st ? st.data : null;
      // 脏检查：草稿偏离磁盘原文即脏（模板创建时磁盘原文按空算）。上报
      // DIRTY_EXIT 供切 tab 拦截——本 tab 切走即卸载，草稿会丢。
      var dirty = draft !== null && draft !== (data && typeof data.text === "string" ? data.text : "");
      useEffect(function () {
        DIRTY_EXIT.dirty = dirty;
        return function () { DIRTY_EXIT.dirty = false; };
      });
      var head = h("div", { className: "myt-cardHead" },
        h("h3", { className: "myt-cardTitle" }, tt("tabs.style")),
        h("span", { className: "myt-muted" }, tt("style.note")),
        draft === null
          ? h("button", {
              type: "button", className: "myt-btn",
              title: tt("style.editTip"), "aria-label": tt("style.editTip"),
              disabled: !data || (st && st.err) !== "" || busy,
              onClick: data && data.found ? startEdit : startFromTemplate,
            }, ic("IconEditOutlineRegular", 13), tt("overview.edit"))
          : null);
      // 拉取中：轻量骨架（对照 ChapterReader 的加载态）；失败：错误条可重试。
      if (st === null || st.loading) {
        return h("div", { className: "myt-stack" },
          h("div", { className: "myt-card" }, head,
            h("div", { className: "myt-skel myt-skelRow", style: { width: "38%" } }),
            h("div", { className: "myt-skel myt-skelRow", style: { width: "82%" } }),
            h("div", { className: "myt-skel myt-skelRow", style: { width: "64%" } }),
            h("div", { className: "myt-skel myt-skelRow", style: { width: "74%" } })));
      }
      if (st.err !== "") {
        return h("div", { className: "myt-stack" },
          h("div", { className: "myt-card" }, head),
          h(ErrorStrip, { text: tf("style.loadFailed", { msg: st.err }), onRetry: load }));
      }
      if (draft !== null) {
        // 编辑态：整文件 textarea + 取消/保存（动作区与表单卡同构）。
        return h("div", { className: "myt-stack" },
          h("div", { className: "myt-card" }, head,
            h("textarea", {
              className: "myt-setInput myt-setArea myt-styleArea", rows: 18, spellCheck: false,
              value: draft, onChange: function (e) { setDraft(e.target.value); },
            })),
          editErr ? h(ErrorStrip, { text: editErr }) : null,
          conflict ? h("div", { className: "myt-setActions" },
            h("button", { type: "button", className: "myt-btn", disabled: busy, onClick: dropStyleDraft }, tt("edit.conflictDrop")),
            h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: busy, onClick: rebaseStyleDraft }, tt("edit.conflictKeep"))) : null,
          h("div", { className: "myt-setActions" },
            h("button", { type: "button", className: "myt-btn", disabled: busy, onClick: cancelEdit }, tt("novel.cancel")),
            h("button", { type: "button", className: "myt-btn myt-btnPrimary", disabled: busy, onClick: save },
              busy ? tt("novel.saving") : tt("novel.save"))));
      }
      if (!data || data.found !== true) {
        // 文件未创建：空态卡 + 模板创建引导（模板读不到时按钮禁用）。
        var tplReady = !!(data && typeof data.template === "string");
        return h("div", { className: "myt-stack" },
          h("div", { className: "myt-card" }, head,
            h("div", { className: "myt-styleEmpty" },
              h("p", { className: "myt-muted" }, tt("style.empty")),
              h("button", {
                type: "button", className: "myt-btn myt-btnPrimary", disabled: !tplReady || busy,
                title: tt("style.editTip"), "aria-label": tt("style.editTip"),
                onClick: startFromTemplate,
              }, tt("style.createFromTpl")))));
      }
      // 视图态：MdView 渲染全文（空文件渲出空容器——空文件 = 无基准，是
      // 保存过的合法状态，不当缺失处理）。
      return h("div", { className: "myt-stack" },
        h("div", { className: "myt-card" }, head, h(MdView, { text: data.text || "" })));
    }

    function WorldTab(props) {
      var snap = props.snap;
      var wsPath = props.wsPath;
      var reload = props.reload;
      var world = snap.world || [];
      var science = snap.science || [];
      var research = snap.research || [];
      // 受管文件三态：编辑 rel / 新建分区（world|science）/ 删除确认 rel。
      // research 是调研笔记目录，v1 无面板入口（快照有卡，写面暂不开放）。
      var _src = useState(null), srcRel = _src[0], setSrcRel = _src[1];
      var _new = useState(null), createDir = _new[0], setCreateDir = _new[1];
      var _del = useState(null), delRel = _del[0], setDelRel = _del[1];
      // 无原型容器：key 来自数据文件的自由文本（category），值为
      // constructor/__proto__/toString 等时若用普通 {} 会命中 Object.prototype
      // 真值 → TypeError → 整面板白屏；Object.create(null) 杜绝。
      var groups = Object.create(null);
      world.forEach(function (w) {
        var key = w.category || tt("common.uncategorized");
        if (!groups[key]) groups[key] = [];
        groups[key].push(w);
      });
      var groupKeys = Object.keys(groups).sort(function (a, b) { return a.localeCompare(b, "zh-CN"); });
      // 三分区改子 tab 切换：纵向三卡堆太高，改子 tab 条 + 仅渲染激活分区。
      // state 存在本组件（切走再切回不丢；卡头 h3 随卡一起只画激活分区）。
      // research 空时原实现整卡隐藏，现 tab 恒在、空态走 world.researchEmpty。
      var _st = useState("world"), subTab = _st[0], setSubTab = _st[1];
      // world 分区内的二级分类 tab：state 只存用户上次的偏好，快照重拉后该
      // 分类可能已不存在（条目被删/改名），此时回落第一个分类；null = 首选
      // 第一个。单分类时不出 tab 条、直接平铺。
      var _cat = useState(null), catPref = _cat[0], setCatPref = _cat[1];
      var subDefs = [
        ["world", tt("world.title"), world.length],
        ["science", tt("world.science"), science.length],
        ["research", tt("world.research"), research.length],
      ];
      var activeCat = catPref !== null && groupKeys.indexOf(catPref) !== -1 ? catPref : groupKeys[0];
      return h("div", { className: "myt-stack" },
        h("nav", { className: "myt-subTabs", "aria-label": tt("world.subTabsAria") },
          subDefs.map(function (s) {
            return h("button", {
              key: s[0], type: "button", className: "myt-subTab", "data-active": subTab === s[0] ? "true" : undefined,
              onClick: function () { setSubTab(s[0]); },
            }, s[1], h("span", { className: "myt-boardCount" }, String(s[2])));
          })),
        subTab === "world" ? h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" },
            h("h3", { className: "myt-cardTitle" }, tt("world.title")),
            h("button", { type: "button", className: "myt-btn", onClick: function () { setCreateDir("world"); } }, tt("world.createBtn"))),
          // 多分类：二级子 tab 条（分类名 + 条目计数），分组头不再需要——tab
          // 已承载分类名与计数；单分类/无分类不出 tab 条直接平铺。
          groupKeys.length > 1 ? h("nav", { className: "myt-subTabs myt-subTabsInner", "aria-label": tt("world.catTabsAria") },
            groupKeys.map(function (key) {
              return h("button", {
                key: key, type: "button", className: "myt-subTab", "data-active": activeCat === key ? "true" : undefined,
                onClick: function () { setCatPref(key); },
              }, key, h("span", { className: "myt-boardCount" }, String(groups[key].length)));
            })) : null,
          groupKeys.length ? h("div", { className: "myt-stack" }, groups[activeCat].map(function (w, i) {
            return h("div", { key: w.file || i, className: "myt-worldItem" },
              h("div", { className: "myt-worldHead" },
                h("span", { className: "myt-worldName" }, orDash(w.name)),
                (w.tags || []).length ? h("span", { className: "myt-tagRow" }, w.tags.map(function (t, j) { return h("span", { key: j, className: "myt-tag" }, t); })) : null),
              w.description ? h(MdView, { text: w.description, className: "myt-worldDesc" }) : null,
              h("div", { className: "myt-itemActions" },
                srcEditBtn("world/" + w.file, function () { setSrcRel("world/" + w.file); }),
                srcDeleteBtn("world/" + w.file, function () { setDelRel("world/" + w.file); })));
          })) : h(Empty, { text: tt("world.empty") })) : null,
        subTab === "science" ? h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("world.science")),
            h("span", { className: "myt-boardCount" }, science.length),
            h("button", { type: "button", className: "myt-btn", onClick: function () { setCreateDir("science"); } }, tt("world.createScienceBtn"))),
          science.length ? h("div", { className: "myt-stack" }, science.map(function (s, i) {
            var label = ["known", "extrapolation", "hypothesis"].indexOf(s.label) !== -1 ? s.label : null;
            return h("div", { key: s.file || i, className: "myt-worldItem" },
              h("div", { className: "myt-worldHead" },
                h("span", { className: "myt-worldName" }, orDash(s.name)),
                h("span", { className: "myt-badge myt-sciTag", "data-label": label || "hypothesis", title: s.label && !label ? s.label : undefined },
                  label ? tt("sci." + label) : (s.label || tt("world.unlabeled")))),
              s.description ? h(MdView, { text: s.description, className: "myt-worldDesc" }) : null,
              (s.references || []).length ? h("div", { className: "myt-refList" },
                s.references.map(function (r, j) { return h("span", { key: j, className: "myt-refItem" }, tf("world.ref", { n: j + 1, r: r })); })) : null,
              h("div", { className: "myt-itemActions" },
                srcEditBtn("science/" + s.file, function () { setSrcRel("science/" + s.file); }),
                srcDeleteBtn("science/" + s.file, function () { setDelRel("science/" + s.file); })));
          })) : h(Empty, { text: tt("world.scienceEmpty") })) : null,
        subTab === "research" ? h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("world.research")),
            h("span", { className: "myt-boardCount" }, research.length)),
          research.length ? h("div", { className: "myt-stack" }, research.map(function (r, i) {
            return h("div", { key: r.file || i, className: "myt-worldGroup" },
              h("div", { className: "myt-listHead" },
                h("span", { className: "myt-worldName", title: r.file || "" }, orDash(r.topic) || r.file)),
              r.description ? h(MdView, { text: r.description, className: "myt-worldDesc" }) : null,
              (r.sources || []).length ? h("div", { className: "myt-refList" },
                r.sources.map(function (s, j) { return h("span", { key: j, className: "myt-refItem", title: s }, tf("world.ref", { n: j + 1, r: s })); })) : null);
          })) : h(Empty, { text: tt("world.researchEmpty") })) : null,
        srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null,
        createDir ? h(CreateFileModal, {
          title: createDir === "science" ? tt("world.createScienceBtn") : tt("world.createBtn"),
          dir: createDir,
          template: createDir === "science" ? TPL_SCIENCE : TPL_WORLD,
          wsPath: wsPath, onClose: function () { setCreateDir(null); }, onSaved: reload,
        }) : null,
        delRel ? h(ConfirmModal, {
          title: tf("src.deleteTip", { rel: delRel }),
          text: tf("src.confirmText", { rel: delRel }),
          onCancel: function () { setDelRel(null); },
          onConfirm: function () {
            return apiPost("file-delete", { path: wsPath, rel: delRel }).then(function () {
              setDelRel(null);
              return reload();
            });
          },
        }) : null);
    }

    // ── 索引板 tab：clues 按 kind 分组（resolved 划线）+ memories 按 category
    // 分组（promise 类高亮）；头部「重建索引」POST rebuild-index 后重拉。───
    function IndexTab(props) {
      var snap = props.snap;
      var reload = props.reload;
      var wsPath = props.wsPath;
      var _b = useState(false), rebuildBusy = _b[0], setRebuildBusy = _b[1];
      function rebuild() {
        if (rebuildBusy) return;
        setRebuildBusy(true);
        apiPost("rebuild-index", { path: wsPath }).then(reload).catch(function () {}).finally(function () { setRebuildBusy(false); });
      }
      var clues = snap.clues || [];
      var memories = snap.memories || [];
      // 无原型容器：kind/category 是数据文件自由文本，见 WorldTab 处说明。
      var clueGroups = Object.create(null);
      clues.forEach(function (c) {
        var key = c.kind || tt("common.uncategorized");
        if (!clueGroups[key]) clueGroups[key] = [];
        clueGroups[key].push(c);
      });
      var memGroups = Object.create(null);
      memories.forEach(function (m) {
        var key = m.category || tt("common.uncategorized");
        if (!memGroups[key]) memGroups[key] = [];
        memGroups[key].push(m);
      });
      function groupKey(a, b) { return a.localeCompare(b, "zh-CN"); }
      // 两本索引账源文件直达（0.1.20 写面）：clue-board.yml / memories.yml。
      var _src = useState(null), srcRel = _src[0], setSrcRel = _src[1];
      return h("div", { className: "myt-stack" },
        h("div", { className: "myt-cardHead" },
          h("h3", { className: "myt-cardTitle" }, tt("index.title")),
          h("button", { type: "button", className: "myt-btn", disabled: rebuildBusy, onClick: rebuild, title: tt("index.rebuildTip") },
            rebuildBusy ? tt("index.rebuilding") : tt("index.rebuild"))),
        h("div", { className: "myt-indexCols" },
          h("div", { className: "myt-card" },
            h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("index.clueBoard")), h("span", { className: "myt-boardCount" }, clues.length),
              srcEditBtn("clue-board.yml", function () { setSrcRel("clue-board.yml"); })),
            clues.length ? Object.keys(clueGroups).sort(groupKey).map(function (kind) {
              var ck = CLUE_KIND_KEYS[kind];
              var label = ck ? tt("clue." + ck) : kind;
              return h("div", { key: kind, className: "myt-worldGroup" },
                h("div", { className: "myt-listHead" }, label, h("span", { className: "myt-boardCount" }, clueGroups[kind].length)),
                clueGroups[kind].map(function (c, i) {
                  return h("div", { key: i, className: "myt-clueItem", "data-resolved": c.resolved ? "true" : undefined },
                    h("span", { className: "myt-clueText" }, orDash(c.content)),
                    c.related_chapter ? h("span", { className: "myt-clueChapter" }, c.related_chapter) : null);
                }));
            }) : h(Empty, { text: tt("index.clueEmpty") })),
          h("div", { className: "myt-card" },
            h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("index.memBoard")), h("span", { className: "myt-boardCount" }, memories.length),
              srcEditBtn("memories.yml", function () { setSrcRel("memories.yml"); })),
            memories.length ? Object.keys(memGroups).sort(groupKey).map(function (cat) {
              var isPromise = /promise|承诺/i.test(cat);
              return h("div", { key: cat, className: "myt-worldGroup" },
                h("div", { className: "myt-listHead" },
                  cat, isPromise ? h("span", { className: "myt-markerTag" }, tt("index.promise")) : null,
                  h("span", { className: "myt-boardCount" }, memGroups[cat].length)),
                memGroups[cat].map(function (m, i) {
                  return h("div", { key: i, className: "myt-memItem", "data-promise": isPromise ? "true" : undefined },
                    h("span", { className: "myt-clueText" }, orDash(m.content)),
                    m.source_chapter ? h("span", { className: "myt-memChapter" }, m.source_chapter) : null);
                }));
            }) : h(Empty, { text: tt("index.memEmpty") }))),
        srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null);
    }

    // ── 关系图 tab：canvas 力导向（斥力 + 弹簧 + 中心引力 + 硬碰撞分离，rAF 循环）─
    // 节点固定 18px、名字 label 下方，最小间距 62 位置级互推保证静止帧不压叠；
    // 边为二次曲线（绕开途中节点、重复边互相分开），type 标在曲线 t=0.5 点、
    // hover 显示 description（命中检测按曲线几何采样）；拖拽固定、滚轮缩放、
    // 双击复位；角色多于 30 个时只画 relations 相关节点，其余进「未入图」。
    // 关系图节点角色配色：主角红 / 配角蓝 / 反派黑 / 龙套黄（用户指定四色）；
    // 越枚举/缺省 role 一律并入龙套黄（查表 miss 落 minor），全节点恒有色。
    var NODE_ROLE_COLORS = { protagonist: "#f53f3f", supporting: "#165dff", antagonist: "#1d2129", minor: "#fadc19" };
    function edgeWidth(intensity) {
      var n = typeof intensity === "number" && isFinite(intensity) ? Math.round(intensity) : 3;
      n = Math.min(5, Math.max(1, n));
      return 1 + ((n - 1) * 3) / 4; // 1..4px
    }
    function RelationsTab(props) {
      var snap = props.snap;
      var wsPath = props.wsPath;
      var reload = props.reload;
      // 关系账本源文件直达（0.1.20 写面）：relations.yml 整文件可编辑。
      var _src = useState(null), srcRel = _src[0], setSrcRel = _src[1];
      var chars = snap.characters || [];
      var rels = (snap.relations || []).filter(function (r) { return r && r.a && r.b && r.a !== r.b; });
      var _tip = useState(null), tip = _tip[0], setTip = _tip[1]; // {x, y, text}
      var wrapRef = useRef(null);
      var canvasRef = useRef(null);
      var tipRafRef = useRef(0); // hover 提示 rAF 句柄：卸载/换图时取消在途合帧
      var zoomApiRef = useRef(null); // 缩放按钮桥：渲染层 → 绘图 effect 闭包里的 sim.zoom
      var _fs2 = useState(false), isFs = _fs2[0], setFs = _fs2[1]; // 当前处于全屏
      var _fok = useState(false), canFs = _fok[0], setCanFs = _fok[1]; // 宿主支持 Fullscreen API
      // 数据准备：>30 角色只留 relations 相关节点；角色空时退化为关系端点名。
      // useMemo 缓存：hover 提示等重渲染不再重复建图（原渲染体内 IIFE 每帧重建）。
      // 容器用无原型对象：角色名/关系端点是数据文件自由文本，见 WorldTab 处说明。
      var graph = useMemo(function () {
        var byName = Object.create(null);
        chars.forEach(function (c) { if (c && c.name && !byName[c.name]) byName[c.name] = c; });
        var deg = Object.create(null);
        rels.forEach(function (r) { deg[r.a] = (deg[r.a] || 0) + 1; deg[r.b] = (deg[r.b] || 0) + 1; });
        var names = chars.length ? chars.map(function (c) { return c.name; }) : Object.keys(deg);
        var linked = names.filter(function (n) { return deg[n]; });
        var drawNames = names.length > 30 ? linked : names;
        var unlinked = names.filter(function (n) { return drawNames.indexOf(n) === -1; });
        var nodes = drawNames.map(function (n) { return { id: n, role: byName[n] ? byName[n].role : null, x: 0, y: 0, vx: 0, vy: 0, fixed: false }; });
        var idx = Object.create(null);
        nodes.forEach(function (nd, i) { idx[nd.id] = i; });
        var edges = rels.filter(function (r) { return idx[r.a] !== undefined && idx[r.b] !== undefined; })
          .map(function (r) { return { a: idx[r.a], b: idx[r.b], type: r.type || "", desc: r.description || "", w: edgeWidth(r.intensity) }; });
        // 同一对节点的重复边编号：dup = 按 (a,b) 无序对分组后的组内序号（0 起）。
        // draw 的 edgeCtrl 按 dup 放大曲线偏移并交替朝向，重复边互相分开不重合。
        var dupCount = Object.create(null);
        edges.forEach(function (e) {
          var key = Math.min(e.a, e.b) + "-" + Math.max(e.a, e.b);
          e.dup = dupCount[key] || 0;
          dupCount[key] = e.dup + 1;
        });
        return { nodes: nodes, edges: edges, unlinked: unlinked };
      }, [snap]); // chars/rels 均由 snap 派生，snap 不变则图不变
      useEffect(function () {
        var wrap = wrapRef.current;
        var canvas = canvasRef.current;
        if (!wrap || !canvas || !graph.nodes.length) return undefined;
        var ctx = canvas.getContext("2d");
        if (!ctx) return undefined;
        var dpr = (window.devicePixelRatio || 1) > 0 ? window.devicePixelRatio || 1 : 1;
        // 收敛停机参数：能量（速度平方和）阈值 + 碰撞位移静阈 + 连续静止帧数
        // （~0.5s@60fps）；STILL_CAP 是单次唤醒的帧数上限（~15s）兜底——拖拽
        // 节点压着邻居时，弹簧+碰撞+限速会形成持续亚像素抖动的极限环，永远
        // 到不了静止判据，必须有硬上限。面板关闭仅 CSS 隐藏、组件不卸载，rAF
        // 不停就后台永久燃 CPU。
        var ENERGY_TAU = 0.5;
        var MOVE_EPS = 0.5;
        var STILL_FRAMES = 30;
        var STILL_CAP = 900;
        var sim = { zoom: 1, drag: null, raf: 0, frame: 0, w: 0, h: 0, tokens: null, still: 0, frames: 0 };
        // 缩放按钮桥：渲染层按钮 → effect 内 sim.zoom（钳制与滚轮同口径 0.4-2.5）
        zoomApiRef.current = {
          zoomBy: function (k) { sim.zoom = Math.min(2.5, Math.max(0.4, sim.zoom * k)); wake(); },
        };
        // 令牌缓存：每 30 帧重读 computed style，浅/深色切换约半秒内跟上。
        function readTokens() {
          var cs = getComputedStyle(document.body);
          function tok(name, fallback) { return String(cs.getPropertyValue(name) || "").trim() || fallback; }
          return {
            accent: tok("--dsw-alias-state-business-primary", "#4c7dff"),
            label: tok("--dsw-alias-label-primary", "#333"),
            faint: tok("--dsw-alias-label-tertiary", "#999"),
            line: tok("--dsw-alias-border-l4", tok("--dsw-alias-label-tertiary", "#bbb")),
            card: tok("--dsw-alias-bg-layer-2", "#fff"),
          };
        }
        function resize() {
          sim.w = wrap.clientWidth || 640;
          sim.h = wrap.clientHeight || 480;
          canvas.width = Math.max(1, Math.round(sim.w * dpr));
          canvas.height = Math.max(1, Math.round(sim.h * dpr));
          wake(); // 改 width 即清空位图：停机后也要立刻重画（含全屏进出触发的 RO）
        }
        // 初始摆在同心圆上，交给力导向收敛。
        var R = Math.max(90, Math.min(sim.w, sim.h) / 3);
        graph.nodes.forEach(function (nd, i) {
          var ang = (i / graph.nodes.length) * Math.PI * 2;
          nd.x = Math.cos(ang) * R;
          nd.y = Math.sin(ang) * R;
          nd.vx = nd.vy = 0;
        });
        function toWorld(sx, sy) { return { x: (sx - sim.w / 2) / sim.zoom, y: (sy - sim.h / 2) / sim.zoom }; }
        // 每条边的二次贝塞尔控制点：bow 大小随边长缩放、钳 [12,28] 世界像素；
        // side ∈ {-1,+1} 曲线朝向（挂边对象上帧间保留，做迟滞防抖）；同一对
        // 节点的重复边按 dup 序号放大偏移并交替朝向，互相分开不重合。
        function edgeCtrl(e) {
          var a = graph.nodes[e.a], b = graph.nodes[e.b];
          var dx = b.x - a.x, dy = b.y - a.y;
          var len = Math.sqrt(dx * dx + dy * dy) || 1;
          var ux = -dy / len, uy = dx / len; // 单位法向
          var mag = Math.min(28, Math.max(12, len * 0.1));
          var k = e.dup || 0;
          var m = mag * (1 + 0.6 * k);
          var side = (e.side || 1) * (k % 2 ? -1 : 1);
          return { cx: (a.x + b.x) / 2 + ux * m * side, cy: (a.y + b.y) / 2 + uy * m * side };
        }
        // 曲线（A、C、B 三点二次贝塞尔）采样 9 个点到各无关节点（跳过两端）
        // 的最小距离：值越大说明这一侧越空旷。
        function clearance(e, cx, cy) {
          var a = graph.nodes[e.a], b = graph.nodes[e.b];
          var best = 999;
          for (var t = 1; t <= 9; t++) {
            var tt = t / 10, it = 1 - tt;
            var px = it * it * a.x + 2 * it * tt * cx + tt * tt * b.x;
            var py = it * it * a.y + 2 * it * tt * cy + tt * tt * b.y;
            for (var ni = 0; ni < graph.nodes.length; ni++) {
              if (ni === e.a || ni === e.b) continue;
              var nd = graph.nodes[ni];
              var ddx = px - nd.x, ddy = py - nd.y;
              var d = Math.sqrt(ddx * ddx + ddy * ddy);
              if (d < best) best = d;
            }
          }
          return best;
        }
        // 朝向迟滞更新：算当前侧与取反侧的 clearance，只有另一侧明显更空
        // （+12 世界像素）才翻转——力导向抖动时曲线不左右闪。
        function updateSide(e) {
          var side = e.side || 1;
          var c1 = edgeCtrl(e);
          var cur = clearance(e, c1.cx, c1.cy);
          e.side = -side;
          var c2 = edgeCtrl(e);
          var alt = clearance(e, c2.cx, c2.cy);
          if (alt <= cur + 12) e.side = side; // 另一侧不明显更空：保持原朝向
        }
        function hitNode(sx, sy) {
          var p = toWorld(sx, sy);
          for (var i = graph.nodes.length - 1; i >= 0; i--) {
            var nd = graph.nodes[i];
            var dx = p.x - nd.x, dy = p.y - nd.y;
            if (dx * dx + dy * dy <= 18 * 18) return nd;
          }
          return null;
        }
        function hitEdge(sx, sy) {
          var p = toWorld(sx, sy);
          var best = null, bestD = 10;
          graph.edges.forEach(function (e) {
            // 命中跟曲线走：二次贝塞尔采样 9 段（10 点含两端），点到各线段
            // 距离取最小；edgeCtrl 与 draw 同源（side 存边对象上，天然一致）。
            var a = graph.nodes[e.a], b = graph.nodes[e.b];
            var c = edgeCtrl(e);
            var qx = a.x, qy = a.y; // 上一采样点，首点 = 端点 A
            for (var k = 1; k <= 9; k++) {
              var tt = k / 9, it = 1 - tt;
              var nx = it * it * a.x + 2 * it * tt * c.cx + tt * tt * b.x;
              var ny = it * it * a.y + 2 * it * tt * c.cy + tt * tt * b.y;
              var segx = nx - qx, segy = ny - qy;
              var len2 = segx * segx + segy * segy || 1;
              var u = Math.min(1, Math.max(0, ((p.x - qx) * segx + (p.y - qy) * segy) / len2));
              var dx = p.x - (qx + segx * u), dy = p.y - (qy + segy * u);
              var d = Math.sqrt(dx * dx + dy * dy);
              if (d < bestD) { bestD = d; best = e; }
              qx = nx; qy = ny;
            }
          });
          return best;
        }
        function step() {
          var nodes = graph.nodes, edges = graph.edges, n = nodes.length;
          var energy = 0; // 节点速度平方和：本帧系统总动能
          var movedPx = 0; // 硬碰撞分离的本帧位移量：纯位置修正能量看不见，按位移计静
          for (var i = 0; i < n; i++) {
            for (var j = i + 1; j < n; j++) {
              var a = nodes[i], b = nodes[j];
              var dx = a.x - b.x, dy = a.y - b.y;
              var d2 = dx * dx + dy * dy;
              if (d2 < 1) { dx = (i % 2 ? 1 : -1) * 0.5; dy = (j % 2 ? 1 : -1) * 0.5; d2 = 1; }
              var f = Math.min(2400 / d2, 4); // 斥力，封顶防炸
              var d = Math.sqrt(d2);
              var fx = (dx / d) * f, fy = (dy / d) * f;
              a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
            }
          }
          edges.forEach(function (e) {
            var a = nodes[e.a], b = nodes[e.b];
            var dx = b.x - a.x, dy = b.y - a.y;
            var d = Math.sqrt(dx * dx + dy * dy) || 1;
            var f = (d - 130) * 0.02; // 弹簧，rest 130（原 120，多留缝隙配合硬碰撞分离）
            var fx = (dx / d) * f, fy = (dy / d) * f;
            a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
          });
          nodes.forEach(function (nd) {
            nd.vx -= nd.x * 0.01; nd.vy -= nd.y * 0.01; // 中心引力
            if (nd === (sim.drag && sim.drag.node)) { nd.vx = nd.vy = 0; return; }
            if (nd.fixed) { nd.vx = nd.vy = 0; return; }
            nd.vx *= 0.85; nd.vy *= 0.85;
            nd.x += Math.max(-8, Math.min(8, nd.vx));
            nd.y += Math.max(-8, Math.min(8, nd.vy));
            energy += nd.vx * nd.vx + nd.vy * nd.vy; // 固定/拖拽节点速度已清零不计
          });
          // 硬碰撞分离：力式斥力有上限（f 封顶 4），拥挤时节点仍会压叠；这里在
          // 速度积分之后按最小间距 62（两节点半径 18×2 + 名字 label 纵向净空）
          // 做位置级互推，保证静止帧节点（含下方 label）不重叠。固定节点
          // （fixed 或正在拖拽）不动、推对方，双固定跳过；位移不写回速度——
          // 纯位置修正，靠阻尼自然收敛，不与力导向抢劲。两轮 pass 处理推挤
          // 连锁（A 推开 B 后 B 又压到 C）。
          var MIN_DIST = 62;
          for (var pass = 0; pass < 2; pass++) {
            for (var ci = 0; ci < n; ci++) {
              for (var cj = ci + 1; cj < n; cj++) {
                var na = nodes[ci], nb = nodes[cj];
                var cdx = nb.x - na.x, cdy = nb.y - na.y;
                var cd2 = cdx * cdx + cdy * cdy;
                if (cd2 >= MIN_DIST * MIN_DIST) continue;
                var cd = Math.sqrt(cd2);
                if (cd < 0.01) { cdx = 1; cdy = 0; cd = 1; } // 完全重合：任意方向分开
                var push = (MIN_DIST - cd) / cd; // 归一化差向量：差多少补多少
                var aFixed = na.fixed || na === (sim.drag && sim.drag.node);
                var bFixed = nb.fixed || nb === (sim.drag && sim.drag.node);
                if (aFixed && bFixed) continue;
                var mA = aFixed ? 0 : (bFixed ? 1 : 0.5); // 固定方不动，另一方全担
                movedPx += (MIN_DIST - cd) * (mA + mB); // 有实际位移才计（双固定跳过不计）
                var mB = bFixed ? 0 : (aFixed ? 1 : 0.5);
                na.x -= cdx * push * mA; na.y -= cdy * push * mA;
                nb.x += cdx * push * mB; nb.y += cdy * push * mB;
              }
            }
          }
          return { energy: energy, movedPx: movedPx };
        }
        function draw() {
          if (sim.frame % 30 === 0 || !sim.tokens) sim.tokens = readTokens();
          var tk = sim.tokens;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, sim.w, sim.h);
          ctx.save();
          ctx.translate(sim.w / 2, sim.h / 2);
          ctx.scale(sim.zoom, sim.zoom);
          graph.edges.forEach(function (e) {
            var a = graph.nodes[e.a], b = graph.nodes[e.b];
            updateSide(e); // 朝向迟滞：另一侧明显更空才翻，防抖（详见 updateSide）
            var c = edgeCtrl(e);
            ctx.strokeStyle = tk.line;
            ctx.globalAlpha = 0.8;
            ctx.lineWidth = e.w;
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(c.cx, c.cy, b.x, b.y); ctx.stroke();
            if (e.type && sim.zoom >= 0.7) {
              ctx.globalAlpha = 1;
              ctx.fillStyle = tk.faint;
              ctx.font = "10px sans-serif";
              ctx.textAlign = "center";
              // type 标在曲线 t=0.5 点（二次贝塞尔中点），与曲线本体一致
              ctx.fillText(e.type, 0.25 * a.x + 0.5 * c.cx + 0.25 * b.x, 0.25 * a.y + 0.5 * c.cy + 0.25 * b.y - 3);
            }
          });
          ctx.globalAlpha = 1;
          graph.nodes.forEach(function (nd) {
            var r = 18; // 世界坐标画：半径随 zoom 缩放
            var rc = NODE_ROLE_COLORS[nd.role] || NODE_ROLE_COLORS.minor;
            ctx.beginPath();
            ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
            ctx.fillStyle = rc;
            ctx.fill();
            ctx.lineWidth = nd.fixed ? 3 : 1.5; // 固定态=加粗 accent 描边（全节点恒有色后的唯一固定指示）
            ctx.strokeStyle = tk.accent;
            ctx.stroke();
            ctx.fillStyle = tk.label;
            ctx.font = "11px sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(nd.id, nd.x, nd.y + r + 13);
          });
          ctx.restore();
        }
        function loop() {
          var m = step();
          draw();
          sim.frame++;
          // 收敛停机：能量与碰撞位移都低于静阈连续 STILL_FRAMES 帧即真停 rAF
          // （raf 归零），不再每帧 O(n²) + 全量重绘空转；交互经 wake() 重启。
          // STILL_CAP 兜底：拖拽压邻等病态抖动循环到不了静止判据，也必须停。
          if (m.energy < ENERGY_TAU && m.movedPx < MOVE_EPS) {
            if (++sim.still >= STILL_FRAMES) { sim.raf = 0; return; }
          } else {
            sim.still = 0;
          }
          if (++sim.frames >= STILL_CAP) { sim.raf = 0; return; }
          sim.raf = requestAnimationFrame(loop);
        }
        // 唤醒：静止停机后任何会改变画面/物理的交互都要重启循环（幂等，已跑不
        // 叠加），并重新给满静止计数与帧数预算。
        function wake() {
          if (sim.raf) return;
          sim.still = 0;
          sim.frames = 0;
          sim.raf = requestAnimationFrame(loop);
        }
        resize();
        sim.raf = requestAnimationFrame(loop);
        var ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
        if (ro) ro.observe(wrap);
        function localXY(e) {
          var rect = canvas.getBoundingClientRect();
          return { x: e.clientX - rect.left, y: e.clientY - rect.top };
        }
        function onDown(e) {
          var p = localXY(e);
          var nd = hitNode(p.x, p.y);
          if (nd) {
            sim.drag = { node: nd };
            nd.fixed = true; // 拖拽固定
            canvas.dataset.dragging = "true";
            wake(); // 拖拽移动物理系统，停机态先唤醒
            e.preventDefault();
          }
        }
        function onMove(e) {
          var p = localXY(e);
          if (sim.drag) {
            var w = toWorld(p.x, p.y);
            sim.drag.node.x = w.x; sim.drag.node.y = w.y;
            return;
          }
          // hover 提示 rAF 节流：mousemove 高频触发，合帧后再命中检测 + setTip，
          // 避免逐事件整 tab 重渲染（建图已 useMemo，这里再省掉无效重绘）。
          if (tipRafRef.current) cancelAnimationFrame(tipRafRef.current);
          tipRafRef.current = requestAnimationFrame(function () {
            tipRafRef.current = 0;
            var e2 = hitEdge(p.x, p.y);
            if (e2) {
              setTip({ x: p.x, y: p.y, text: (e2.type ? e2.type + "：" : "") + (e2.desc || tt("relations.noDesc")) });
            } else {
              setTip(function (prev) { return prev ? null : prev; });
            }
          });
        }
        function onUp() { sim.drag = null; canvas.dataset.dragging = "false"; }
        function onWheel(e) {
          e.preventDefault();
          var next = sim.zoom * Math.exp(-e.deltaY * 0.0012);
          sim.zoom = Math.min(2.5, Math.max(0.4, next));
          wake(); // 缩放变了画面：停机态也要重绘
        }
        function onDbl() {
          sim.zoom = 1; // 复位：缩放回 1、释放全部拖拽固定
          graph.nodes.forEach(function (nd) { nd.fixed = false; });
          setTip(null);
          wake(); // 释放固定后力导向要重新收敛
        }
        canvas.addEventListener("mousedown", onDown);
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        canvas.addEventListener("wheel", onWheel, { passive: false });
        canvas.addEventListener("dblclick", onDbl);
        return function () {
          zoomApiRef.current = null; // 桥随旧 sim 一起作废：换图间隙按钮点击不落到旧闭包
          cancelAnimationFrame(sim.raf);
          if (tipRafRef.current) { cancelAnimationFrame(tipRafRef.current); tipRafRef.current = 0; }
          if (ro) ro.disconnect();
          canvas.removeEventListener("mousedown", onDown);
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          canvas.removeEventListener("wheel", onWheel);
          canvas.removeEventListener("dblclick", onDbl);
        };
      }, [snap]);
      // 全屏能力检测：Fullscreen API 可用才渲染全屏按钮（不支持的宿主不渲染，按钮不占位）
      useEffect(function () {
        var el = wrapRef.current;
        if (!el) return undefined;
        var ok = !!(el.requestFullscreen || el.webkitRequestFullscreen) &&
          document.fullscreenEnabled !== false && document.webkitFullscreenEnabled !== false;
        if (ok) setCanFs(true);
        return undefined;
      }, []);
      // 全屏状态跟随：浏览器 ESC 退出等非按钮路径也要同步按钮文案
      useEffect(function () {
        function sync() { setFs(!!(document.fullscreenElement || document.webkitFullscreenElement)); }
        document.addEventListener("fullscreenchange", sync);
        document.addEventListener("webkitfullscreenchange", sync);
        return function () {
          document.removeEventListener("fullscreenchange", sync);
          document.removeEventListener("webkitfullscreenchange", sync);
        };
      }, []);
      // 进/出全屏：webkit 前缀兜底；promise 拒绝吞掉（用户 ESC / 策略性拒绝不打断使用）
      function toggleFs() {
        var el = wrapRef.current;
        try {
          if (document.fullscreenElement || document.webkitFullscreenElement) {
            var exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) {
              var p = exit.call(document);
              if (p && typeof p.catch === "function") p.catch(function () {});
            }
          } else if (el) {
            var req = el.requestFullscreen || el.webkitRequestFullscreen;
            if (req) {
              var p2 = req.call(el);
              if (p2 && typeof p2.catch === "function") p2.catch(function () {});
            }
          }
        } catch (e) { /* 全屏 API 个别浏览器仍有策略性拒绝，静默 */ }
      }
      if (!graph.nodes.length) {
        return h("div", { className: "myt-stack" },
          h("div", { className: "myt-cardHead" },
            h("h3", { className: "myt-cardTitle" }, tt("relations.title")),
            srcEditBtn("relations.yml", function () { setSrcRel("relations.yml"); })),
          h(Empty, { text: tt("relations.noData") }),
          srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null);
      }
      return h("div", { className: "myt-stack" },
        h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" },
            h("h3", { className: "myt-cardTitle" }, tt("relations.title")),
            h("span", { className: "myt-muted" }, tf("relations.counts", { n: graph.nodes.length, m: graph.edges.length })),
            srcEditBtn("relations.yml", function () { setSrcRel("relations.yml"); })),
          h("div", { className: "myt-graphWrap", ref: wrapRef },
            h("canvas", { className: "myt-graphCanvas", ref: canvasRef, "data-dragging": "false" }),
            tip ? h("div", { className: "myt-graphTip", style: { left: Math.min(tip.x + 12, 320) + "px", top: Math.max(tip.y - 34, 4) + "px" } }, tip.text) : null,
            h("div", { className: "myt-graphTools" },
              h("button", { type: "button", className: "myt-graphTool", title: tt("relations.zoomOut"), "aria-label": tt("relations.zoomOut"), onClick: function () { if (zoomApiRef.current) zoomApiRef.current.zoomBy(1 / 1.25); } }, "－"),
              h("button", { type: "button", className: "myt-graphTool", title: tt("relations.zoomIn"), "aria-label": tt("relations.zoomIn"), onClick: function () { if (zoomApiRef.current) zoomApiRef.current.zoomBy(1.25); } }, "＋"),
              canFs ? h("button", { type: "button", className: "myt-graphTool myt-graphToolText", title: isFs ? tt("relations.exitFs") : tt("relations.fs"), "aria-label": isFs ? tt("relations.exitFs") : tt("relations.fs"), onClick: toggleFs }, isFs ? tt("relations.exitFs") : tt("relations.fs")) : null)),
          h("div", { className: "myt-graphFoot" },
            tt("relations.help"),
            h("span", { className: "myt-graphLegend" },
              h("span", { className: "myt-legendItem" }, h("span", { className: "myt-legendDot", "data-role": "protagonist" }), tt("role.protagonist")),
              h("span", { className: "myt-legendItem" }, h("span", { className: "myt-legendDot", "data-role": "supporting" }), tt("role.supporting")),
              h("span", { className: "myt-legendItem" }, h("span", { className: "myt-legendDot", "data-role": "antagonist" }), tt("role.antagonist")),
              h("span", { className: "myt-legendItem" }, h("span", { className: "myt-legendDot", "data-role": "minor" }), tt("role.minor"))))),
        graph.unlinked.length ? h("div", { className: "myt-card" },
          h("div", { className: "myt-cardHead" }, h("h3", { className: "myt-cardTitle" }, tt("relations.unlinkedTitle"))),
          h("div", { className: "myt-unlinked" }, graph.unlinked.map(function (n, i) {
            return h("span", { key: n || i, className: "myt-unlinkedTag" }, n);
          }))) : null,
        srcRel ? h(SourceEditorModal, { title: tt("src.editSource"), rel: srcRel, wsPath: wsPath, onClose: function () { setSrcRel(null); }, onSaved: reload }) : null);
    }

    // ── cordis client 插件入口 ──────────────────────────────────────────────
    // 依赖声明：底部入口走宿主 slots 键控槽，须声明 slots 服务（护栏下未声明
    // 的 ctx.slots 取不到，槽口挂载会静默折返）。挂载内部自捕：单个失败只
    // warn，不拖垮其余（单步自捕）。
    var inject = ["slots"];

    function apply(ctx) {
      var controller = createPanelController();
      var manual = []; // ctx.effect 不可用时的保底清理函数
      function track(mount, label) {
        if (ctx && typeof ctx.effect === "function") {
          try { ctx.effect(mount, label); return; } catch (err) { /* 落入手动路径 */ }
        }
        try {
          var dispose = mount();
          if (typeof dispose === "function") manual.push(dispose);
        } catch (err) {
          diagWarn(label + " mount failed: " + String((err && err.message) || err));
        }
      }
      // 诊断口径：ctx.logger 在部分宿主（rc.5 实测）不打到 DevTools Console，
      // 关键失败点位双写 console.warn（前缀 [dsh-maoying]），保证现场可见。
      function diagWarn(message) {
        try { if (ctx && ctx.logger && typeof ctx.logger.warn === "function") ctx.logger.warn(message); } catch (err) { /* logger 不可用不掩盖诊断 */ }
        try { if (typeof console !== "undefined" && console.warn) console.warn("[dsh-maoying] " + message); } catch (err) { /* 无 console 环境 */ }
      }
      // 右侧栏服务探测：ctx.get 是可选查找（无需 inject 声明），0.1.x 宿主
      // 返回 undefined → sbReady=false，设置里右栏形态置灰，一切塌缩 middle。
      // 0.2.x 宿主服务由 sidebar-right 经 ctx.reflect.provide 发布，而 cordis
      // 的 get(name) 默认 strict=true——提供者 fiber 非活跃态时静默 undefined
      //（0.1.27 实测踩坑：设置里除中间栏全置灰、点章回落中栏）。探测走双路：
      // 非严格 get 优先，属性直读兜底（files 插件实证可用的消费路径），两路
      // 都失败才认输并落日志。
      // 0.2.2-rc.5+ 修：cordis 属性访问强制 inject 声明（实测报错
      // `cannot get property "sidebarRightTabs" without inject`），非严格
      // get 与属性直读双路全灭。正解是运行时 inject（ctx.inject，宿主自家
      // 插件消费 sessionPersistence/settings 同款 API）：动态声明依赖、服务
      // 就绪回调里把引用捕进 injectedSb——不动静态 exports.inject（老 0.1.x
      // 宿主没这俩服务，静态声明会让插件挂起到死）。老宿主无 ctx.inject，
      // typeof 门守后 legacy 探测照旧，行为零变。
      var injectedSb = { tabs: null, right: null };
      function probeSbService(name) {
        var captured = name === "sidebarRightTabs" ? injectedSb.tabs : injectedSb.right;
        if (captured) return captured;
        try {
          if (ctx && typeof ctx.get === "function") {
            var v = ctx.get(name, false);
            if (v) return v;
          }
        } catch (err) { diagWarn("probe " + name + ": ctx.get threw " + String((err && err.message) || err)); }
        try {
          if (ctx) {
            var p = ctx[name];
            if (p) return p;
          }
        } catch (err) { diagWarn("probe " + name + ": property read threw " + String((err && err.message) || err)); }
        return null;
      }
      var sbTabs = probeSbService("sidebarRightTabs");
      var sbRight = probeSbService("sidebarRight");
      var sbReady = !!(sbTabs && sbRight && typeof sbTabs.register === "function" && typeof sbRight.openTab === "function");
      // 活探测：设置项与守卫不在 apply 时拍快照，用点现探——服务提供晚于本
      // 插件 apply（时序）也不误伤，用户下次交互即见正确解锁。
      function sbProbe() {
        var t = probeSbService("sidebarRightTabs");
        var r = probeSbService("sidebarRight");
        return !!(t && r && typeof t.register === "function" && typeof r.openTab === "function");
      }
      // 懒挂载：apply 时先试一把（常规路径，graph 顺序正确即成），此后入口点
      // 击/点章/overlay ensure 时兜底重试——双保险覆盖服务晚到与首试失败
      //（mountSidebarTab 失败自清理，重试安全；成功后 ref 挡住重复注册）。
      var sbHandleRef = { current: null };
      function ensureSbHandle(source) {
        if (sbHandleRef.current) return sbHandleRef.current;
        var t = probeSbService("sidebarRightTabs");
        var r = probeSbService("sidebarRight");
        if (!(t && r && typeof t.register === "function" && typeof r.openTab === "function")) {
          diagWarn("ensureSbHandle(" + (source || "?") + "): services missing — tabs=" + (t ? "ok" : "missing") + " right=" + (r ? "ok" : "missing"));
          return null;
        }
        sbHandleRef.current = mountSidebarTab(ctx, { tabs: t, right: r });
        diagWarn("ensureSbHandle(" + (source || "?") + "): mountSidebarTab -> " + (sbHandleRef.current ? "ok" : "null (register threw; see 'mount failed' line above)"));
        return sbHandleRef.current;
      }
      if (!sbReady) {
        diagWarn("sidebar-right services not found at apply (host <0.2 or provided later), will retry on demand: tabs=" + (sbTabs ? "ok" : "missing") + " right=" + (sbRight ? "ok" : "missing"));
      }
      // 0.2.2-rc.5+ 主路径：运行时 inject 等服务就绪（回调里属性访问合法），
      // 捕引用后立刻补挂载——apply 时序早于服务发布也能在回调点追上。挂载
      // 放 track（effect 作用域）里注册、把 inject 的返回值交回 effect 清理
      //（宿主自家插件同款写法）。
      if (typeof ctx.inject === "function") {
        track(function () {
          return ctx.inject(["sidebarRightTabs", "sidebarRight"], function (childCtx) {
            injectedSb.tabs = childCtx && childCtx.sidebarRightTabs ? childCtx.sidebarRightTabs : null;
            injectedSb.right = childCtx && childCtx.sidebarRight ? childCtx.sidebarRight : null;
            diagWarn("runtime inject resolved: tabs=" + (injectedSb.tabs ? "ok" : "missing") + " right=" + (injectedSb.right ? "ok" : "missing"));
            ensureSbHandle("runtime-inject");
          });
        }, "dsh-maoying: sidebar runtime inject");
      } else {
        diagWarn("ctx.inject unavailable (pre-0.2 host) — legacy probe path only");
      }
      track(function () {
        ensureSbHandle("apply");
        return sbHandleRef.current ? sbHandleRef.current.dispose : function () {};
      }, "dsh-maoying: sidebar tab");
      track(function () { return mountFooterEntry(ctx, controller, sbHandleRef, ensureSbHandle); }, "dsh-maoying: footer entry");
      track(function () { return mountPanel(controller, { sbReady: sbReady, sbProbe: sbProbe, ensureSb: ensureSbHandle, sbHandleRef: sbHandleRef }); }, "dsh-maoying: panel overlay");
      return function () {
        manual.forEach(function (dispose) {
          try { dispose(); } catch (err) { /* 单个清理失败不阻断其余 */ }
        });
      };
    }

    exports.inject = inject;
    exports.apply = apply;

    return module.exports;
  },
});
