/* Prodtus brand layer. Served by infra/brand/nginx.conf in front of Boomerang (OpenGTM) and Hive (n8n).
   It relabels what people see (text, tooltips, tab title, icon) in the browser only. The apps are
   unmodified; their licence notices stay on Prodtus One's About page. Code, inputs and editors are
   never touched. */
(function () {
  "use strict";
  var me = document.currentScript;
  if (!me) return;
  // data-from / data-to: groups separated by ";" (data-from "A|B;C" with data-to "X;Y" maps A and B to X, C to Y).
  var esc = function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); };
  var tos = (me.getAttribute("data-to") || "").split(";");
  var maps = (me.getAttribute("data-from") || "").split(";").map(function (g, i) {
    var words = g.split("|").filter(Boolean).map(esc);
    // Whole words only, and not inside links or file names such as docs.n8n.io or opengtm-mark.svg.
    return words.length ? { re: new RegExp("(^|[^\\w./@-])(" + words.join("|") + ")(?![\\w/@-]|\\.\\w)", "g"), to: tos[i] || "" } : null;
  }).filter(Boolean);
  var swap = function (str) { maps.forEach(function (m) { str = str.replace(m.re, function (_, pre) { return pre + m.to; }); }); return str; };
  var has = function (str) { return maps.some(function (m) { m.re.lastIndex = 0; var r = m.re.test(str); m.re.lastIndex = 0; return r; }); };
  // Optional: CSS selectors to hide, visible labels to hide (buttons and links), images to swap,
  // and path prefixes to send elsewhere (used to keep in-app AI chat out of sight).
  var hideSel = me.getAttribute("data-hide");
  var hideText = (me.getAttribute("data-hide-text") || "").split("|").filter(Boolean);
  var imgFrom = me.getAttribute("data-img-from");
  var imgTo = me.getAttribute("data-img-to") || "/__prodtus/logo.svg";
  var icon = me.getAttribute("data-icon") || "/__prodtus/icon.svg";
  var redirect = (me.getAttribute("data-redirect") || "").split("|").filter(Boolean).map(function (r) { return r.split("=>"); });
  if (hideSel) {
    var st = document.createElement("style");
    st.textContent = hideSel + "{display:none !important}";
    (document.head || document.documentElement).appendChild(st);
  }
  function hideByText(root) {
    if (!hideText.length || !root.querySelectorAll) return;
    var els = root.querySelectorAll("button, a, [role=button], [role=menuitem]");
    for (var i = 0; i < els.length; i++) {
      var t = (els[i].innerText || els[i].textContent || "").trim();
      if (hideText.indexOf(t) >= 0) els[i].style.setProperty("display", "none", "important");
    }
  }
  function swapImages(root) {
    if (!imgFrom || !root.querySelectorAll) return;
    var imgs = root.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) if ((imgs[i].getAttribute("src") || "").indexOf(imgFrom) >= 0) imgs[i].setAttribute("src", imgTo);
  }
  function checkPath() {
    for (var i = 0; i < redirect.length; i++) {
      var p = location.pathname;
      if (p === redirect[i][0] || p.indexOf(redirect[i][0] + "/") === 0) { location.replace(redirect[i][1]); return; }
    }
  }
  var SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1, CODE: 1, PRE: 1, NOSCRIPT: 1 };
  var ATTRS = ["title", "aria-label", "placeholder", "alt"];

  function fixNode(n) {
    if (n.nodeType === 3) {
      var p = n.parentNode;
      if (p && !SKIP[p.nodeName] && !(p.isContentEditable) && !(p.closest && p.closest(".cm-editor, .monaco-editor, [contenteditable]")) && has(n.nodeValue)) n.nodeValue = swap(n.nodeValue);
      return;
    }
    if (n.nodeType !== 1 || SKIP[n.nodeName] || n.isContentEditable) return;
    if (n.classList && (n.classList.contains("cm-editor") || n.classList.contains("monaco-editor"))) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var v = n.getAttribute(ATTRS[i]);
      if (v && has(v)) n.setAttribute(ATTRS[i], swap(v));
    }
    for (var c = n.firstChild; c; c = c.nextSibling) fixNode(c);
  }
  function fixHead() {
    if (has(document.title)) document.title = swap(document.title);
    var links = document.querySelectorAll("link[rel~='icon'], link[rel='apple-touch-icon']");
    for (var i = 0; i < links.length; i++) if (links[i].getAttribute("href") !== icon) { links[i].setAttribute("href", icon); links[i].setAttribute("type", "image/svg+xml"); }
  }
  function start() {
    checkPath();
    fixHead();
    hideByText(document);
    swapImages(document);
    if (document.body) fixNode(document.body);
    new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.type === "characterData") fixNode(m.target);
        else if (m.type === "attributes") { if (m.attributeName === "href") continue; var v = m.target.getAttribute(m.attributeName); if (v && has(v)) m.target.setAttribute(m.attributeName, swap(v)); }
        else for (var j = 0; j < m.addedNodes.length; j++) fixNode(m.addedNodes[j]);
      }
      fixHead();
      checkPath();
      hideByText(document);
      swapImages(document);
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS.concat(["href"]) });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
