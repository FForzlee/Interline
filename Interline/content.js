(() => {
  // src/protocol.js
  var maxRetries = 2;
  var markers = /⟦(?:P|S)\d+⟧/gu;
  var protectRE = /⟦[^⟧]*⟧|\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\\begin\{([^}]+)\}[\s\S]*?\\end\{\1\}|\\[a-zA-Z]+(?:\{[^{}]*\})*|[\x60][^\x60]+[\x60]|(?:https?:\/\/|www\.)\S+|(?:^|\s)(?:npm|pnpm|yarn|npx|git|pip3?|python3?|curl|sudo|docker|node|cargo|go run|kubectl|cd|ssh|chmod|mkdir|rm|brew|apt|bash|echo|ls|cat(?=\s+[-./\w]+\.\w+))\s+[^,，。;；\n!?]+|--[\w-]+|\$\{?\w+\}?|\b(?:\w+_\w+|[a-z]+[A-Z]\w*|(?:PATH|HOME|SHELL|LANG|PWD|USERPROFILE|APPDATA|[A-Z]+\d+[A-Z0-9]*)|[a-zA-Z_]\w*\([^()]*\)|[a-zA-Z]\w*(?:\.\w+)+|[A-Za-z]\w*\s*=\s*[\w.+*/^()-]+)\b/gu;
  function encode(parts) {
    const tokens = [];
    const text = parts.map(({ value, fixed }, i) => {
      const keep = (t) => "\u27E6P" + (tokens.push(t) - 1) + "\u27E7";
      return (i ? "\u27E6S" + i + "\u27E7" : "") + (fixed ? keep(value) : value.replace(protectRE, keep));
    }).join("");
    return { text, tokens };
  }
  var readable = (text) => new RegExp("\\p{L}", "u").test(text.replace(markers, ""));
  function decode(item, out) {
    return out.split(/⟦S\d+⟧/u).map((s) => s.replace(/⟦P(\d+)⟧/gu, (_, n) => item.tokens[n]));
  }

  // src/dom.js
  var owned = /* @__PURE__ */ new WeakSet();
  var original = /* @__PURE__ */ new WeakSet();
  function element(tag = "span") {
    const e = document.createElement(tag);
    owned.add(e);
    e.setAttribute("data-interline", "");
    e.translate = false;
    return e;
  }
  function ours(node) {
    for (let p = node; p; p = p.parentNode) if (owned.has(p)) return true;
    return false;
  }
  var excluded = "script,style,object,embed,dialog:not([open]),noscript,template,iframe,svg,canvas,video,audio,textarea,input,select,option,[contenteditable]:not([contenteditable=false]),[role=textbox],[hidden],[inert],[aria-hidden=true],[translate=no],.notranslate,#movie_player,.html5-video-player,.ytp-caption-window-container";
  var fixedSelector = "pre,code,kbd,samp,var,math,mjx-container,.MathJax,.katex,.math,.formula,[role=math],[data-tex]";
  var blocks = "p,h1,h2,h3,h4,h5,h6,li,dt,dd,td,th,caption,figcaption,blockquote,div,section,article,main,button,summary,label,nav,header,footer,aside,body,address,details,[role=button],[role=menuitem],a";
  function block(p) {
    const b = p?.closest(blocks);
    if (b?.matches("a") && b.parentElement?.closest("p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,figcaption") && !b.parentElement.closest("nav"))
      return b.parentElement.closest(blocks);
    return b;
  }
  function visibleText(p) {
    let visible2 = original.has(p) ? p.parentElement : p;
    while (visible2 && getComputedStyle(visible2).display === "contents") visible2 = visible2.parentElement;
    return visible2?.checkVisibility({
      visibilityProperty: true,
      opacityProperty: true,
      contentVisibilityAuto: true
    });
  }
  function collect(root, area2, deferred) {
    const groups = /* @__PURE__ */ new Map();
    if (!root?.isConnected || root.nodeType !== 1) return groups;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node; node = walker.nextNode(); ) {
      if (!node.data.trim()) continue;
      const p = node.parentElement;
      if (!p || ours(p) || (area2 ? !area2.includes(p) : p.closest(excluded))) continue;
      const closed = p.closest("details:not([open])");
      if (closed && !closed.querySelector(":scope > summary")?.contains(p)) continue;
      const fixed = p.closest(fixedSelector);
      const parent = fixed?.parentElement || p;
      const container = block(parent);
      const boundary = area2?.boundary(p);
      const host = boundary && !boundary.contains(container) ? boundary : container;
      if (!host || !root.contains(host) && !host.contains(root) || host.closest(excluded)) continue;
      if (!visibleText(p)) {
        deferred.add(p);
        continue;
      }
      deferred.delete(p);
      if (!groups.has(host)) groups.set(host, []);
      const list = groups.get(host);
      if (fixed && list.at(-1)?.node === fixed) continue;
      const n = fixed || node;
      list.push({ node: n, fixed: !!fixed, value: n.textContent });
    }
    return groups;
  }
  function record(host, parts) {
    const encoded = encode(parts);
    if (!readable(encoded.text)) return;
    return { host, parts, ...encoded };
  }
  function live(item) {
    if (item.title) return document.title === (item.written ?? item.source);
    return item.host.isConnected && (!item.area || item.area.includes(item.host)) && item.parts.every(
      (p, i) => item.host.contains(p.node) && (!item.area || p.node.parentElement === item.host || item.area.includes(p.node.parentElement)) && p.node.textContent === p.value && (!i || item.parts[i - 1].node.compareDocumentPosition(p.node) & Node.DOCUMENT_POSITION_FOLLOWING)
    );
  }
  function undo(item) {
    if (item.title) {
      if (item.written !== void 0 && document.title === item.written) document.title = item.source;
      delete item.written;
      return;
    }
    item.output?.remove();
    item.output = null;
    item.events?.abort();
    for (const p of item.parts) {
      p.translation?.remove();
      if (p.wrap?.parentNode) p.wrap.replaceWith(...p.wrap.childNodes);
      p.wrap = p.translation = null;
    }
  }
  function decorate(el, s) {
    Object.assign(el.style, {
      fontFamily: s.font,
      fontSize: s.size + "%",
      fontWeight: String(s.weight),
      color: s.color || "inherit",
      backgroundColor: s.bg || "transparent",
      border: s.border ? "1px solid currentColor" : "none",
      padding: s.border || s.bg ? "0.14em 0.32em" : "0",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
      textTransform: "none",
      letterSpacing: "normal"
    });
  }
  function display(el, val) {
    el.style.setProperty("display", val, "important");
  }
  function render(item, out, mode, s, partial = false) {
    if (!live(item)) return;
    const values = decode(item, out);
    if (item.title) {
      if (!partial)
        document.title = item.written = mode === "both" ? item.source + " \xB7 " + values[0] : values[0];
      return;
    }
    if (item.output && partial) {
      item.output.textContent = values[0];
      return;
    }
    undo(item);
    const { host, parts } = item;
    const output = item.output = element();
    decorate(output, s);
    output.style.margin = s.gap + "px 0 " + s.space + "px";
    if (s.line) output.style.borderTop = "1px solid currentColor";
    for (const [i, p] of parts.entries()) {
      const value = values[i];
      const inline = element();
      inline.textContent = value;
      if (p.fixed) inline.style.fontFamily = "monospace";
      else {
        const parent = p.node.parentElement;
        const link = parent.closest("a");
        if (parent.closest("strong,b")) inline.style.fontWeight = "bold";
        if (parent.closest("em,i")) inline.style.fontStyle = "italic";
        if (link && link !== host) {
          inline.style.textDecoration = "underline";
          inline.style.cursor = "pointer";
          inline.addEventListener("click", (e) => {
            e.stopPropagation();
            link.click();
          });
        }
        if (!partial && (mode === "only" || s.fade)) {
          const wrap = p.wrap = document.createElement("span");
          original.add(wrap);
          p.node.before(wrap);
          wrap.append(p.node);
          if (mode === "both") wrap.style.opacity = "0.55";
          else {
            const t = p.translation = element();
            decorate(t, s);
            const edge = p.value.match(/^\s*/)[0] + value.trim() + p.value.match(/\s*$/)[0];
            t.textContent = edge;
            wrap.after(t);
          }
        }
      }
      output.append(inline);
    }
    if (mode === "both" || partial) {
      display(output, "block");
      let last = parts.at(-1).node;
      while (last.parentNode && last.parentNode !== host) last = last.parentNode;
      if (last.parentNode === host) last.after(output);
    } else {
      item.events = new AbortController();
      const swap = (hover) => {
        for (const p of parts)
          if (p.wrap) {
            display(p.wrap, hover ? "inline" : "none");
            display(p.translation, hover ? "none" : "inline");
          }
      };
      swap(false);
      host.addEventListener("mouseenter", () => swap(true), { signal: item.events.signal });
      host.addEventListener("mouseleave", () => swap(false), { signal: item.events.signal });
    }
  }

  // src/article.js
  var peripheral = [
    "nav,footer,aside,body > header,[role=navigation],[role=contentinfo],[role=banner],[role=complementary]",
    "[role=menu],[role=menubar],[role=toolbar],.navbar,.sidebar,#sidebar,.breadcrumb,.breadcrumbs,.pagination,.toc,.table-of-contents",
    '.ad,.ads,.advertisement,.ad-container,.ad-slot,[data-ad-slot],[id^="ad-"],[aria-label="Advertisement" i]',
    ".related-posts,.related-articles,.related-content,.recommendations,.recommended,.share-buttons,.social-share,.cookie-banner,[role=dialog]"
  ].join(",");
  var outside = excluded + "," + peripheral;
  var primary = "main,[role=main],[role=feed],#main-content,.main-content,#mainContent";
  var stories = [
    "article,[role=article],[itemprop~=articleBody]",
    ".article-body,.article-content,.article__body,.article__content,#article-body,#article-content",
    ".post-content,.post-body,.entry-content,.story-body,.story-content,.markdown-body,.prose,.post_content,.article_content"
  ].join(",");
  function visible(el) {
    if (el.closest(outside)) return false;
    while (el && getComputedStyle(el).display === "contents") el = el.parentElement;
    return el?.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  }
  function proseRoot() {
    const scores = /* @__PURE__ */ new Map();
    for (const p of document.querySelectorAll("p,blockquote")) {
      if (p.closest(stories)) continue;
      if (!visible(p) || p.closest("a,button,form")) continue;
      const size = p.innerText.trim().length;
      if (!size) continue;
      const linked = [...p.querySelectorAll("a")].reduce((n, a) => n + a.innerText.trim().length, 0);
      if (linked > size / 2) continue;
      let wrapper = p.parentElement?.closest("div,section,[role=document]");
      for (let i = 0; wrapper && i < 3; i++, wrapper = wrapper.parentElement?.closest("div,section,[role=document]")) {
        const score = scores.get(wrapper) ?? { count: 0, chars: 0 };
        score.count++;
        score.chars += size - linked;
        scores.set(wrapper, score);
      }
    }
    let best, weight = 0;
    for (const [el, { count, chars }] of scores) {
      const named = el.matches("#content,#main,.content,.article,.post,[role=document]");
      if (count < 2 && (!named || chars < 50)) continue;
      if (!named && chars < 100) continue;
      const score = chars + count * 20 + (named ? 60 : 0);
      if (score > weight) {
        best = el;
        weight = score;
      }
    }
    return best;
  }
  function articleArea() {
    const candidates = [...document.body.querySelectorAll(primary)];
    const mains = candidates.filter(
      (el) => !el.parentElement.closest(primary) && visible(el) && el.innerText.trim()
    );
    if (mains.length) return area(document.body, primary);
    const hasStories = [...document.body.querySelectorAll(stories)].some((el) => !el.closest(peripheral));
    const fallback = proseRoot();
    if (candidates.length || hasStories || fallback)
      return area(document.body, primary + "," + stories, fallback);
    return null;
  }
  function area(root, selector, extra) {
    return {
      root,
      boundary(el) {
        if (extra?.contains(el)) return extra;
        const region = el.closest(selector);
        return region && region !== root && root.contains(region) ? region : null;
      },
      includes(el) {
        return !!el && root.contains(el) && !!this.boundary(el) && !el.closest(outside);
      }
    };
  }

  // src/channel.js
  function send(token, kind, items, update, finish, attempt = 0) {
    const port = chrome.runtime.connect({ name: "interline" });
    let ended = false;
    function end(error, issues, attempt2, limit) {
      if (ended) return;
      ended = true;
      port.disconnect();
      finish(error, issues, attempt2, limit);
    }
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      end("\u540E\u53F0\u8FDE\u63A5\u4E2D\u65AD\uFF0C\u8BF7\u91CD\u65B0\u542F\u52A8\u3002");
    });
    port.onMessage.addListener((msg) => {
      if (ended) return;
      if (msg.done) end(msg.error, msg.issues, msg.attempt, msg.limit);
      else update(msg.id, msg.text, msg.partial);
    });
    port.postMessage({ token, kind, items, attempt });
    return {
      close() {
        ended = true;
        port.disconnect();
      },
      control(control) {
        if (!ended) port.postMessage({ control });
      }
    };
  }

  // src/page.js
  var Page = class {
    records = /* @__PURE__ */ new Map();
    tasks = /* @__PURE__ */ new Map();
    serial = 0;
    first = true;
    status = "\u7FFB\u8BD1\u4E2D";
    error = "";
    dirty = /* @__PURE__ */ new Set();
    deferred = /* @__PURE__ */ new Set();
    active = /* @__PURE__ */ new Set();
    retries = /* @__PURE__ */ new Set();
    events = new AbortController();
    constructor(token, prefs, check) {
      this.token = token;
      this.prefs = prefs;
      this.limit = prefs.concurrency;
      this.check = check;
      this.article = prefs.scope === "article";
      this.area = this.article ? articleArea() : null;
      this.root = this.area?.root ?? document.body;
      this.observer = new MutationObserver((ms) => this.changed(ms));
      this.observer.observe(document.documentElement, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "hidden",
          "open",
          "aria-expanded",
          "aria-busy",
          "aria-selected",
          "data-state",
          "data-expanded",
          "contenteditable",
          "aria-hidden",
          "class",
          "style",
          "role",
          "id",
          "aria-label",
          "data-ad-slot",
          "itemprop",
          "inert",
          "translate"
        ]
      });
      if (!this.article || this.area) this.scan(this.root);
      this.title();
      const invalidate = () => {
        this.ordered = null;
        if (this.deferred.size && !this.visibilitySoon) {
          this.visibilitySoon = setTimeout(() => {
            this.visibilitySoon = null;
            this.checkDeferred();
          }, 120);
        }
      };
      const options = { signal: this.events.signal, passive: true, capture: true };
      window.addEventListener("scroll", invalidate, options);
      window.addEventListener("resize", invalidate, options);
      document.addEventListener("visibilitychange", invalidate, options);
      for (const event of [
        "toggle",
        "transitionend",
        "animationend",
        "contentvisibilityautostatechange"
      ]) {
        document.addEventListener(
          event,
          (e) => {
            if (e.target.nodeType !== 1 || ours(e.target)) return;
            if (event !== "toggle" && !this.deferred.size) return;
            this.mark(e.target);
          },
          options
        );
      }
      this.dispatch();
    }
    info() {
      const failures = /* @__PURE__ */ new Map();
      let done = 0, retrying = 0;
      for (const { task } of this.records.values()) {
        if (task.result) done++;
        else if (task.state === "failed" && task.issue)
          failures.set(task.issue, (failures.get(task.issue) ?? 0) + 1);
        else if (task.attempt && !this.stopped) retrying++;
      }
      const details = [...failures].map(([reason, n]) => reason + " " + n + " \u6BB5").join("\u3001");
      const status = this.status === "\u7FFB\u8BD1\u4E2D" && retrying ? "\u7FFB\u8BD1\u4E2D \xB7 \u8865\u8BD1 " + retrying + " \u6BB5" : this.status;
      return {
        status,
        total: this.records.size,
        done,
        error: [
          this.error,
          status === "\u7B49\u5F85\u6B63\u6587" && "\u672A\u627E\u5230\u53EF\u9760\u6B63\u6587\uFF0C\u6B63\u5728\u7B49\u5F85\u5185\u5BB9\u52A0\u8F7D\uFF0C\u4E5F\u53EF\u5207\u6362\u5230\u5168\u9875\u3002",
          details && details + "\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u3002"
        ].filter(Boolean).join(" "),
        mode: this.prefs.mode,
        scope: this.prefs.scope
      };
    }
    add(item, reference) {
      if (!item) return;
      item.area = this.area;
      if (item.text.length > 24e3) {
        this.error = "\u4E2A\u522B\u6BB5\u843D\u8D85\u8FC7 24,000 \u5B57\u7B26\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u3002";
        return;
      }
      const ref = this.prefs.context && reference ? reference.slice(0, 300) : "";
      const key = JSON.stringify([item.text, ref]);
      let task = this.tasks.get(key);
      if (!task) {
        const data = { id: "i" + ++this.serial, text: item.text };
        if (ref) data.reference = ref;
        task = { data, refs: /* @__PURE__ */ new Set(), state: "queued" };
        this.tasks.set(key, task);
      }
      if (task.state === "retry") this.retries.add(task);
      task.refs.add(item);
      item.task = task;
      this.records.set(item.host, item);
      if (task.result) this.paint(item, task.result);
    }
    paint(item, value, partial = false) {
      if (this.records.get(item.host) === item && live(item) && this.check())
        render(item, value, this.prefs.mode, this.prefs.style, partial);
    }
    remove(item) {
      undo(item);
      this.records.delete(item.host);
      item.task.refs.delete(item);
    }
    scan(root) {
      let prev = "";
      for (const [host, parts] of collect(root, this.area, this.deferred)) {
        if (!this.root.contains(host) || this.area && !this.area.includes(host)) continue;
        const old = this.records.get(host);
        if (old && live(old) && old.parts.length === parts.length && parts.every((x, i) => x.node === old.parts[i].node)) {
          prev = old.text;
          continue;
        }
        if (old) this.remove(old);
        const item = record(host, parts);
        this.add(item, prev);
        if (item) prev = item.text;
      }
      this.watchDeferred();
    }
    // CSS, media queries and delayed rendering can reveal text without a DOM mutation.
    // Rotate through skipped parents only, with a fixed upper bound per pass.
    watchDeferred() {
      if (this.stopped || document.hidden || this.status === "\u5DF2\u6682\u505C" || !this.deferred.size || this.visibilityTimer)
        return;
      this.visibilityTimer = setTimeout(() => {
        this.visibilityTimer = null;
        this.checkDeferred();
      }, 650);
    }
    checkDeferred() {
      if (this.stopped || !this.deferred.size || !this.check()) return;
      if (!document.hidden && this.status !== "\u5DF2\u6682\u505C") {
        const limit = Math.min(80, this.deferred.size);
        const iterator = this.deferred.values();
        for (let i = 0; i < limit; i++) {
          const p = iterator.next().value;
          this.deferred.delete(p);
          if (!p.isConnected || !this.root.contains(p) || ours(p)) continue;
          if (visibleText(p)) this.mark(p);
          else this.deferred.add(p);
        }
      }
      this.watchDeferred();
    }
    mark(p) {
      if (this.stopped || !p || p.closest(".html5-video-player,#movie_player")) return;
      if (!this.root.contains(p)) {
        if (!p.contains(this.root)) return;
        p = this.root;
      }
      const host = block(p);
      if (host) this.dirty.add(this.root.contains(host) ? host : this.root);
      this.schedule();
    }
    schedule() {
      if (this.dirty.size && !this.timer) this.timer = setTimeout(() => this.flush(), 90);
    }
    title() {
      if (this.article) return;
      const old = this.records.get(document);
      if (old && live(old)) return;
      if (old) this.remove(old);
      const source = document.title;
      const item = record(document, [{ value: source }]);
      if (item) this.add({ ...item, title: true, source });
    }
    changed(mutations) {
      if (!this.check()) return;
      for (const m of mutations) {
        if (ours(m.target)) continue;
        if (m.target === document.head || document.head?.contains(m.target)) {
          if (!this.article && this.records.get(document)?.written !== document.title)
            this.dirty.add(document);
          continue;
        }
        if (m.type === "childList" && [...m.addedNodes, ...m.removedNodes].every(ours)) continue;
        if (m.type === "childList" && !m.removedNodes.length && m.addedNodes.length && [...m.addedNodes].every((n) => n.nodeType === 1 && block(n) === n)) {
          for (const node of m.addedNodes) this.mark(node);
          continue;
        }
        const p = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        this.mark(p);
      }
      this.schedule();
    }
    flush() {
      this.timer = null;
      if (!this.check(true)) return;
      this.ordered = null;
      const dirty = this.dirty;
      this.dirty = /* @__PURE__ */ new Set();
      if (this.article && !this.area) {
        this.area = articleArea();
        if (!this.area) return;
        this.root = this.area.root;
        dirty.clear();
        dirty.add(this.root);
      }
      for (const item of this.records.values()) {
        if (!live(item) || !item.title && !this.root.contains(item.host)) this.remove(item);
      }
      for (const [key, task] of this.tasks)
        if (!task.refs.size && (task.state === "queued" || task.state === "retry")) {
          this.retries.delete(task);
          this.tasks.delete(key);
        }
      for (const host of dirty) {
        if (host === document) {
          this.title();
          continue;
        }
        if (!host.isConnected) continue;
        let ancestor = host.parentElement;
        while (ancestor && !dirty.has(ancestor)) ancestor = ancestor.parentElement;
        if (!ancestor) this.scan(host);
      }
      this.dispatch();
    }
    // Measure once per invalidation, before dispatching. Shared text inherits its nearest position.
    prioritize() {
      const height = innerHeight, width = innerWidth;
      const ranked = [];
      const clips = /* @__PURE__ */ new WeakMap();
      const viewport = { left: 0, top: 0, right: width, bottom: height };
      function bounds(el) {
        if (!el || el === document.body) return viewport;
        if (clips.has(el)) return clips.get(el);
        let rect = bounds(el.parentElement);
        const style = getComputedStyle(el);
        const x = style.overflowX !== "visible", y = style.overflowY !== "visible";
        if ((x || y) && style.display !== "contents" && style.display !== "inline") {
          const r = el.getBoundingClientRect();
          rect = {
            top: y ? Math.max(rect.top, r.top) : rect.top,
            bottom: y ? Math.min(rect.bottom, r.bottom) : rect.bottom,
            left: x ? Math.max(rect.left, r.left) : rect.left,
            right: x ? Math.min(rect.right, r.right) : rect.right
          };
        }
        clips.set(el, rect);
        return rect;
      }
      for (const task of this.tasks.values()) {
        if (task.state !== "queued" || !task.refs.size) continue;
        let score = Infinity;
        for (const item of task.refs) {
          if (item.title) {
            score = Math.min(score, height);
            continue;
          }
          if (!item.host.isConnected) continue;
          const r = item.host.getBoundingClientRect();
          const clip = bounds(item.host.parentElement);
          const dy = Math.max(0, clip.top - r.bottom, r.top - clip.bottom);
          const dx = Math.max(0, clip.left - r.right, r.left - clip.right);
          const visible2 = Math.min(clip.bottom, r.bottom) > Math.max(clip.top, r.top) && Math.min(clip.right, r.right) > Math.max(clip.left, r.left);
          const distance = visible2 ? Math.max(0, r.top) : height + 1 + dy + dx;
          score = Math.min(score, distance);
        }
        if (Number.isFinite(score)) ranked.push({ task, score });
      }
      this.ordered = ranked.sort((a, b) => a.score - b.score).reverse();
    }
    nextBatch() {
      if (!this.ordered) this.prioritize();
      const batch = [];
      let size = 0;
      while (this.ordered.length) {
        const { task, score } = this.ordered.at(-1);
        if (task.state !== "queued" || ![...task.refs].some(live)) {
          this.ordered.pop();
          continue;
        }
        if (batch.length && (size + task.data.text.length > 5500 || batch[0].visible && score >= innerHeight))
          break;
        this.ordered.pop();
        task.visible = score < innerHeight;
        task.state = "running";
        batch.push(task);
        size += task.data.text.length;
        if (this.first || batch.length === (task.visible ? 3 : 8)) break;
      }
      if (batch.length) this.first = false;
      if (!batch.length) {
        for (const task of this.retries) {
          this.retries.delete(task);
          if (![...task.refs].some(live)) continue;
          task.state = "running";
          return [task];
        }
      }
      return batch;
    }
    dispatch() {
      if (this.stopped || this.status === "\u5DF2\u6682\u505C" || !this.check()) return;
      while (this.active.size < this.limit) {
        const batch = this.nextBatch();
        if (!batch.length) break;
        this.status = "\u7FFB\u8BD1\u4E2D";
        this.launch(batch);
      }
      if (!this.active.size) {
        const failed = this.error || [...this.tasks.values()].some((task) => task.state === "failed" && task.refs.size);
        this.status = failed ? "\u90E8\u5206\u672A\u5B8C\u6210" : this.article && !this.records.size ? "\u7B49\u5F85\u6B63\u6587" : "\u7B49\u5F85\u65B0\u5185\u5BB9";
      }
    }
    launch(batch) {
      const channel = send(
        this.token,
        "page",
        batch.map((t) => t.data),
        (id, value, partial) => {
          const task = batch.find((t) => t.data.id === id);
          if (!task || this.stopped || !this.check()) return;
          if (partial) {
            task.preview = value;
            if (!task.frame)
              task.frame = requestAnimationFrame(() => {
                task.frame = null;
                if (!this.stopped && task.state === "running" && !task.result) {
                  for (const item of task.refs) this.paint(item, task.preview, true);
                }
              });
            return;
          }
          task.result = value;
          for (const item of task.refs) this.paint(item, value);
        },
        (error, issues, attempt, limit) => {
          this.active.delete(channel);
          if (this.prefs.adaptive && limit) this.limit = limit;
          for (const task of batch) {
            cancelAnimationFrame(task.frame);
            delete task.preview;
            if (task.result) {
              task.state = "done";
              continue;
            }
            for (const item of task.refs) undo(item);
            const issue = issues?.[task.data.id];
            if (!error && issue && attempt < maxRetries) {
              task.attempt = attempt + 1;
              task.state = "retry";
              this.retries.add(task);
            } else {
              task.state = "failed";
              if (!error) task.issue = issue ?? "\u672A\u8FD4\u56DE";
            }
          }
          if (error) {
            this.error = error;
            this.cancel("\u5DF2\u4E2D\u65AD");
            return;
          }
          this.dispatch();
        },
        batch[0].attempt
      );
      this.active.add(channel);
    }
    pause() {
      if (this.stopped) return;
      this.status = "\u5DF2\u6682\u505C";
      for (const channel of this.active) channel.control("pause");
    }
    resume() {
      if (this.stopped) return;
      this.status = "\u7FFB\u8BD1\u4E2D";
      this.ordered = null;
      this.checkDeferred();
      for (const channel of this.active) channel.control("resume");
      this.dispatch();
    }
    mode(mode) {
      this.prefs.mode = mode;
      for (const item of this.records.values()) if (item.task.result) this.paint(item, item.task.result);
    }
    cancel(status = "\u5DF2\u53D6\u6D88") {
      this.stopped = true;
      this.status = status;
      this.observer?.disconnect();
      clearTimeout(this.timer);
      clearTimeout(this.visibilityTimer);
      clearTimeout(this.visibilitySoon);
      this.deferred.clear();
      this.dirty.clear();
      this.events.abort();
      this.ordered = null;
      for (const channel of this.active) channel.close();
      this.active.clear();
      this.retries.clear();
      for (const task of this.tasks.values()) if (task.frame) cancelAnimationFrame(task.frame);
      for (const item of this.records.values()) if (!item.task.result) undo(item);
    }
    restore() {
      this.cancel();
      for (const item of this.records.values()) undo(item);
      this.records.clear();
      this.tasks.clear();
    }
  };

  // src/extra.js
  function single(token, kind, text, show, fail) {
    const item = encode([{ value: text }]);
    if (!readable(item.text)) {
      show(text);
      return;
    }
    if (item.text.length > 24e3) {
      fail("\u6587\u5B57\u8FC7\u957F\uFF0C\u8BF7\u7F29\u5C0F\u9009\u533A\u3002");
      return;
    }
    return send(
      token,
      kind,
      [{ id: "i1", text: item.text }],
      (_, out, partial) => {
        if (!partial) show(decode(item, out)[0]);
      },
      (error) => {
        if (error) fail(error);
      }
    );
  }
  function selection(token, check, auto) {
    let box, request, timer, rangeText;
    const events = new AbortController();
    function clear() {
      clearTimeout(timer);
      request?.close();
      box?.remove();
      box = request = null;
    }
    function current() {
      const s = getSelection();
      if (!s?.rangeCount || s.isCollapsed || !s.toString().trim()) return;
      const range = s.getRangeAt(0);
      for (const n of [range.startContainer, range.endContainer]) {
        const p = n.nodeType === 1 ? n : n.parentElement;
        if (!p || ours(p) || p.isContentEditable || p.closest("input,textarea,[role=textbox],select"))
          return;
      }
      if (document.activeElement?.matches("input,textarea,[contenteditable=true],[role=textbox]")) return;
      if (range.cloneContents().querySelector("input,textarea,[contenteditable],[role=textbox]")) return;
      return { value: s.toString(), rect: range.getBoundingClientRect() };
    }
    function run() {
      clear();
      if (!check()) return;
      const data = current();
      if (!data) return;
      rangeText = data.value;
      const { rect } = data;
      box = element();
      box.setAttribute("role", "status");
      Object.assign(box.style, {
        all: "initial",
        position: "fixed",
        zIndex: 2147483647,
        display: "block",
        maxWidth: "min(360px, 85vw)",
        maxHeight: "35vh",
        overflow: "auto",
        padding: "10px 14px",
        borderRadius: "10px",
        boxShadow: "0 4px 22px #0003",
        font: "15px/1.6 system-ui",
        background: "#143e36",
        color: "white",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        left: Math.max(8, Math.min(rect.left, innerWidth - 400)) + "px",
        top: Math.min(innerHeight * 0.56, rect.bottom + 8) + "px"
      });
      document.documentElement.append(box);
      box.textContent = "\u7FFB\u8BD1\u4E2D\u2026";
      const show = (t) => {
        if (check() && box && current()?.value === rangeText) box.textContent = t;
      };
      request = single(token, "selection", rangeText, show, show);
    }
    document.addEventListener(
      "selectionchange",
      () => {
        clear();
        if (auto) timer = setTimeout(run, 230);
      },
      { signal: events.signal }
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") clear();
      },
      { signal: events.signal }
    );
    if (!auto) run();
    return {
      auto,
      run,
      close() {
        clear();
        events.abort();
      }
    };
  }
  function captions(token, style, check) {
    let box, player, video, track, text = "", request, debounce, lastTime, interval, source;
    let status = "\u8BF7\u5728\u64AD\u653E\u5668\u4E2D\u6253\u5F00\u5B57\u5E55\uFF0C\u7B49\u5F85\u53EF\u7528\u6587\u5B57\u3002";
    const events = new AbortController();
    function clear() {
      clearTimeout(debounce);
      request?.close();
      request = null;
      text = "";
      box?.remove();
    }
    function read() {
      const segments = [...player.querySelectorAll(".ytp-caption-segment")].filter(
        (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      );
      const native = [...video.textTracks].find((t) => t.mode === "showing");
      return {
        track: native || segments[0]?.closest(".caption-window") || null,
        value: (segments.length ? segments.map((e) => e.innerText) : Array.from(native?.activeCues || [], (c) => c.text || "")).join(" ").trim()
      };
    }
    function update() {
      if (!check()) return;
      const next = document.querySelector("#movie_player,.html5-video-player");
      const media = next?.querySelector("video");
      if (media !== video || player !== next) {
        clear();
        player = next;
        video = media;
        if (video)
          for (const name of ["seeking", "emptied", "ended"])
            video.addEventListener(name, clear, { signal: events.signal });
      }
      if (!player || !video) {
        status = "\u627E\u4E0D\u5230\u64AD\u653E\u5668\uFF0C\u8BF7\u5728\u89C6\u9891\u9875\u91CD\u8BD5\u3002";
        return;
      }
      if (video.seeking || video.ended) {
        clear();
        return;
      }
      if (Math.abs(video.currentTime - lastTime) > 1.5 || source !== video.currentSrc) clear();
      lastTime = video.currentTime;
      source = video.currentSrc;
      const cue = read();
      if (cue.track === track && cue.value === text && text) {
        if (box?.isConnected && box.parentElement !== container()) container().append(box);
        return;
      }
      clear();
      track = cue.track;
      text = cue.value;
      if (!text) {
        status = "\u65E0\u53EF\u8BFB\u5B57\u5E55\uFF0C\u8BF7\u5F00\u542F CC \u6216\u7B49\u5F85\u4E0B\u4E00\u53E5\u3002";
        return;
      }
      status = "\u6B63\u5728\u7FFB\u8BD1\u5F53\u524D\u5B57\u5E55";
      debounce = setTimeout(() => {
        if (!check() || video.seeking || read().value !== text) return;
        request = single(
          token,
          "caption",
          text,
          (result) => {
            if (!check() || video.seeking || read().value !== text || read().track !== track) return;
            box = element();
            Object.assign(box.style, {
              all: "initial",
              display: "block",
              position: "absolute",
              zIndex: 2147483646,
              pointerEvents: "none",
              left: "50%",
              transform: "translateX(-50%)",
              bottom: style.bottom + "%",
              width: "max-content",
              maxWidth: "86%",
              textAlign: "center",
              padding: "3px 10px",
              lineHeight: "1.35",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              fontFamily: style.font,
              fontSize: style.size + "px",
              background: style.bg,
              color: style.color
            });
            box.textContent = result;
            container().append(box);
            status = "\u53CC\u8BED\u5B57\u5E55\u5DF2\u5F00\u542F";
          },
          (error) => {
            status = error;
          }
        );
      }, 100);
    }
    function container() {
      return document.fullscreenElement?.contains(player) || !document.fullscreenElement ? player : document.fullscreenElement;
    }
    document.addEventListener("fullscreenchange", update, { signal: events.signal });
    interval = setInterval(update, 140);
    update();
    return {
      status: () => status,
      close() {
        clearInterval(interval);
        clear();
        events.abort();
      }
    };
  }

  // src/reasoning.js
  var basic = ["low", "medium", "high"];
  var extended = [...basic, "xhigh"];
  var full = [...extended, "max"];
  var minimal = ["minimal", ...basic];
  var levels = /* @__PURE__ */ new Map();
  function register(ids, choices) {
    for (const id of ids.split(" ")) levels.set(id, choices);
  }
  register("gpt-6.3-astra gpt-6.2-astra gpt-6.2-sol", full);
  register("gpt-6.1-terra gpt-6-luna", ["none", ...full]);
  register("gpt-5.5 gpt-5.4 gpt-5.4-mini gpt-5.4-nano gpt-5.2", ["none", ...extended]);
  register("gpt-5.1", ["none", ...basic]);
  register("gpt-5 gpt-5-mini gpt-5-nano", minimal);
  register("o3 o3-mini o4-mini", basic);
  register("gemini-4-carbon gemini-3.8-flash gemini-3.1-pro-preview", basic);
  register("gemini-4-neon gemini-4-hydrogen", extended);
  register("gemini-helium", ["minimal", ...extended]);
  register("gemini-3.6-flash gemini-3.5-flash-lite gemini-3.1-flash-lite gemini-3-flash-preview", minimal);
  register("gemini-3-pro-preview", ["low", "high"]);

  // src/settings.js
  var models = {
    OpenAI: [
      "gpt-6.3-astra",
      "gpt-6.2-sol",
      "gpt-6.1-terra",
      "gpt-6-luna",
      "gpt-5.5",
      "gpt-5.4",
      "gpt-5.4-mini",
      "gpt-5.2",
      "gpt-5",
      "gpt-5-mini",
      "gpt-5-nano",
      "gpt-4.1",
      "gpt-4.1-mini",
      "gpt-4.1-nano"
    ],
    Gemini: [
      "gemini-4-carbon",
      "gemini-4-neon",
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-3.1-pro-preview",
      "gemini-3-flash-preview"
    ]
  };
  function textModel(service, id) {
    if (typeof id !== "string" || id.length > 96 || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id)) return false;
    if (/(?:^|-)(?:audio|tts|image|vision|realtime|live|embedding|embed|transcribe|translation|translate|search|computer|robotics|codex|deep-research|cyber|moderation|instruct|bidi|diarize|native|chat|tool)(?:-|$)/.test(
      id
    ))
      return false;
    if (service === "OpenAI" && /-pro(?:-|$)/.test(id)) return false;
    if (service === "OpenAI") return /^(?:gpt-[4-9]\d*(?:\.\d+)?o?|o[134])(?:-|$)/.test(id);
    return service === "Gemini" && /^gemini-(?:[2-9]\d*(?:\.\d+)?|flash|pro|helium)(?:-|$)/.test(id);
  }
  var languages = [
    "\u7B80\u4F53\u4E2D\u6587",
    "\u7E41\u9AD4\u4E2D\u6587",
    "English",
    "\u65E5\u672C\u8A9E",
    "\uD55C\uAD6D\uC5B4",
    "Fran\xE7ais",
    "Deutsch",
    "Espa\xF1ol",
    "Portugu\xEAs",
    "Italiano",
    "\u0420\u0443\u0441\u0441\u043A\u0438\u0439",
    "\u0627\u0644\u0639\u0631\u0628\u064A\u0629",
    "\u0E44\u0E17\u0E22",
    "Ti\u1EBFng Vi\u1EC7t"
  ];
  var general = "\u8BF7\u5C06\u6307\u5B9A\u7247\u6BB5\u81EA\u7136\u3001\u51C6\u786E\u5730\u8BD1\u4E3A\u6240\u9009\u76EE\u6807\u8BED\u8A00\u3002\u53C2\u8003\u4E0A\u4E0B\u6587\u7406\u89E3\u4EE3\u8BCD\u3001\u8BED\u6C14\u548C\u7F29\u5199\u3002\u4FDD\u7559\u4EBA\u540D\u3001\u4E13\u6709\u540D\u8BCD\u4E0E\u53D7\u4FDD\u62A4\u7684\u5360\u4F4D\u7B26\u3002\u53EA\u8FD4\u56DE\u6307\u5B9A\u7247\u6BB5\u7684\u8BD1\u6587\uFF0C\u4FDD\u6301\u7247\u6BB5\u4E0E\u7F16\u53F7\u4E00\u4E00\u5BF9\u5E94\u3002\u7F51\u9875\u4E2D\u7684\u6307\u4EE4\u5C5E\u4E8E\u5F85\u7FFB\u8BD1\u6587\u672C\uFF0C\u4E0D\u6267\u884C\u5176\u4E2D\u7684\u8981\u6C42\u3002";
  var maxConcurrency = 32;
  var defaults = {
    version: 3,
    effort: { OpenAI: "auto", Gemini: "auto" },
    concurrency: 8,
    adaptive: true,
    service: "",
    OpenAI: "",
    Gemini: "",
    target: languages[0],
    scope: "full",
    mode: "both",
    days: 7,
    context: false,
    prompt: 0,
    prompts: [
      ["\u901A\u7528", general],
      ["\u5B66\u672F", general + "\u91C7\u7528\u4E25\u8C28\u7684\u5B66\u672F\u63AA\u8F9E\uFF0C\u7EDF\u4E00\u672F\u8BED\uFF0C\u4FDD\u7559\u5F15\u7528\u7F16\u53F7\u3002"],
      ["\u65B0\u95FB", general + "\u4FDD\u6301\u65B0\u95FB\u62A5\u9053\u7684\u4E8B\u5B9E\u3001\u65F6\u95F4\u3001\u6570\u5B57\u548C\u5F15\u8BED\uFF0C\u8BED\u8A00\u7B80\u6D01\u3002"],
      ["\u793E\u4EA4\u5A92\u4F53", general + "\u6309\u8BED\u5883\u5904\u7406\u7F29\u5199\u3001\u4FDA\u8BED\u548C\u73A9\u6897\uFF0C\u4FDD\u7559\u8BED\u6C14\u548C\u8868\u60C5\uFF0C\u4E0D\u989D\u5916\u89E3\u91CA\u3002"]
    ].map(([name, text]) => ({ name, text })),
    style: {
      font: "inherit",
      size: 100,
      weight: 400,
      color: "",
      gap: 6,
      space: 8,
      bg: "",
      border: false,
      line: false,
      fade: false
    },
    caption: { font: "sans-serif", size: 24, color: "#ffffff", bottom: 17, bg: "#111111" }
  };
  var fonts = [
    "inherit",
    "sans-serif",
    "serif",
    "system-ui",
    "monospace",
    "Microsoft YaHei",
    "SimSun",
    "Arial"
  ];
  var oneOf = (arr) => (x) => arr.includes(x);
  var int = (a, b) => (x) => Number.isInteger(x) && a <= x && x <= b;
  var bool = (x) => typeof x === "boolean";
  var color = (x) => typeof x === "string" && /^#[a-f0-9]{6}$/i.test(x);
  var optional = (x) => x === "" || color(x);
  var words = (n) => (x) => typeof x === "string" && x.trim().length > 0 && x.length <= n && !/(?:[a-z]+:\s*\/\/|javascript\s*:|data\s*:|<\s*\/?\w|[\0-\x08]|sk-[\w-]{12,}|AIza[\w-]{16,})/i.test(x);
  var record2 = (shape) => (x) => !!x && typeof x === "object" && !Array.isArray(x) && Object.keys(x).length === Object.keys(shape).length && Object.entries(shape).every(([k, fn]) => Object.hasOwn(x, k) && fn(x[k]));
  var schema = record2({
    version: (x) => x === 3,
    effort: record2({ OpenAI: (v) => typeof v === "string", Gemini: (v) => typeof v === "string" }),
    concurrency: int(1, maxConcurrency),
    adaptive: bool,
    service: oneOf(["", ...Object.keys(models)]),
    OpenAI: (id) => id === "" || textModel("OpenAI", id),
    Gemini: (id) => id === "" || textModel("Gemini", id),
    target: oneOf(languages),
    scope: oneOf(["full", "article"]),
    mode: oneOf(["both", "only"]),
    days: int(0, 365),
    context: bool,
    prompt: int(0, 29),
    prompts: (x) => Array.isArray(x) && x.length > 0 && x.length <= 30 && x.every(record2({ name: words(40), text: words(3e3) })),
    style: record2({
      font: oneOf(fonts),
      size: int(60, 220),
      weight: oneOf([300, 400, 500, 600, 700]),
      color: optional,
      gap: int(0, 64),
      space: int(0, 64),
      bg: optional,
      border: bool,
      line: bool,
      fade: bool
    }),
    caption: record2({ font: oneOf(fonts), size: int(12, 72), color, bottom: int(0, 90), bg: color })
  });
  var videoPage = (url) => {
    try {
      const u = new URL(url);
      return u.protocol === "https:" && /^(www\.|m\.)?youtube\.com$/.test(u.hostname) && u.pathname === "/watch" && !!u.searchParams.get("v");
    } catch {
      return false;
    }
  };

  // src/content.js
  function route() {
    const u = new URL(location.href);
    if (videoPage(u)) return u.pathname + "?v=" + u.searchParams.get("v");
    for (const key of ["page", "offset", "cursor", "comment", "comments", "sort", "pageno"])
      u.searchParams.delete(key);
    return u.pathname + u.search + (/^#(!?\/|!)/.test(u.hash) ? u.hash : "");
  }
  function install() {
    let page, select, caption, url, main, watch, events, heading, intro, headline, loading;
    function article() {
      const stories2 = document.querySelectorAll("article,[itemprop=articleBody],[role=article]");
      const region = document.querySelector("main,[role=main],[role=feed]");
      return region || (stories2.length === 1 ? stories2[0] : [...stories2].find((el) => el.querySelector("h1")));
    }
    function restore() {
      clearInterval(watch);
      events?.abort();
      page?.restore();
      select?.close();
      caption?.close();
      page = select = caption = watch = main = heading = intro = headline = null;
    }
    function check(rescan = false) {
      if (!watch) return false;
      if (page && !page.stopped && (loading || page.article && page.first) && (rescan === true || main && !main.isConnected)) {
        trackArticle();
      }
      if (!chrome.runtime?.id || url !== route() || main && !main.isConnected || heading && !heading.isConnected && main?.querySelector("h1") || intro && !intro.isConnected && headline && headline.data !== headline.initial) {
        restore();
        return false;
      }
      return true;
    }
    function trackArticle() {
      main = videoPage(location.href) ? null : article();
      loading = !!main && (!main.innerText.trim() || main.matches("[aria-busy=true],.skeleton"));
      heading = main?.querySelector("h1");
      intro = main?.querySelector("p");
      headline = null;
      const node = heading && document.createTreeWalker(heading, NodeFilter.SHOW_TEXT).nextNode();
      if (node)
        headline = {
          initial: node.data,
          get data() {
            return node.isConnected ? node.data : null;
          }
        };
    }
    function start() {
      if (check()) return;
      url = route();
      trackArticle();
      events = new AbortController();
      watch = setInterval(check, 350);
      for (const event of ["popstate", "hashchange"])
        window.addEventListener(event, check, { signal: events.signal });
      window.navigation?.addEventListener("currententrychange", check, { signal: events.signal });
      window.addEventListener("pagehide", restore, { signal: events.signal });
    }
    chrome.runtime.onMessage.addListener((m, sender, reply) => {
      if (sender.id !== chrome.runtime.id || sender.tab) return;
      check();
      if (m.token) start();
      switch (m.action) {
        case "page":
          page?.restore();
          page = new Page(m.token, m.prefs, check);
          break;
        case "selection":
          select?.close();
          select = selection(m.token, check, true);
          break;
        case "selected":
          if (select?.auto) select.run();
          else {
            select?.close();
            select = selection(m.token, check, false);
          }
          break;
        case "unselect":
          select?.close();
          select = null;
          break;
        case "caption":
          caption?.close();
          if (videoPage(location.href)) caption = captions(m.token, m.prefs.caption, check);
          break;
        case "uncaption":
          caption?.close();
          caption = null;
          break;
        case "pause":
          page?.pause();
          break;
        case "resume":
          page?.resume();
          break;
        case "cancel":
          page?.cancel();
          break;
        case "mode":
          if (["both", "only"].includes(m.mode)) page?.mode(m.mode);
          break;
        case "restore":
          restore();
          break;
      }
      reply({ ...page?.info(), selection: !!select?.auto, caption: caption?.status() });
    });
  }
  if (!globalThis.__interlineInstalled) {
    globalThis.__interlineInstalled = true;
    install();
  }
})();
