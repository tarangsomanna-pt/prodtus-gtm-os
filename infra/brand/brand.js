/* Prodtus brand layer. Served by infra/brand/nginx.conf in front of Boomerang (OpenGTM) and Hive (n8n).
   It relabels what people see (text, tooltips, tab title, icon) in the browser only. The apps are
   unmodified; their licence notices stay on Prodtus One's About page. Code, inputs and editors are
   never touched. */
(function () {
  "use strict";
  var me = document.currentScript;
  if (!me) return;
  var to = me.getAttribute("data-to") || "";
  var from = (me.getAttribute("data-from") || "\u0000").split("|").map(function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); });
  // Whole words only, and not inside links or file names such as docs.n8n.io or opengtm-mark.svg.
  var re = new RegExp("(^|[^\\w./@-])(" + from.join("|") + ")(?![\\w/@-]|\\.\\w)", "g");
  var swap = function (s) { return s.replace(re, function (_, pre) { return pre + to; }); };
  var has = function (s) { re.lastIndex = 0; var r = re.test(s); re.lastIndex = 0; return r; };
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
    for (var i = 0; i < links.length; i++) if (links[i].getAttribute("href") !== "/__prodtus/icon.svg") { links[i].setAttribute("href", "/__prodtus/icon.svg"); links[i].setAttribute("type", "image/svg+xml"); }
  }
  function start() {
    fixHead();
    if (document.body) fixNode(document.body);
    new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.type === "characterData") fixNode(m.target);
        else if (m.type === "attributes") { if (m.attributeName === "href") continue; var v = m.target.getAttribute(m.attributeName); if (v && has(v)) m.target.setAttribute(m.attributeName, swap(v)); }
        else for (var j = 0; j < m.addedNodes.length; j++) fixNode(m.addedNodes[j]);
      }
      fixHead();
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS.concat(["href"]) });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
