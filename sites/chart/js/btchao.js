/* btchao.com 集成层：统一页脚弹层的开关（样式与 DOM 都在 index.html / footer.js） */
(function () {
  function init() {
    var wrap = document.getElementById("btcWrap");
    var btn = document.getElementById("btcBtn");
    var close = document.getElementById("btcClose");
    if (!wrap || !btn) return;
    var opener = null;
    function open() {
      opener = document.activeElement;
      wrap.hidden = false;
      if (close) close.focus();
    }
    function shut() {
      if (wrap.hidden) return;
      wrap.hidden = true;
      if (opener && opener.focus && document.contains(opener)) opener.focus();
      opener = null;
    }
    btn.addEventListener("click", open);
    if (close) close.addEventListener("click", shut);
    wrap.addEventListener("mousedown", function (e) { if (e.target === wrap) shut(); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !wrap.hidden) { e.stopPropagation(); shut(); }
    }, true);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
