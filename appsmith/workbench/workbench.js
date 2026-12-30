/* Prodtus workbench: one Custom widget per Appsmith page renders the whole page in the Prodtus
   design system. Data comes in through appsmith.model (bound to the page's queries); clicks go out
   through appsmith.triggerEvent. No secrets here: queries run on the Appsmith server.
   All text is set with textContent (h() below); links are checked to be http(s). */
(function () {
  "use strict";

  var PAGES = [
    { id: "overview", label: "Overview", appsmith: "Overview", icon: "home" },
    { id: "prospects", label: "Prospecting queue", appsmith: "Prospecting queue", icon: "inbox" },
    { id: "accounts", label: "Companies", appsmith: "Companies", icon: "building" },
    { id: "contacts", label: "Contacts", appsmith: "Contacts", icon: "users" },
    { id: "signals", label: "Signals", appsmith: "Signals", icon: "radio" },
    { id: "campaigns", label: "Campaigns", appsmith: "Campaigns", icon: "target" },
    { id: "outbound", label: "Outbound", appsmith: "Outbound", icon: "send" },
    { id: "workflows", label: "Workflow centre", appsmith: "Workflow centre", icon: "flow" },
  ];

  // Lucide icons (ISC), 1.5px stroke, drawn with currentColor.
  var ICONS = {
    check: '<circle cx="12" cy="12" r="10"/><path d="m16 9-5.5 5.5L8 12"/>',
    x: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
    home: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
    radio: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M19.1 4.9C23 8.8 23 15.1 19.1 19"/><circle cx="12" cy="12" r="2"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
    flow: '<rect x="3" y="3" width="8" height="8" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
  };
  function icon(name) {
    var s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "1.5");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name] || ""; // constant markup above, never data
    return s;
  }

  // ── tiny DOM helper: h("div", {class: "x", onclick: fn}, child, "text") ──
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === undefined || v === null || v === false) return;
        if (k.indexOf("on") === 0 && typeof v === "function") el.addEventListener(k.slice(2), v);
        else if (k === "class") el.className = v;
        else if (k === "text") el.textContent = String(v);
        else el.setAttribute(k, v === true ? "" : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === undefined || c === null || c === false) return;
    if (Array.isArray(c)) return c.forEach(function (x) { append(el, x); });
    el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }
  function safeUrl(u) {
    return typeof u === "string" && /^https?:\/\//i.test(u) ? u : null;
  }
  function extLink(url, label) {
    var u = safeUrl(url);
    if (!u) return h("span", { class: "wb-meta" }, "No link");
    return h("a", { href: u, target: "_blank", rel: "noopener noreferrer" }, label, h("span", { class: "sr-only" }, " (opens in a new tab)"));
  }
  function fmtNum(n) {
    return typeof n === "number" ? n.toLocaleString("en-GB") : "—";
  }
  function when(iso) {
    if (!iso) return h("span", { class: "wb-meta" }, "—");
    var t = Date.parse(iso);
    if (isNaN(t)) return h("span", {}, iso);
    var mins = Math.round((Date.now() - t) / 60000);
    var rel = mins < 1 ? "just now" : mins < 60 ? mins + " min ago" : mins < 1440 ? Math.round(mins / 60) + " h ago" : Math.round(mins / 1440) + " d ago";
    return h("time", { datetime: iso, title: new Date(t).toLocaleString("en-GB") }, rel);
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    var x = Array.prototype.map.call(b, function (v) { return (v + 256).toString(16).slice(1); }).join("");
    return x.slice(0, 8) + "-" + x.slice(8, 12) + "-" + x.slice(12, 16) + "-" + x.slice(16, 20) + "-" + x.slice(20);
  }

  var STATES = {
    succeeded: ["success", "check", "Synced"],
    needs_review: ["warning", "alert", "Needs review"],
    retrying: ["warning", "clock", "Retrying"],
    failed: ["error", "x", "Failed"],
    dead_letter: ["error", "x", "Stopped"],
    running: ["info", "clock", "Running"],
    queued: ["info", "clock", "Queued for retry"],
    unknown: ["warning", "alert", "Unknown"],
    open: ["warning", "alert", "Open"],
    resolved: ["success", "check", "Resolved"],
    dismissed: ["muted", "info", "Dismissed"],
    kept_current: ["success", "check", "Kept CRM value"],
    applied: ["success", "check", "Applied"],
    ok: ["success", "check", "OK"],
    down: ["error", "x", "Down"],
    off: ["muted", "info", "Not configured"],
    processing: ["info", "clock", "Running"],
    new: ["info", "info", "New"],
    confirmed: ["success", "check", "Kept"],
    possible_duplicate: ["warning", "alert", "Possible duplicate"],
    band_A: ["success", "check", "A"],
    band_B: ["success", "check", "B"],
    band_C: ["warning", "info", "C"],
    band_D: ["muted", "info", "D"],
    band_insufficient_data: ["muted", "alert", "Not enough data"],
    band_disqualified: ["error", "x", "Disqualified"],
    band_suppressed: ["error", "x", "Do not contact"],
    draft: ["muted", "info", "Draft"],
    pending_approval: ["warning", "clock", "Waiting for approval"],
    approved: ["success", "check", "Approved"],
    rejected: ["error", "x", "Rejected"],
    cancelled: ["muted", "info", "Cancelled"],
    sending: ["info", "clock", "Sending"],
    sent: ["info", "check", "Sent"],
    delivered: ["success", "check", "Delivered"],
    send_failed: ["error", "x", "Not sent"],
    send_unknown: ["warning", "alert", "Check provider"],
    blocked: ["error", "x", "Blocked"],
    bounced: ["error", "x", "Bounced"],
    complained: ["error", "x", "Spam complaint"],
    unsubscribed: ["muted", "x", "Unsubscribed"],
    replied: ["success", "check", "Replied"],
    meeting_booked: ["success", "check", "Meeting booked"],
    not_interested: ["muted", "info", "Not interested"],
  };
  function status(key, label) {
    var s = STATES[key] || ["muted", "info", key || "—"];
    return h("span", { class: "pt-status pt-status--" + s[0] }, icon(s[1]), label || s[2]);
  }
  var SOURCES = { google_sheets: "Sheets intake", opengtm: "Boomerang", prodtus_one: "Prodtus One" };

  // ── state ──
  var model = {};
  var ui = { params: {}, selected: null, pending: null, toast: null, confirm: null, lastY: 200, form: null, notes: {}, searchQ: "", searchFor: "global", searchSent: "" };
  document.addEventListener("click", function (e) { if (e.isTrusted || e.pageY) ui.lastY = e.pageY || ui.lastY; }, true);
  function nearClick(offset) { return "top:" + Math.max(16, ui.lastY + offset) + "px"; }
  var root;

  function page() {
    return model.page || "overview";
  }
  function trigger(name, ctx) {
    if (window.appsmith) appsmith.triggerEvent(name, ctx || {});
  }
  function load(params) {
    ui.params = params || {};
    trigger("onLoad", { params: ui.params });
  }
  function loadDetail(id) {
    ui.selected = id;
    trigger("onDetail", { params: { id: id } });
    render();
  }
  function act(action, entityRef, payload, opts) {
    var go = function () {
      var id = uuid();
      ui.pending = { id: id, action: action };
      trigger("onAction", { request_id: id, action: action, entity_ref: entityRef, payload: payload || {} });
      render();
    };
    if (opts && opts.confirm) {
      ui.confirm = { title: opts.confirm.title, body: opts.confirm.body, label: opts.confirm.label, go: go };
      render();
    } else go();
  }
  function nav(id) {
    var p = PAGES.filter(function (x) { return x.id === id; })[0];
    if (p) trigger("onNavigate", { page: p.appsmith, query: {} });
  }

  function onModel(m) {
    model = m || {};
    // An action we started has come back: tell the operator, then refresh what they see.
    var a = model.action;
    if (ui.pending && a && a.request_id === ui.pending.id && !model.actionLoading) {
      ui.toast = { ok: !!a.ok, text: a.message || (a.ok ? "Done." : "Something went wrong.") };
      var done = ui.pending;
      ui.pending = null;
      afterCrmAction(done.action, a);
      if (a.ok && done.action === "outreach.draft" && a.result && a.result.outreach_id) {
        trigger("onNavigate", { page: "Outbound", query: { status: "drafts", id: a.result.outreach_id } });
      }
      setTimeout(function () { ui.toast = null; render(); }, 6000);
      load(ui.params);
      if (ui.selected) trigger("onDetail", { params: { id: ui.selected } });
    }
    render();
  }

  // ── shell ──
  function render() {
    if (!root) return;
    var main = h("main", { class: "wb-main", id: "main" });
    var data = model.data;
    if (model.loading && !data) main.appendChild(loading());
    else if (data && data.ok === false) main.appendChild(errorBox(data.message || "This view could not load."));
    else if (!data) main.appendChild(errorBox("No data yet. If this stays, the workbench API datasource may be missing its key (see docs/runbooks/appsmith.md)."));
    else main.appendChild(VIEWS[page()](data));
    var shell = h("div", { class: "wb pt-root" }, sidebar(), h("div", { class: "wb-content" }, main), toast(), confirmBox(), aboutBox(), createBox());
    // Re-rendering replaces the DOM: keep the caret where the person is typing.
    var ae = document.activeElement;
    var fid = ae && ae.id;
    var sel = fid && typeof ae.selectionStart === "number" ? [ae.selectionStart, ae.selectionEnd] : null;
    root.replaceChildren(shell);
    if (fid) {
      var el = document.getElementById(fid);
      if (el && el !== document.activeElement) {
        el.focus();
        try { if (sel) el.setSelectionRange(sel[0], sel[1]); } catch (e) { /* not a text field */ }
      }
    }
  }

  function sidebar() {
    return h("aside", { class: "wb-side" },
      h("a", { class: "wb-logo", href: "#main", "aria-label": "prodtus workbench, skip to content" },
        h("span", { class: "wb-logo__mark" }, h("img", { src: LOGO_SRC, alt: "prodtus" })), h("span", {}, "Prodtus One")),
      searchBox(),
      h("nav", { class: "wb-nav", "aria-label": "Workbench pages" },
        PAGES.map(function (p) {
          return h("button", { type: "button", "aria-current": p.id === page() ? "page" : null, onclick: function () { nav(p.id); } }, icon(p.icon), h("span", {}, p.label));
        })),
      h("div", { class: "wb-side__foot" },
        model.user ? h("div", { class: "wb-user" }, h("span", { class: "wb-user__label" }, "Signed in as"), h("span", { class: "wb-user__email" }, model.user)) : null,
        h("button", { type: "button", class: "wb-about-link", onclick: function () { ui.about = true; render(); } }, icon("info"), h("span", {}, "About Prodtus One"))));
  }
  // Licence credits: X3, Boomerang, Hive and this workbench run on open-source software, unmodified.
  var CREDITS = [
    ["Prodtus One", "Appsmith Community Edition", "Apache License 2.0", "https://github.com/appsmithorg/appsmith"],
    ["X3", "Twenty", "GNU AGPL v3", "https://github.com/twentyhq/twenty"],
    ["Boomerang", "OpenGTM", "GNU AGPL v3", "https://github.com/debpalash/OpenGTM"],
    ["Hive", "n8n", "Sustainable Use License", "https://github.com/n8n-io/n8n"],
  ];
  function aboutBox() {
    if (!ui.about) return null;
    var close = function () { ui.about = false; render(); };
    return h("div", { class: "wb-modal-back", onkeydown: function (e) { if (e.key === "Escape") close(); } },
      h("div", { class: "wb-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "wb-about-title" },
        h("h2", { class: "wb-h2", id: "wb-about-title" }, "About Prodtus One"),
        h("p", {}, "Prodtus One brings the CRM, prospecting, scoring, signals and outbound into one place. It is built on these open-source projects, under their own licences:"),
        h("ul", { class: "wb-credits" }, CREDITS.map(function (c) {
          return h("li", {}, h("strong", {}, c[0]), " is built on ", extLink(c[3], c[1]), " (" + c[2] + ").");
        })),
        h("p", { class: "wb-meta" }, "Boomerang's interface design is inspired by Bagas Prayogo, with its mascot by koniu. Source code for each project is available at the links above."),
        h("p", { class: "wb-meta" }, "Only Boomerang's code is changed by us: it records opened emails, tags links to our site and reports results per mail. The full change is infra/opengtm/patches in the prodtus-gtm-os repository, and any user can ask their admin for a copy."),
        h("div", { class: "wb-actions" }, h("button", { class: "pt-btn pt-btn--secondary", type: "button", onclick: close, autofocus: true }, "Close"))));
  }
  function head(overline, title, sub, right) {
    return h("div", { class: "wb-head" },
      h("div", {}, h("p", { class: "wb-overline" }, overline), h("h1", { class: "wb-title" }, title), sub ? h("p", { class: "wb-sub" }, sub) : null),
      right || null);
  }
  function loading() {
    return h("div", { role: "status" }, h("p", { class: "wb-loading" }, icon("clock"), "Loading…"),
      h("div", { class: "wb-skel", style: "width:40%" }), h("div", { class: "wb-skel", style: "width:70%" }), h("div", { class: "wb-skel", style: "width:55%" }));
  }
  function errorBox(msg) {
    return h("div", { class: "wb-error", role: "alert" },
      h("h3", {}, icon("x"), "Could not load this page"),
      h("p", {}, msg),
      h("button", { class: "pt-btn pt-btn--secondary wb-btn-sm", type: "button", onclick: function () { load(ui.params); } }, "Try again"));
  }
  function empty(title, text) {
    return h("div", { class: "wb-empty" }, h("h3", { class: "wb-h3" }, title), text ? h("p", {}, text) : null);
  }
  function toast() {
    if (!ui.toast && !ui.pending) return h("div", { class: "sr-only", role: "status", "aria-live": "polite" });
    if (ui.pending) return h("div", { class: "wb-toast", style: nearClick(24), role: "status", "aria-live": "polite" }, icon("clock"), "Working on it…");
    return h("div", { class: "wb-toast " + (ui.toast.ok ? "wb-toast--ok" : "wb-toast--bad"), style: nearClick(24), role: "status", "aria-live": "polite" },
      icon(ui.toast.ok ? "check" : "x"), ui.toast.text);
  }
  function confirmBox() {
    if (!ui.confirm) return null;
    var c = ui.confirm;
    var close = function () { ui.confirm = null; render(); };
    var box = h("div", { class: "wb-modal-back", onkeydown: function (e) { if (e.key === "Escape") close(); } },
      h("div", { class: "wb-modal", style: "margin-" + nearClick(-160), role: "dialog", "aria-modal": "true", "aria-labelledby": "wb-confirm-title" },
        h("h2", { class: "wb-h2", id: "wb-confirm-title" }, c.title),
        h("p", {}, c.body),
        h("div", { class: "wb-actions" },
          h("button", { class: "pt-btn pt-btn--primary", type: "button", "data-confirm": "yes", onclick: function () { ui.confirm = null; c.go(); } }, c.label),
          h("button", { class: "pt-btn pt-btn--secondary", type: "button", onclick: close }, "Cancel"))));
    setTimeout(function () { var b = box.querySelector("button"); if (b) b.focus(); }, 0);
    return box;
  }
  function busy() {
    return !!ui.pending || !!model.actionLoading;
  }
  function btn(label, onclick, kind) {
    return h("button", { class: "pt-btn wb-btn-sm " + (kind === "primary" ? "pt-btn--primary" : "pt-btn--secondary"), type: "button", disabled: busy() || !onclick || null, onclick: onclick || null }, label);
  }
  function table(cols, rows, opts) {
    opts = opts || {};
    return h("div", { class: "wb-table-wrap" },
      h("table", { class: "wb-table" },
        opts.caption ? h("caption", { class: "sr-only" }, opts.caption) : null,
        h("thead", {}, h("tr", {}, cols.map(function (c) { return h("th", { scope: "col", class: c.num ? "num" : null }, c.label); }))),
        h("tbody", {}, rows.map(function (r) {
          var tr = h("tr", opts.onRow ? {
            class: "is-link", tabindex: "0", "aria-selected": opts.selected && opts.selected(r) ? "true" : null,
            onclick: function () { opts.onRow(r); }, onkeydown: function (e) { if (e.key === "Enter") opts.onRow(r); },
          } : {});
          cols.forEach(function (c) { tr.appendChild(h("td", { class: c.num ? "num" : null }, c.cell(r))); });
          return tr;
        }))));
  }
  function subjectCell(p) {
    return [h("div", { class: "wb-cell-main" }, p.subject || "(no company name)"), h("div", { class: "wb-cell-sub" }, SOURCES[p.sourceSystem] || p.sourceSystem)];
  }

  // ── review items and conflicts (used on Overview and Prospecting queue) ──
  function reviewList(items, withActions) {
    if (!items.length) return empty("Nothing waiting for review", "New records that need a person show up here.");
    return h("ul", { class: "wb-list" }, items.map(function (r) {
      return h("li", {},
        h("div", {}, h("div", { class: "wb-cell-main" }, r.reasonText || r.reason),
          h("div", { class: "wb-cell-sub" }, (r.sourceRef || "") + " · ", when(r.createdAt)),
          r.details ? h("div", { class: "wb-cell-sub" }, r.details) : null),
        withActions ? h("div", { class: "wb-actions" },
          btn("Resolved", function () { act("review.resolve", r.id, { decision: "resolved" }); }),
          btn("Dismiss", function () { act("review.resolve", r.id, { decision: "dismissed" }); })) : status(r.status));
    }));
  }
  function conflictList(items, withActions) {
    if (!items.length) return empty("No field conflicts", "When a source disagrees with a value already in X3, it is logged here and X3 is left alone.");
    return h("ul", { class: "wb-list" }, items.map(function (c) {
      return h("li", {},
        h("div", {},
          h("div", { class: "wb-cell-main" }, c.field + " on ", c.recordUrl ? extLink(c.recordUrl, "this company") : c.entityType),
          h("div", { class: "wb-cell-sub" }, "In X3: “" + (c.current || "") + "” · " + (SOURCES[c.source] || c.source) + " says: “" + (c.proposed || "") + "”"),
          h("div", { class: "wb-cell-sub" }, when(c.createdAt))),
        withActions && c.status === "open" ? h("div", { class: "wb-actions" },
          btn("Keep CRM value", function () { act("conflict.resolve", c.id, { decision: "keep_current" }); }),
          c.canApply ? btn("Use new value", function () {
            act("conflict.resolve", c.id, { decision: "apply_proposed" }, { confirm: {
              title: "Change " + c.field + " in X3?",
              body: "This replaces “" + c.current + "” with “" + c.proposed + "” on the company in X3. It is checked against the current value first and recorded with your name.",
              label: "Change it" } });
          }) : null) : status(c.status));
    }));
  }

  // ── views ──
  var VIEWS = {};

  VIEWS.overview = function (d) {
    var maxDay = Math.max.apply(null, [1].concat(d.chart.map(function (b) { return b.succeeded + b.failed + b.review; })));
    return h("div", {},
      head("Today", "Overview", "Live numbers from X3 and the integration log. Nothing here is sample data.",
        h("span", { class: "wb-meta" }, "Updated ", when(d.generatedAt))),
      h("div", { class: "wb-grid wb-grid--kpi" }, d.kpis.map(function (k) {
        return h("div", { class: "wb-kpi" },
          h("div", { class: "wb-kpi__num" + (k.available ? (k.id === "review" && k.value ? " wb-kpi__num--accent" : "") : " wb-kpi__num--na") }, k.available ? fmtNum(k.value) : "Unavailable"),
          h("div", { class: "wb-kpi__label" }, k.label),
          h("div", { class: "wb-kpi__note" }, k.note));
      })),
      h("div", { class: "wb-section wb-split" },
        h("section", { class: "wb-panel", "aria-labelledby": "chart-h" },
          h("h2", { class: "wb-h2", id: "chart-h" }, chartTitle(d.chart)),
          h("div", { class: "wb-chart", role: "img", "aria-label": chartLabel(d.chart) }, d.chart.map(function (b) {
            var pct = function (n) { return (n / maxDay * 100).toFixed(1) + "%"; };
            return h("div", { class: "wb-bar-col", title: b.day + ": " + b.succeeded + " synced, " + b.failed + " failed, " + b.review + " for review" },
              h("div", { class: "wb-bar wb-bar--ok", style: "height:" + pct(b.succeeded) }),
              h("div", { class: "wb-bar wb-bar--review", style: "height:" + pct(b.review) }),
              h("div", { class: "wb-bar wb-bar--bad", style: "height:" + pct(b.failed) }));
          })),
          h("div", { class: "wb-chart-x", "aria-hidden": "true" }, d.chart.map(function (b, i) { return h("span", {}, i % 2 ? "" : b.day.slice(8)); })),
          h("div", { class: "wb-legend" },
            h("span", {}, h("i", { style: "background:var(--chart-1)" }), "Synced"),
            h("span", {}, h("i", { style: "background:var(--chart-3)" }), "For review"),
            h("span", {}, h("i", { style: "background:var(--chart-4)" }), "Failed"))),
        h("section", { class: "wb-panel", "aria-labelledby": "nt-h" },
          h("h2", { class: "wb-h2", id: "nt-h" }, "Not tracked yet"),
          h("ul", { class: "wb-list" }, d.unavailable.map(function (u) {
            return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, u.label), h("div", { class: "wb-cell-sub" }, u.reason)));
          })))),
      h("div", { class: "wb-section wb-grid wb-grid--2" },
        h("section", { class: "wb-panel" },
          h("div", { class: "wb-head", style: "margin-bottom:16px" }, h("h2", { class: "wb-h2", style: "margin:0" }, "Waiting for review"),
            h("button", { class: "wb-linkbtn", type: "button", onclick: function () { nav("prospects"); } }, "Open the queue")),
          reviewList(d.queues.review, false),
          d.queues.conflicts.length ? h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Field conflicts"), conflictList(d.queues.conflicts, false)) : null),
        h("section", { class: "wb-panel" },
          h("div", { class: "wb-head", style: "margin-bottom:16px" }, h("h2", { class: "wb-h2", style: "margin:0" }, "Needs attention"),
            h("button", { class: "wb-linkbtn", type: "button", onclick: function () { nav("workflows"); } }, "Workflow centre")),
          d.queues.attention.length ? h("ul", { class: "wb-list" }, d.queues.attention.map(function (p) {
            return h("li", {}, h("div", {}, subjectCell(p), p.error ? h("div", { class: "wb-cell-sub" }, p.error) : null), status(p.state));
          })) : empty("All syncs healthy", "Failed or stopped syncs appear here with a retry button."))),
      h("section", { class: "wb-section" },
        h("h2", { class: "wb-h2" }, "Latest prospects"),
        d.queues.recent.length ? prospectTable(d.queues.recent, false) : empty("No prospects yet", "Tick ready_to_sync on a row in the intake sheet, or approve a row in Boomerang.")));
  };
  function chartTitle(chart) {
    var ok = 0, bad = 0;
    chart.forEach(function (b) { ok += b.succeeded; bad += b.failed; });
    if (!ok && !bad) return "No syncs in the last 14 days";
    if (!bad) return ok + " syncs in 14 days, none failed";
    return Math.round(ok / (ok + bad) * 100) + "% of syncs succeeded in the last 14 days";
  }
  function chartLabel(chart) {
    return "Daily sync outcomes for the last 14 days. " + chart.filter(function (b) { return b.succeeded + b.failed + b.review; })
      .map(function (b) { return b.day + ": " + b.succeeded + " synced, " + b.review + " for review, " + b.failed + " failed"; }).join("; ");
  }

  function prospectTable(items, withActions) {
    return table([
      { label: "Company", cell: subjectCell },
      { label: "Status", cell: function (p) { return [status(p.state), p.error ? h("div", { class: "wb-cell-sub" }, p.error) : null]; } },
      { label: "Received", cell: function (p) { return when(p.receivedAt); } },
      { label: "X3", cell: function (p) { return p.companyUrl ? extLink(p.companyUrl, "Open") : h("span", { class: "wb-meta" }, "—"); } },
      withActions ? { label: "Action", cell: function (p) {
        return p.canRelease ? btn("Retry", function () {
          act("event.release", p.key, {}, { confirm: { title: "Retry this sync?", body: "This clears the failed attempts so the next run tries again. Fix the cause first, or it will fail again.", label: "Retry" } });
        }) : h("span", { class: "wb-meta" }, "—");
      } } : null,
    ].filter(Boolean), items, { caption: "Prospects" });
  }

  VIEWS.prospects = function (d) {
    var p = ui.params;
    var states = [["", "All"], ["needs_review", "Needs review"], ["attention", "Needs attention"], ["succeeded", "Synced"], ["running", "Running"]];
    var attention = (d.counts.failed || 0) + (d.counts.dead_letter || 0) + (d.counts.retrying || 0) + (d.counts.unknown || 0);
    var count = function (k) { return k === "" ? null : k === "attention" ? attention : d.counts[k] || 0; };
    var search = h("input", { id: "q", type: "search", value: p.search || "", placeholder: "Company or domain" });
    var source = h("select", { id: "src" },
      [["", "All sources"], ["google_sheets", "Sheets intake"], ["opengtm", "Boomerang"]].map(function (o) { return h("option", { value: o[0], selected: (p.source || "") === o[0] || null }, o[1]); }));
    var apply = function (extra) { load(Object.assign({}, p, { search: search.value, source: source.value, offset: 0 }, extra || {})); };
    search.addEventListener("keydown", function (e) { if (e.key === "Enter") apply(); });
    source.addEventListener("change", function () { apply(); });
    return h("div", {},
      head("Daily review", "Prospecting queue", "Everything that came in from the intake sheet and Boomerang, with what happened to it."),
      h("div", { class: "wb-filters", role: "search" },
        h("div", { class: "wb-pills", role: "group", "aria-label": "Filter by status" }, states.map(function (s) {
          var c = count(s[0]);
          return h("button", { class: "pt-tag pt-tag--filter", type: "button", "aria-pressed": (p.state || "") === s[0] ? "true" : "false", onclick: function () { apply({ state: s[0] }); } },
            s[1], c === null ? null : h("span", { class: "count" }, " " + c));
        })),
        h("label", { class: "pt-field", for: "q" }, "Search", search),
        h("label", { class: "pt-field", for: "src" }, "Source", source)),
      d.items.length ? prospectTable(d.items, true) : empty("Nothing matches", "Try another status or clear the search."),
      pager(d),
      h("div", { class: "wb-section wb-grid wb-grid--2" },
        h("section", { class: "wb-panel" }, h("h2", { class: "wb-h2" }, "Records waiting for review (" + d.review.length + ")"), reviewList(d.review, true),
          h("p", { class: "wb-note" }, "Fix the row at its source (sheet or Boomerang) so it syncs, then mark it resolved. Dismiss records you do not want in X3.")),
        h("section", { class: "wb-panel" }, h("h2", { class: "wb-h2" }, "Field conflicts (" + d.conflicts.length + ")"), conflictList(d.conflicts, true))));
  };
  function pager(d) {
    if (d.total <= d.limit) return h("p", { class: "wb-note" }, d.total + (d.total === 1 ? " record" : " records"));
    var to = Math.min(d.offset + d.limit, d.total);
    return h("div", { class: "wb-pager" },
      h("span", {}, "Showing " + (d.offset + 1) + "–" + to + " of " + d.total),
      h("div", { class: "wb-actions" },
        btn("Previous", d.offset > 0 ? function () { load(Object.assign({}, ui.params, { offset: Math.max(0, d.offset - d.limit) })); } : null),
        btn("Next", to < d.total ? function () { load(Object.assign({}, ui.params, { offset: d.offset + d.limit })); } : null)));
  }

  VIEWS.accounts = function (d) {
    var p = ui.params;
    var search = h("input", { id: "q", type: "search", value: p.search || "", placeholder: "Name or website" });
    search.addEventListener("keydown", function (e) { if (e.key === "Enter") load({ search: search.value }); });
    var list = d.items.length ? table([
      { label: "Company", cell: function (c) { return [h("div", { class: "wb-cell-main" }, c.name || "(no name)"), h("div", { class: "wb-cell-sub" }, c.domain)]; } },
      { label: "Industry", cell: function (c) { return c.industry || h("span", { class: "wb-meta" }, "—"); } },
      { label: "Employees", num: true, cell: function (c) { return c.employees === null ? "—" : fmtNum(c.employees); } },
      { label: "ICP", cell: function (c) { return c.icpBand ? h("span", { class: "wb-nowrap" }, status("band_" + c.icpBand), /^[ABCD]$/.test(c.icpBand) && c.icpScore !== null ? h("span", { class: "wb-meta" }, " " + c.icpScore) : null) : h("span", { class: "wb-meta" }, "Not scored"); } },
      { label: "Last sync", cell: function (c) { return c.lastSyncAt ? [when(c.lastSyncAt), h("div", { class: "wb-cell-sub" }, SOURCES[c.lastSyncSource] || c.lastSyncSource)] : h("span", { class: "wb-meta" }, "Not synced by Prodtus"); } },
      { label: "Conflicts", num: true, cell: function (c) { return c.openConflicts ? status("open", String(c.openConflicts)) : "0"; } },
    ], d.items, { caption: "Companies", onRow: function (c) { loadDetail(c.id); }, selected: function (c) { return c.id === ui.selected; } })
      : empty("No accounts found", p.search ? "Nothing in X3 matches that search." : "X3 has no companies yet.");
    return h("div", {},
      head("X3 CRM", "Companies", "Every company in X3. Select one to edit it, add notes and contacts, and see where its data came from.",
        btn("Add company", function () { startCreate("company", d.createFields); }, "primary")),
      h("div", { class: "wb-filters", role: "search" }, h("label", { class: "pt-field", for: "q" }, "Search", search),
        btn("Search", function () { load({ search: search.value }); })),
      h("div", { class: "wb-split" },
        h("div", {}, list,
          h("div", { class: "wb-pager" }, h("span", {}, fmtNum(d.total) + " companies in X3"),
            h("div", { class: "wb-actions" },
              p.cursor ? btn("First page", function () { load({ search: p.search }); }) : null,
              d.nextCursor ? btn("Next page", function () { load({ search: p.search, cursor: d.nextCursor }); }) : null))),
        accountDetail()));
  };
  function accountDetail() {
    if (!ui.selected) return h("aside", { class: "wb-panel" }, empty("Pick a company", "Its contacts, field provenance, conflicts and sync history show here."));
    var d = model.detail;
    if (model.detailLoading || !d || (d.company && d.company.id !== ui.selected && d.found)) return h("aside", { class: "wb-panel" }, loading());
    if (d.ok === false) return h("aside", {}, errorBox(d.message));
    if (!d.found) return h("aside", { class: "wb-panel" }, empty("Not found", d.message));
    var c = d.company;
    return h("aside", { class: "wb-panel", "aria-labelledby": "acc-h" },
      h("p", { class: "wb-overline" }, "Company"),
      h("h2", { class: "wb-h2", id: "acc-h" }, c.name || c.domain),
      h("div", { class: "wb-actions", style: "margin-bottom:20px" },
        d.fields ? btn("Edit", editing("company", c.id) ? null : function () { startEdit("company", c.id, d.fields); }) : null,
        btn("Rescore ICP", function () { act("icp.rescore", c.id, {}); }),
        x3Button(c.url)),
      editing("company", c.id) ? editForm() : h("dl", { class: "wb-dl" },
        h("dt", {}, "Website"), h("dd", {}, c.domain || "—"),
        h("dt", {}, "Industry"), h("dd", {}, c.industry || "—"),
        h("dt", {}, "Employees"), h("dd", {}, c.employees === null ? "—" : fmtNum(c.employees)),
        h("dt", {}, "ICP score"), h("dd", {}, d.icp ? icpLine(d.icp) : "Not scored yet"),
        h("dt", {}, "Source"), h("dd", {}, c.source ? (SOURCES[c.source] || c.source) + (c.sourceRef ? " · " + c.sourceRef : "") : "Entered in X3"),
        h("dt", {}, "Last enriched"), h("dd", {}, c.lastEnrichedAt ? when(c.lastEnrichedAt) : "—"),
        fieldValue(d.fields, "prodtusHqCountry") ? [h("dt", {}, "HQ country"), h("dd", {}, fieldValue(d.fields, "prodtusHqCountry"))] : null,
        fieldValue(d.fields, "linkedin") ? [h("dt", {}, "LinkedIn"), h("dd", {}, extLink(fieldValue(d.fields, "linkedin"), "Profile"))] : null,
        fieldValue(d.fields, "prodtusDescription") ? [h("dt", {}, "Description"), h("dd", { class: "wb-prewrap" }, fieldValue(d.fields, "prodtusDescription"))] : null),
      d.icp && d.icp.reasons && d.icp.reasons.length ? h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Why this score"),
        h("ul", { class: "wb-list" }, d.icp.reasons.map(function (r) {
          var m = /^(.*) \(([\d.]+)\/(\d+)\)$/.exec(String(r));
          return h("li", {}, h("span", {}, m ? m[1] : String(r)), m ? h("span", { class: "wb-cell-main wb-nowrap" }, m[2] + " / " + m[3]) : null);
        })),
        h("p", { class: "wb-meta" }, "Rules " + d.icp.ruleVersion + (d.icp.coverage !== null ? " · " + Math.round(d.icp.coverage * 100) + "% of the score has data" : "") + " · scored ", when(d.icp.scoredAt))) : null,
      h("div", { class: "wb-section" },
        h("div", { class: "wb-section__head" }, h("h3", { class: "wb-h3" }, "Contacts (" + d.people.length + ")"),
          btn("Add contact", function () { startCreate("person", personCreateFields, { companyId: c.id }, c.name || c.domain); })),
        d.people.length ? h("ul", { class: "wb-list" }, d.people.map(function (p) {
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, p.name || p.email), h("div", { class: "wb-cell-sub" }, [p.title, p.email].filter(Boolean).join(" · "))),
            h("div", { class: "wb-actions" }, p.email ? btn("Draft email", function () { act("outreach.draft", c.id, { person_id: p.id }); }) : null, btn("View", function () { openRecord("contact", p.id); })));
        })) : h("p", { class: "wb-meta" }, "No contacts linked.")),
      notesSection("company", c.id, d.notes),
      d.signals && d.signals.length ? h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Latest signals"),
        h("ul", { class: "wb-list" }, d.signals.slice(0, 5).map(function (s) {
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, s.title), h("div", { class: "wb-cell-sub" }, s.category + " · ", when(s.observedAt))), s.url ? extLink(s.url, "Source") : null);
        }))) : null,
      h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Where the data came from"),
        d.provenance.length ? h("ul", { class: "wb-list" }, d.provenance.slice(0, 12).map(function (r) {
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, fieldLabel(r.field)), h("div", { class: "wb-cell-sub" }, (SOURCES[r.source] || r.source) + " · " + (r.sourceRef || ""))), when(r.writtenAt));
        })) : h("p", { class: "wb-meta" }, "No fields written by Prodtus syncs.")),
      d.conflicts.length ? h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Conflicts"), conflictList(d.conflicts, true)) : null,
      h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Linked source records"),
        d.sources.length ? h("ul", { class: "wb-list" }, d.sources.map(function (s) {
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, SOURCES[s.system] || s.system), h("div", { class: "wb-mono" }, s.id)), h("span", { class: "wb-meta" }, "matched by " + s.matchRule));
        })) : h("p", { class: "wb-meta" }, "None.")));
  }
  // ── CRM editing (master workbench M1): forms, notes, contacts, global search ──
  var personCreateFields = [
    { key: "firstName", label: "First name", type: "text", required: true },
    { key: "lastName", label: "Last name", type: "text" },
    { key: "email", label: "Email", type: "email", required: true },
    { key: "phone", label: "Phone", type: "phone" },
    { key: "jobTitle", label: "Job title", type: "text" },
    { key: "city", label: "City", type: "text" },
    { key: "linkedin", label: "LinkedIn", type: "url" },
    { key: "companyId", label: "Company", type: "company" },
  ];
  var FIELD_LABELS = { firstName: "First name", lastName: "Last name", jobTitle: "Job title", companyId: "Company", prodtusHqCountry: "HQ country", prodtusDescription: "Description", linkedin: "LinkedIn", linkedinUrl: "LinkedIn", website: "Website", employees: "Employees", industry: "Industry", email: "Email", phone: "Phone", city: "City", name: "Name" };
  function fieldLabel(k) { return FIELD_LABELS[k] || k; }
  var KIND_PAGE = { company: "accounts", contact: "contacts", person: "contacts" };
  function fieldValue(fields, key) {
    var f = (fields || []).filter(function (x) { return x.key === key; })[0];
    return f ? f.value : "";
  }
  function x3Button(url) {
    return safeUrl(url) ? h("a", { class: "pt-btn pt-btn--secondary wb-btn-sm", href: url, target: "_blank", rel: "noopener noreferrer" }, "Open in X3", h("span", { class: "sr-only" }, " (opens in a new tab)")) : null;
  }
  function openRecord(kind, id) {
    var target = KIND_PAGE[kind];
    ui.searchQ = "";
    if (searchInput) searchInput.value = "";
    if (page() === target) { ui.form = null; loadDetail(id); return; }
    var p = PAGES.filter(function (x) { return x.id === target; })[0];
    trigger("onNavigate", { page: p.appsmith, query: { id: id } });
  }
  function editing(kind, id) {
    return ui.form && ui.form.mode === "edit" && ui.form.kind === kind && ui.form.id === id;
  }
  function valuesOf(fields) {
    var v = {};
    fields.forEach(function (f) { v[f.key] = f.value || ""; });
    return v;
  }
  function startEdit(kind, id, fields, companyLabel) {
    ui.form = { mode: "edit", kind: kind, id: id, fields: fields, values: valuesOf(fields), companyLabel: companyLabel || "" };
    render();
  }
  function startCreate(kind, fields, preset, companyLabel) {
    var list = (fields || []).map(function (f) { return { key: f.key, label: f.label, type: f.type, required: f.required, value: "" }; });
    ui.form = { mode: "create", kind: kind, fields: list, values: Object.assign(valuesOf(list), preset || {}), companyLabel: companyLabel || "" };
    render();
    setTimeout(function () { var el = document.getElementById("f-" + (list[0] && list[0].key)); if (el) el.focus(); }, 0);
  }
  function saveForm() {
    var f = ui.form;
    var clean = function (k) { return String(f.values[k] == null ? "" : f.values[k]).trim(); };
    if (f.mode === "edit") {
      var changes = {};
      f.fields.forEach(function (x) { if (clean(x.key) !== (x.value || "")) changes[x.key] = { from: x.value || "", to: clean(x.key) }; });
      if (!Object.keys(changes).length) { ui.form = null; render(); return; }
      act(f.kind === "company" ? "company.update" : "contact.update", f.id, { changes: changes });
    } else {
      var form = {};
      f.fields.forEach(function (x) { if (clean(x.key)) form[x.key] = clean(x.key); });
      act(f.kind === "company" ? "company.create" : "contact.create", "new", { form: form });
    }
  }
  function afterCrmAction(action, a) {
    if (!/^(company|contact)\.(update|create)$/.test(action) && action !== "note.create") return;
    var kind = action.indexOf("company") === 0 ? "company" : "contact";
    if (action === "note.create") {
      if (a.ok) Object.keys(ui.notes).forEach(function (k) { if (ui.notes[k] === ui.noteSent) ui.notes[k] = ""; });
      return;
    }
    if (a.ok) {
      ui.form = null;
      if (/create$/.test(action) && a.result && a.result.id) openRecord(kind, a.result.id);
    } else if (a.result && a.result.existingId) {
      ui.form = null;
      openRecord(kind, a.result.existingId);
    } else if (a.result && a.result.stale) {
      ui.form = null; // the detail reloads with what X3 holds now
    }
  }
  function formField(f) {
    var id = "f-" + f.key;
    var v = ui.form.values[f.key] == null ? "" : String(ui.form.values[f.key]);
    if (f.type === "company") return companyPicker(f);
    var input = f.type === "longtext"
      ? h("textarea", { id: id, rows: "4" })
      : h("input", { id: id, type: f.type === "email" ? "email" : f.type === "number" ? "number" : f.type === "url" ? "url" : f.type === "phone" ? "tel" : "text", min: f.type === "number" ? "0" : null, required: f.required || null, autocomplete: "off" });
    input.value = v;
    input.addEventListener("input", function () { ui.form.values[f.key] = input.value; });
    input.addEventListener("keydown", function (e) { if (e.key === "Enter" && f.type !== "longtext") { e.preventDefault(); saveForm(); } });
    return h("label", { class: "pt-field", for: id }, h("span", {}, f.label, f.required ? h("span", { class: "wb-req", "aria-hidden": "true" }, " *") : null), input);
  }
  function companyPicker(f) {
    var cur = ui.form.values[f.key];
    var q = h("input", { id: "f-company-q", type: "search", placeholder: cur ? "Search to change the company" : "Search companies", autocomplete: "off", "aria-label": "Search companies" });
    q.value = ui.searchFor === "picker" ? ui.searchQ : "";
    q.addEventListener("input", function () { ui.searchFor = "picker"; ui.searchQ = q.value; queueSearch(); });
    var res = ui.searchFor === "picker" ? searchResults(function (r) { return r.type === "company"; }, function (r) {
      ui.form.values[f.key] = r.id;
      ui.form.companyLabel = r.label;
      ui.searchQ = "";
      render();
    }) : null;
    return h("div", { class: "pt-field wb-picker" },
      h("span", {}, f.label),
      cur ? h("div", { class: "wb-picker__current" }, h("span", {}, ui.form.companyLabel || "Linked company"),
        h("button", { type: "button", class: "wb-linkbtn", onclick: function () { ui.form.values[f.key] = ""; ui.form.companyLabel = ""; render(); } }, "Remove")) : null,
      q, res);
  }
  function editForm() {
    var f = ui.form;
    return h("form", { class: "wb-form", onsubmit: function (e) { e.preventDefault(); saveForm(); }, "aria-label": "Edit " + (f.kind === "company" ? "company" : "contact") },
      f.fields.map(formField),
      h("p", { class: "wb-meta" }, f.mode === "create" ? "Saved straight to X3 and checked before it shows here." : "Saving writes to X3. If someone else changed a field since you opened this, nothing is saved and you see their value."),
      h("div", { class: "wb-actions" },
        h("button", { class: "pt-btn pt-btn--primary wb-btn-sm", type: "submit", disabled: busy() || null }, f.mode === "create" ? "Add to X3" : "Save"),
        h("button", { class: "pt-btn pt-btn--secondary wb-btn-sm", type: "button", onclick: function () { ui.form = null; ui.searchFor = "global"; render(); } }, "Cancel")));
  }
  function createBox() {
    if (!ui.form || ui.form.mode !== "create") return null;
    var close = function () { ui.form = null; ui.searchFor = "global"; render(); };
    return h("div", { class: "wb-modal-back", onkeydown: function (e) { if (e.key === "Escape") close(); } },
      h("div", { class: "wb-modal wb-modal--form", style: "margin-" + nearClick(-80), role: "dialog", "aria-modal": "true", "aria-labelledby": "wb-create-title" },
        h("h2", { class: "wb-h2", id: "wb-create-title" }, ui.form.kind === "company" ? "Add a company" : "Add a contact"),
        h("p", {}, ui.form.kind === "company" ? "The website is the company's identity: if X3 already has it, you are taken to that company instead." : "The email is the contact's identity: if X3 already has it, you are taken to that contact instead."),
        editForm()));
  }
  function noteFooter(body) {
    var m = /\n*_Added in Prodtus One by ([^_\n]+)_\s*$/.exec(body || "");
    return m ? { text: body.slice(0, m.index), by: m[1] } : { text: body || "", by: "" };
  }
  function notesSection(kind, id, notes) {
    var key = kind + ":" + id;
    var ta = h("textarea", { id: "note-" + id, rows: "3", placeholder: "Call notes, next steps, context…" });
    ta.value = ui.notes[key] || "";
    ta.addEventListener("input", function () { ui.notes[key] = ta.value; });
    return h("div", { class: "wb-section" },
      h("h3", { class: "wb-h3" }, "Notes" + (notes ? " (" + notes.length + ")" : "")),
      h("label", { class: "pt-field", for: ta.id }, h("span", { class: "sr-only" }, "New note"), ta),
      h("div", { class: "wb-actions", style: "margin:8px 0 16px" }, btn("Add note", function () {
        var b = (ui.notes[key] || "").trim();
        if (!b) return;
        ui.noteSent = ui.notes[key];
        act("note.create", key, { body: b });
      }, "primary")),
      notes === null ? h("p", { class: "wb-meta" }, "Notes could not be loaded from X3 just now.")
        : notes.length ? h("ul", { class: "wb-notes" }, notes.map(function (n) {
          var f = noteFooter(n.body);
          return h("li", {}, h("div", { class: "wb-note__head" }, h("strong", {}, n.title || "Note"), h("span", { class: "wb-meta" }, f.by ? f.by + " · " : "", when(n.createdAt))),
            h("p", { class: "wb-prewrap" }, f.text));
        })) : h("p", { class: "wb-meta" }, "No notes yet."));
  }

  // Global search in the sidebar; the company picker in forms reuses it.
  var searchInput = null;
  var searchTimer = null;
  function queueSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      var q = (ui.searchQ || "").trim();
      if (q.length >= 2 && q !== ui.searchSent) { ui.searchSent = q; trigger("onSearch", { params: { q: q } }); }
      render();
    }, 250);
  }
  function searchResults(filter, pick) {
    var q = (ui.searchQ || "").trim();
    if (q.length < 2) return null;
    var d = model.search;
    var fresh = d && d.q === q;
    var list = fresh ? (d.results || []).filter(filter) : [];
    return h("div", { class: "wb-search__results", id: ui.searchFor === "global" ? "wb-search-results" : null, role: "listbox", "aria-label": "Search results" },
      !fresh || model.searchLoading ? h("p", { class: "wb-meta" }, "Searching…")
        : !list.length ? h("p", { class: "wb-meta" }, "No matches in X3.")
          : list.map(function (r) {
            return h("button", { type: "button", role: "option", class: "wb-search__item", onclick: function () { pick(r); } },
              icon(r.type === "company" ? "building" : "users"),
              h("span", {}, h("span", { class: "wb-cell-main" }, r.label), r.sub ? h("span", { class: "wb-cell-sub" }, r.sub) : null));
          }),
      fresh && d.more ? h("p", { class: "wb-meta" }, "Showing the first matches. Type more to narrow.") : null);
  }
  function searchBox() {
    if (!searchInput) {
      searchInput = h("input", { id: "wb-search", type: "search", placeholder: "Search X3", autocomplete: "off", "aria-label": "Search companies and contacts" });
      searchInput.addEventListener("input", function () { ui.searchFor = "global"; ui.searchQ = searchInput.value; queueSearch(); });
      searchInput.addEventListener("keydown", function (e) {
        if (e.key === "Escape") { searchInput.value = ""; ui.searchQ = ""; render(); }
        if (e.key === "Enter") { var b = document.querySelector("#wb-search-results .wb-search__item"); if (b) b.click(); }
      });
    }
    var global = ui.searchFor === "global";
    return h("div", { class: "wb-search", role: "search" },
      h("span", { class: "wb-search__icon" }, icon("search")), searchInput,
      global ? searchResults(function () { return true; }, function (r) { openRecord(r.type, r.id); }) : null);
  }

  VIEWS.contacts = function (d) {
    var p = ui.params;
    var search = h("input", { id: "q", type: "search", value: p.search || "", placeholder: "Name, email or job title" });
    search.addEventListener("keydown", function (e) { if (e.key === "Enter") load({ search: search.value }); });
    var list = d.items.length ? table([
      { label: "Contact", cell: function (c) { return [h("div", { class: "wb-cell-main" }, c.name), h("div", { class: "wb-cell-sub" }, c.title || "")]; } },
      { label: "Company", cell: function (c) { return c.company || h("span", { class: "wb-meta" }, "—"); } },
      { label: "Email", cell: function (c) { return [c.email || h("span", { class: "wb-meta" }, "—"), c.doNotContact ? h("div", {}, status("band_suppressed")) : null]; } },
      { label: "Updated", cell: function (c) { return when(c.updatedAt); } },
    ], d.items, { caption: "Contacts", onRow: function (c) { loadDetail(c.id); }, selected: function (c) { return c.id === ui.selected; } })
      : empty("No contacts found", p.search ? "Nothing in X3 matches that search." : "X3 has no contacts yet.");
    return h("div", {},
      head("X3 CRM", "Contacts", "Every person in X3. Select one to edit them, add notes and see their outreach.",
        btn("Add contact", function () { startCreate("person", d.createFields || personCreateFields); }, "primary")),
      h("div", { class: "wb-filters", role: "search" }, h("label", { class: "pt-field", for: "q" }, "Search", search),
        btn("Search", function () { load({ search: search.value }); })),
      h("div", { class: "wb-split" },
        h("div", {}, list,
          h("div", { class: "wb-pager" }, h("span", {}, fmtNum(d.total) + " contacts in X3"),
            h("div", { class: "wb-actions" },
              p.cursor ? btn("First page", function () { load({ search: p.search }); }) : null,
              d.nextCursor ? btn("Next page", function () { load({ search: p.search, cursor: d.nextCursor }); }) : null))),
        contactDetail()));
  };
  function contactDetail() {
    if (!ui.selected) return h("aside", { class: "wb-panel" }, empty("Pick a contact", "Their details, notes, company and outreach show here."));
    var d = model.detail;
    if (model.detailLoading || !d || (d.found && d.contact && d.contact.id !== ui.selected)) return h("aside", { class: "wb-panel" }, loading());
    if (d.ok === false) return h("aside", {}, errorBox(d.message));
    if (!d.found) return h("aside", { class: "wb-panel" }, empty("Not found", d.message));
    var p = d.contact;
    var co = d.company;
    var fv = function (k) { return fieldValue(d.fields, k); };
    return h("aside", { class: "wb-panel", "aria-labelledby": "ct-h" },
      h("p", { class: "wb-overline" }, "Contact"),
      h("h2", { class: "wb-h2", id: "ct-h" }, p.name),
      h("div", { class: "wb-actions", style: "margin-bottom:20px" },
        btn("Edit", editing("person", p.id) ? null : function () { startEdit("person", p.id, d.fields, co ? co.name || co.domain : ""); }),
        co && p.email && !p.doNotContact ? btn("Draft email", function () { act("outreach.draft", co.id, { person_id: p.id }); }) : null,
        x3Button(p.url)),
      editing("person", p.id) ? editForm() : h("dl", { class: "wb-dl" },
        h("dt", {}, "Email"), h("dd", {}, p.email || "—", p.doNotContact ? [" ", status("band_suppressed")] : null),
        h("dt", {}, "Phone"), h("dd", {}, fv("phone") || "—"),
        h("dt", {}, "Job title"), h("dd", {}, p.title || "—"),
        h("dt", {}, "Company"), h("dd", {}, co ? h("button", { type: "button", class: "wb-linkbtn", onclick: function () { openRecord("company", co.id); } }, co.name || co.domain) : "—"),
        h("dt", {}, "City"), h("dd", {}, fv("city") || "—"),
        h("dt", {}, "LinkedIn"), h("dd", {}, fv("linkedin") ? extLink(fv("linkedin"), "Profile") : "—"),
        h("dt", {}, "Source"), h("dd", {}, p.source ? (SOURCES[p.source] || p.source) : "Entered in X3")),
      notesSection("person", p.id, d.notes),
      d.outreach && d.outreach.length ? h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Outreach"),
        h("ul", { class: "wb-list" }, d.outreach.map(function (o) {
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, o.subject || "(no subject)"), h("div", { class: "wb-cell-sub" }, when(o.updatedAt))), status(o.status));
        }))) : null,
      h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Where the data came from"),
        d.provenance.length ? h("ul", { class: "wb-list" }, d.provenance.slice(0, 12).map(function (r) {
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, fieldLabel(r.field)), h("div", { class: "wb-cell-sub" }, (SOURCES[r.source] || r.source) + " · " + (r.sourceRef || ""))), when(r.writtenAt));
        })) : h("p", { class: "wb-meta" }, "No fields written by Prodtus.")));
  }

  function icpLine(icp) {
    return h("span", {}, status("band_" + icp.band), " ", h("strong", {}, String(icp.score)), " / 100");
  }

  VIEWS.signals = function (d) {
    var p = ui.params;
    var cats = Object.keys(d.counts || {});
    var body;
    if (!d.available) body = empty("Signals are not set up yet", d.message);
    else if (!d.items.length) body = empty("No signals in this period", "Signals come from Boomerang signal columns on approved rows (hiring, funding, launches). Widen the period or check the Boomerang sync.");
    else body = table([
      { label: "Signal", cell: function (s) { return [h("div", { class: "wb-cell-main" }, s.title), h("div", { class: "wb-cell-sub" }, s.category)]; } },
      { label: "Company", cell: function (s) { return [h("div", {}, s.company || "—"), h("div", { class: "wb-cell-sub" }, s.domain)]; } },
      { label: "Seen", cell: function (s) { return when(s.observedAt); } },
      { label: "Confidence", num: true, cell: function (s) { return s.confidence === null ? "—" : Math.round(s.confidence * 100) + "%"; } },
      { label: "Source", cell: function (s) { return s.url ? extLink(s.url, "Evidence") : h("span", { class: "wb-meta" }, SOURCES[s.source] || s.source); } },
      { label: "Status", cell: function (s) {
        if (s.status !== "possible_duplicate") return status(s.status);
        return h("div", { class: "wb-actions" },
          btn("Keep", function () { act("signal.review", s.id, { decision: "keep" }); }),
          btn("Dismiss", function () { act("signal.review", s.id, { decision: "dismiss" }); }));
      } },
    ], d.items, { caption: "Signals" });
    return h("div", {},
      head("Buying signals", "Signals", "Evidence that an account may be ready to talk, each with its source and confidence."),
      d.available ? h("div", { class: "wb-filters" },
        h("div", { class: "wb-pills", role: "group", "aria-label": "Filter by category" },
          [""].concat(cats).map(function (c) {
            return h("button", { class: "pt-tag pt-tag--filter", type: "button", "aria-pressed": (p.category || "") === c ? "true" : "false", onclick: function () { load(Object.assign({}, p, { category: c, offset: 0 })); } },
              c || "All", c ? h("span", { class: "count" }, " " + d.counts[c]) : null);
          })),
        h("div", { class: "wb-pills", role: "group", "aria-label": "Period" }, [[7, "7 days"], [30, "30 days"], [90, "90 days"]].map(function (o) {
          return h("button", { class: "pt-tag pt-tag--filter", type: "button", "aria-pressed": (p.days || 30) === o[0] ? "true" : "false", onclick: function () { load(Object.assign({}, p, { days: o[0], offset: 0 })); } }, o[1]);
        })),
        d.possibleDuplicates ? h("button", { class: "pt-tag pt-tag--filter", type: "button", "aria-pressed": p.status === "possible_duplicate" ? "true" : "false", onclick: function () { load(Object.assign({}, p, { status: p.status === "possible_duplicate" ? "" : "possible_duplicate", offset: 0 })); } },
          "Possible duplicates", h("span", { class: "count" }, " " + d.possibleDuplicates)) : null) : null,
      body, d.available ? pager(d) : null);
  };

  // ── Campaigns: email results, manual tasks and site visits in one place ──
  var CAMPAIGN_STATUS = { DRAFT: ["draft", "Off (draft)"], ACTIVE: ["ok", "On"], PAUSED: ["queued", "Paused"] };
  var ENROLMENT_STATUS = { ACTIVE: ["running", "In progress"], PAUSED: ["queued", "Paused"], REPLIED: ["replied"], MEETING_BOOKED: ["meeting_booked"], NOT_INTERESTED: ["not_interested"], FINISHED: ["draft", "Finished"], STOPPED: ["draft", "Stopped"], PLANNED: ["draft", "Lined up"] };
  var CHANNEL_LABELS = { LINKEDIN_CONNECT: "LinkedIn requests", LINKEDIN_MESSAGE: "LinkedIn messages", WHATSAPP: "WhatsApp", CALL: "Calls", RESEARCH: "Research" };
  function pillFrom(map, key) { var m = map[key] || ["", key]; return status(m[0], m[1]); }
  function rate(n, of) {
    return of ? [fmtNum(n), h("span", { class: "wb-meta" }, " " + Math.round(n / of * 100) + "%")] : fmtNum(n);
  }
  VIEWS.campaigns = function (d) {
    var top = head("Outreach", "Campaigns", "Every campaign's emails, LinkedIn, WhatsApp and calls in one place. Emails go out from Boomerang; tasks are done from X3.",
      d.available ? extLink(d.tasksUrl, "Open tasks in X3") : null);
    if (!d.available) return h("div", {}, top, empty("Campaigns are not set up yet", d.message));
    if (!d.campaigns.length) return h("div", {}, top, empty("No campaigns yet", "The GTM flow adds the six campaigns to X3 on its first run."));
    var t = d.totals;
    var kpis = [
      ["In campaigns now", t.active, fmtNum(t.linedUp) + " more lined up"],
      ["Emails sent", t.sent, t.bounced ? fmtNum(t.bounced) + " bounced" : "None bounced"],
      ["Emails opened", t.opened, t.sent ? Math.round(t.opened / t.sent * 100) + "% of emails sent. An estimate" : "An estimate once emails go out"],
      ["People who replied", t.replied, "On any channel"],
      ["Meetings booked", t.meetings, "Marked on tasks"],
      ["Tasks due", t.tasksDue, fmtNum(t.tasksOpen) + " open in total"],
    ];
    var c = d.campaigns.filter(function (x) { return x.id === d.selected; })[0];
    var tasks = c.channels.filter(function (x) { return x.open || x.done || x.channel !== "RESEARCH"; });
    return h("div", {}, top,
      h("div", { class: "wb-grid wb-grid--3" }, kpis.map(function (k) {
        return h("div", { class: "wb-kpi" }, h("div", { class: "wb-kpi__num" }, fmtNum(k[1])), h("div", { class: "wb-kpi__label" }, k[0]), h("div", { class: "wb-kpi__note" }, k[2]));
      })),
      h("section", { class: "wb-section" }, h("h2", { class: "wb-h2" }, "All campaigns"),
        table([
          { label: "Campaign", cell: function (x) { return [h("div", { class: "wb-cell-main" }, x.name), h("div", { class: "wb-cell-sub" }, x.who)]; } },
          { label: "Status", cell: function (x) { return pillFrom(CAMPAIGN_STATUS, x.status); } },
          { label: "Lined up", num: true, cell: function (x) { return fmtNum(x.people.linedUp); } },
          { label: "Started", num: true, cell: function (x) { return fmtNum(x.people.started); } },
          { label: "Emails sent", num: true, cell: function (x) { return x.email ? fmtNum(x.email.mails.reduce(function (a, m) { return a + m.sent; }, 0)) : "—"; } },
          { label: "Replied", num: true, cell: function (x) { return rate(x.people.replied + x.people.meetings, x.people.started); } },
          { label: "Meetings", num: true, cell: function (x) { return fmtNum(x.people.meetings); } },
        ], d.campaigns, { caption: "All campaigns", onRow: function (x) { load({ id: x.id }); }, selected: function (x) { return x.id === d.selected; } })),
      h("section", { class: "wb-section", "aria-labelledby": "camp-h" },
        h("div", { class: "wb-head", style: "margin-bottom:12px" }, h("h2", { class: "wb-h2", id: "camp-h", style: "margin:0" }, c.name), extLink(c.url, "Open in X3")),
        h("div", { class: "wb-grid wb-grid--2" },
          h("div", { class: "wb-panel" }, h("h3", { class: "wb-h3" }, "Emails"),
            c.email ? [table([
              { label: "Mail", cell: function (m) { return "Mail " + m.mail; } },
              { label: "Sent", num: true, cell: function (m) { return fmtNum(m.sent); } },
              { label: "Opened", num: true, cell: function (m) { return rate(m.opened, m.sent); } },
              { label: "Replied", num: true, cell: function (m) { return rate(m.replied, m.sent); } },
              { label: "Bounced", num: true, cell: function (m) { return fmtNum(m.bounced); } },
            ], c.email.mails, { caption: "Results per mail" }),
              h("p", { class: "wb-meta", style: "margin:12px 0 0" }, c.email.status === "active" ? "The sequence is on in Boomerang. " : "The sequence is not switched on in Boomerang, so nothing goes out. ", "Checked ", when(c.emailReadAt), ".")]
              : h("p", { class: "wb-meta" }, "No results from Boomerang yet.")),
          h("div", { class: "wb-panel" }, h("h3", { class: "wb-h3" }, "LinkedIn, WhatsApp and calls"),
            table([
              { label: "Task", cell: function (x) { return CHANNEL_LABELS[x.channel] || x.channel; } },
              { label: "To do", num: true, cell: function (x) { return fmtNum(x.open); } },
              { label: "Done", num: true, cell: function (x) { return fmtNum(x.done); } },
              { label: "Connected", num: true, cell: function (x) { return x.channel === "LINKEDIN_CONNECT" ? rate(x.connected, x.done) : "—"; } },
              { label: "Replied", num: true, cell: function (x) { return rate(x.replied, x.done); } },
            ], tasks, { caption: "Manual tasks per channel" }))),
        h("div", { class: "wb-panel", style: "margin-top:16px" }, h("h3", { class: "wb-h3" }, "Site visits"),
          d.siteVisits === null ? h("p", { class: "wb-meta", style: "margin:0" }, "Google Analytics is not connected yet. Email links are already tagged with the campaign and mail number, so visits can be split the same way once it is.") : null),
        h("h3", { class: "wb-h3", style: "margin-top:24px" }, "People"),
        d.people.length ? table([
          { label: "Person", cell: function (p) { return h("div", { class: "wb-cell-main" }, p.name); } },
          { label: "Status", cell: function (p) { return pillFrom(ENROLMENT_STATUS, p.status); } },
          { label: "Last event", cell: function (p) { return p.lastEvent || "—"; } },
          { label: "Next step", cell: function (p) { return p.nextStepOn || "—"; } },
          { label: "Record", cell: function (p) { return extLink(p.url, "Open in X3"); } },
        ], d.people, { caption: "People in this campaign" }) : empty("Nobody has started yet", c.people.linedUp ? fmtNum(c.people.linedUp) + " people are lined up. They start once the campaign is set to Active in X3." : "People appear here once the campaign is on.")));
  };

  // ── Outbound ──
  var OB_GROUPS = [["review", "For approval"], ["ready", "Ready to send"], ["drafts", "Drafts"], ["attention", "Needs attention"], ["sent", "Sent"], ["", "All"]];
  VIEWS.outbound = function (d) {
    var p = ui.params;
    if (!ui.obSelected && model.query && model.query.id) ui.obSelected = model.query.id;
    var sel = d.items.filter(function (x) { return x.id === ui.obSelected; })[0];
    var srv = d.server;
    var list = d.items.length ? h("ul", { class: "wb-list wb-oblist" }, d.items.map(function (o) {
      return h("li", { class: "is-link" + (sel && sel.id === o.id ? " is-selected" : ""), tabindex: "0", role: "button", "aria-pressed": sel && sel.id === o.id ? "true" : "false",
        onclick: function () { ui.obSelected = o.id; render(); }, onkeydown: function (e) { if (e.key === "Enter") { ui.obSelected = o.id; render(); } } },
        h("div", {}, h("div", { class: "wb-cell-main" }, o.subject || "(no subject)"), h("div", { class: "wb-cell-sub" }, [o.company, o.contact || o.email].filter(Boolean).join(" · "))),
        h("div", { class: "wb-ob-right" }, status(o.status), h("div", { class: "wb-cell-sub" }, when(o.updatedAt || o.createdAt))));
    })) : empty("Nothing here", "Draft a message from a company's contact list (Companies → pick a company → Draft email).");
    return h("div", {},
      head("Outbound", "Outbound review", "Every message needs an explicit approval. The do-not-contact list, the account's ICP band and the send switch are checked again at the moment of sending.",
        h("div", { class: "wb-actions" },
          srv.sendingEnabled ? status("ok", "Sending on · " + srv.provider) : status("off", srv.provider ? "Sending switched off" : "No email provider"),
          srv.requireSecondApprover ? status("info", "Second approver required") : null)),
      h("div", { class: "wb-filters" }, h("div", { class: "wb-pills", role: "group", "aria-label": "Filter messages" }, OB_GROUPS.map(function (g) {
        return h("button", { class: "pt-tag pt-tag--filter", type: "button", "aria-pressed": (p.status || "") === g[0] ? "true" : "false", onclick: function () { ui.obSelected = null; load({ status: g[0] }); } },
          g[1], g[0] ? h("span", { class: "count" }, " " + (d.counts[g[0]] || 0)) : null);
      }))),
      h("div", { class: "wb-split wb-split--detail" },
        h("section", { class: "wb-panel", "aria-label": "Messages" }, list, pager(d)),
        sel ? outreachDetail(sel, srv) : h("aside", { class: "wb-panel" }, empty("Pick a message", "Its brief, text and the next allowed step show here."))),
      suppressionSection(d.suppression));
  };
  function outreachDetail(o, srv) {
    var editable = ["draft", "pending_approval", "approved", "rejected", "send_failed", "blocked"].indexOf(o.status) >= 0;
    var subj = h("input", { id: "ob-subj", type: "text", value: o.subject || "", maxlength: "200", disabled: editable ? null : "disabled" });
    var body = h("textarea", { id: "ob-body", rows: "10", maxlength: "5000", disabled: editable ? null : "disabled" });
    body.value = o.body || "";
    var note = h("input", { id: "ob-note", type: "text", maxlength: "300", placeholder: "Optional, required to reject" });
    var changed = function () { return subj.value.trim() !== (o.subject || "").trim() || body.value.trim() !== (o.body || "").trim(); };
    var save = function () { act("outreach.update", o.id, { subject: subj.value, body: body.value }); };
    var steps = [];
    if (editable) steps.push(btn("Save changes", function () { if (changed()) save(); else { ui.toast = { ok: false, text: "Nothing changed." }; render(); } }));
    if (["draft", "rejected", "send_failed", "blocked"].indexOf(o.status) >= 0) steps.push(btn("Submit for approval", function () { changed() ? save() : act("outreach.submit", o.id, {}); }, "primary"));
    if (o.status === "pending_approval") {
      steps.push(btn("Approve", function () {
        act("outreach.approve", o.id, { note: note.value }, { confirm: { title: "Approve this message?", body: "You approve this exact text to " + (o.contact || o.email) + ". Any later edit cancels the approval.", label: "Approve" } });
      }, "primary"));
      steps.push(btn("Reject", function () { act("outreach.reject", o.id, { note: note.value }); }));
    }
    if (o.status === "approved") steps.push(btn("Send", srv.sendingEnabled ? function () {
      act("outreach.send", o.id, {}, { confirm: { title: "Send to " + (o.contact || o.email) + "?", body: "One email to " + o.email + " via " + srv.provider + ". This can't be undone.", label: "Send now" } });
    } : null, "primary"));
    if (o.status === "send_unknown") {
      steps.push(btn("It was sent", function () { act("outreach.resolve_unknown", o.id, { outcome: "sent" }); }));
      steps.push(btn("It was not sent", function () { act("outreach.resolve_unknown", o.id, { outcome: "not_sent" }); }));
    }
    if (["sent", "delivered"].indexOf(o.status) >= 0) {
      steps.push(btn("Replied", function () { act("outreach.outcome", o.id, { outcome: "replied" }); }));
      steps.push(btn("Meeting booked", function () { act("outreach.outcome", o.id, { outcome: "meeting_booked" }); }));
      steps.push(btn("Not interested", function () { act("outreach.outcome", o.id, { outcome: "not_interested" }); }));
    }
    if (["draft", "pending_approval", "approved", "rejected", "send_failed"].indexOf(o.status) >= 0) steps.push(btn("Cancel message", function () {
      act("outreach.cancel", o.id, {}, { confirm: { title: "Cancel this message?", body: "It will never be sent. The brief stays for reference.", label: "Cancel message" } });
    }));
    var b = o.brief;
    return h("aside", { class: "wb-panel", "aria-labelledby": "ob-h" },
      h("p", { class: "wb-overline" }, "Message"),
      h("h2", { class: "wb-h2", id: "ob-h" }, o.company || "Message"),
      h("dl", { class: "wb-dl" },
        h("dt", {}, "Status"), h("dd", {}, status(o.status), o.approvalValid && o.approvedBy ? h("span", { class: "wb-meta" }, " by " + o.approvedBy) : null),
        h("dt", {}, "To"), h("dd", {}, o.contact ? o.contact + " · " + o.email : o.email || "No recipient"),
        o.note ? h("dt", {}, "Note") : null, o.note ? h("dd", {}, o.note) : null,
        o.lastEvent ? h("dt", {}, "Last event") : null, o.lastEvent ? h("dd", {}, o.lastEvent + " · ", when(o.lastEventAt)) : null),
      h("div", { class: "wb-section" },
        h("label", { class: "pt-field", for: "ob-subj" }, "Subject", subj),
        h("label", { class: "pt-field", for: "ob-body", style: "margin-top:12px" }, "Message", body,
          o.status === "draft" && o.origin && o.origin.indexOf("template") === 0 ? h("span", { class: "pt-field__hint" }, "Started from a template built from the brief. Replace every [bracketed] part.") : null),
        o.status === "pending_approval" ? h("label", { class: "pt-field", for: "ob-note", style: "margin-top:12px" }, "Approval note", note) : null,
        steps.length ? h("div", { class: "wb-actions", style: "margin-top:16px" }, steps) : null),
      b ? h("div", { class: "wb-section" }, h("h3", { class: "wb-h3" }, "Brief"),
        b.warnings && b.warnings.length ? h("ul", { class: "wb-warns" }, b.warnings.map(function (w) { return h("li", {}, icon("alert"), h("span", {}, w)); })) : null,
        b.icp ? h("p", { class: "wb-meta" }, "ICP ", status("band_" + b.icp.band), " " + b.icp.score + " / 100 · rules " + b.icp.ruleVersion) : null,
        h("h4", { class: "wb-h4" }, "Facts"),
        b.facts.length ? h("ul", { class: "wb-list" }, b.facts.map(function (f) {
          var v = /^-?\d+(\.\d+)?$/.test(f.value) ? fmtNum(Number(f.value)) : f.value;
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, f.label + ": " + v), h("div", { class: "wb-cell-sub" }, f.source)), f.verified ? null : h("span", { class: "wb-meta" }, "unverified"));
        })) : h("p", { class: "wb-meta" }, "No facts on file."),
        h("h4", { class: "wb-h4" }, "Signals"),
        !b.signals.length ? h("p", { class: "wb-meta" }, "No recent signals.") : h("ul", { class: "wb-list" }, b.signals.map(function (s) {
          return h("li", {}, h("div", {}, h("div", { class: "wb-cell-main" }, s.title), h("div", { class: "wb-cell-sub" }, s.category + " · ", when(s.observedAt))), s.url ? extLink(s.url, "Evidence") : null);
        }))) : null);
  }
  function suppressionSection(items) {
    var kind = h("select", { id: "sup-kind" }, h("option", { value: "email" }, "Email"), h("option", { value: "domain" }, "Domain"));
    var value = h("input", { id: "sup-value", type: "text", maxlength: "320", placeholder: "name@company.com or company.com" });
    var reason = h("input", { id: "sup-reason", type: "text", maxlength: "300", placeholder: "Asked not to be contacted" });
    return h("section", { class: "wb-section", "aria-labelledby": "sup-h" },
      h("h2", { class: "wb-h2", id: "sup-h" }, "Do-not-contact list"),
      h("p", { class: "wb-meta" }, "Unsubscribes, spam complaints and hard bounces are added automatically. Every send checks this list."),
      h("div", { class: "wb-filters" },
        h("label", { class: "pt-field", for: "sup-kind" }, "Type", kind),
        h("label", { class: "pt-field", for: "sup-value" }, "Email or domain", value),
        h("label", { class: "pt-field", for: "sup-reason" }, "Reason", reason),
        btn("Add", function () { act("suppression.add", value.value.trim(), { kind: kind.value, reason: reason.value }); })),
      items.length ? table([
        { label: "Who", cell: function (s) { return [h("div", { class: "wb-cell-main" }, s.value), h("div", { class: "wb-cell-sub" }, s.kind)]; } },
        { label: "Reason", cell: function (s) { return s.reason; } },
        { label: "Added", cell: function (s) { return [when(s.createdAt), h("div", { class: "wb-cell-sub" }, s.createdBy)]; } },
        { label: "Action", cell: function (s) {
          return btn("Lift", function () { act("suppression.lift", s.id, { reason: reason.value || "Lifted from the workbench" }, { confirm: { title: "Allow contact with " + s.value + " again?", body: "Only do this if they asked to hear from you. The reason field above is recorded.", label: "Lift" } }); });
        } },
      ], items, { caption: "Do-not-contact list" }) : empty("The list is empty", "Add anyone who asked not to be contacted."));
  }

  VIEWS.workflows = function (d) {
    var hl = d.health;
    var healthPill = function (name, x) { return h("div", { class: "wb-kpi" }, h("div", { class: "wb-kpi__label" }, name), status(x.ok ? "ok" : x.message === "Not configured" ? "off" : "down"), h("div", { class: "wb-kpi__note" }, x.message)); };
    var key = ui.params.workflow || "";
    return h("div", {},
      head("Operations", "Workflow centre", "What runs, when it last ran, and what needs a retry. Only the workflows listed here can be started from the workbench."),
      h("div", { class: "wb-grid wb-grid--3" }, healthPill("X3 CRM", hl.twenty), healthPill("Prodtus State sheet", hl.sheets), healthPill("Boomerang", hl.opengtm)),
      h("section", { class: "wb-section" }, h("h2", { class: "wb-h2" }, "Workflows"),
        h("div", { class: "wb-grid wb-grid--2" }, d.catalogue.map(function (w) {
          return h("div", { class: "wb-panel" },
            h("div", { class: "wb-head", style: "margin-bottom:8px" }, h("h3", { class: "wb-h3", style: "margin:0" }, w.name), w.last ? status(w.last.status === "succeeded" ? "ok" : w.last.status === "failed" ? "failed" : w.last.status, w.last.status === "succeeded" ? "Last run OK" : w.last.status === "failed" ? "Last run failed" : null) : status("off", "No runs yet")),
            h("p", { class: "wb-meta", style: "margin:0 0 12px" }, w.description),
            h("dl", { class: "wb-dl" },
              h("dt", {}, "Runs"), h("dd", {}, w.trigger),
              h("dt", {}, "Last run"), h("dd", {}, w.last ? when(w.last.startedAt) : "—", w.last && w.last.trigger ? " · " + w.last.trigger : ""),
              h("dt", {}, "Last 7 days"), h("dd", {}, w.succeeded7d + " succeeded, " + w.failed7d + " failed")),
            w.last && w.last.error ? h("p", { class: "wb-note" }, w.last.error) : null,
            w.runnable ? h("div", { class: "wb-actions", style: "margin-top:16px" }, btn("Run now", function () {
              act("workflow.run", w.key, {}, { confirm: { title: "Run " + w.name + " now?", body: w.key === "icp_scoring_v1" ? "It scores every account against the current rules. Safe to repeat: unchanged scores are not rewritten." : "It processes up to 40 records and is safe to repeat: records already synced are skipped.", label: "Run now" } });
            })) : null);
        }))),
      h("section", { class: "wb-section" }, h("h2", { class: "wb-h2" }, "Needs a retry"),
        d.attention.length ? prospectTable(d.attention, true) : empty("Nothing to retry", "Failed and stopped syncs appear here.")),
      h("section", { class: "wb-section" },
        h("div", { class: "wb-head", style: "margin-bottom:12px" }, h("h2", { class: "wb-h2", style: "margin:0" }, "Recent runs"),
          h("label", { class: "pt-field", for: "wf", style: "min-width:240px" }, "Workflow",
            (function () {
              var s = h("select", { id: "wf" }, [h("option", { value: "" }, "All workflows")].concat(d.catalogue.map(function (w) { return h("option", { value: w.key, selected: key === w.key || null }, w.name); })));
              s.addEventListener("change", function () { load({ workflow: s.value }); });
              return s;
            })())),
        d.runs.length ? table([
          { label: "Workflow", cell: function (r) { var w = d.catalogue.filter(function (x) { return x.key === r.workflow; })[0]; return w ? w.name : r.workflow; } },
          { label: "Status", cell: function (r) { return [status(r.status === "succeeded" ? "ok" : r.status, r.status === "succeeded" ? "Succeeded" : r.status === "failed" ? "Failed" : null), r.error ? h("div", { class: "wb-cell-sub" }, r.error) : null]; } },
          { label: "Started", cell: function (r) { return when(r.startedAt); } },
          { label: "Trigger", cell: function (r) { return r.trigger || "—"; } },
          { label: "Duration", num: true, cell: function (r) { return r.durationMs ? (r.durationMs / 1000).toFixed(1) + " s" : "—"; } },
          { label: "Hive run", cell: function (r) { return r.execution ? h("span", { class: "wb-mono" }, "#" + r.execution) : "—"; } },
        ], d.runs, { caption: "Recent runs" }) : empty("No runs yet", "Runs appear after the first scheduled or manual run.")));
  };

  // ── boot ──
  function start() {
    root = document.getElementById("root");
    render();
    if (!window.appsmith) return;
    appsmith.onModelChange(function (m) { onModel(m); });
    appsmith.onReady(function () {
      onModel(appsmith.model);
      if ((page() === "accounts" || page() === "contacts") && model.query && model.query.id) loadDetail(model.query.id);
      if (page() === "outbound" && model.query && model.query.status) { ui.obSelected = model.query.id || null; load({ status: model.query.status }); }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
