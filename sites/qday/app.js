/* 比特币金丝雀 · qday.btchao.com
   纯前端渲染：读 data/snapshot.json，画 KPI、treemap、论文列表与电路成本折线。
   无第三方依赖，无构建链。 */
(function () {
  "use strict";

  var SNAP_URL = "data/snapshot.json";
  var STATIC_URL = "data/static.json";
  var REFRESH_MS = 60000;
  var state = { snap: null, selected: null, static: null };

  /* ---------------- 工具 ---------------- */
  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function nf(n, d) {
    if (n == null || isNaN(n)) return "–";
    return Number(n).toLocaleString("en-US", {
      minimumFractionDigits: d || 0, maximumFractionDigits: d == null ? 0 : d
    });
  }

  function btc(n) {
    if (n == null || isNaN(n)) return "–";
    var a = Math.abs(n);
    if (a >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (a >= 1e3) return nf(Math.round(n));
    return nf(n, a < 10 ? 2 : 1);
  }

  function ago(ts) {
    if (!ts) return "未知";
    var s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
    if (s < 60) return "不到 1 分钟";
    if (s < 3600) return Math.floor(s / 60) + " 分钟";
    if (s < 86400) return Math.floor(s / 3600) + " 小时";
    return Math.floor(s / 86400) + " 天";
  }

  function d2(ts) {
    if (!ts) return "–";
    var d = new Date(ts * 1000);
    function p(n) { return n < 10 ? "0" + n : "" + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function shortTx(txid) { return txid ? txid.slice(0, 8) + "…" + txid.slice(-6) : "—"; }

  /* ---------------- squarified treemap ---------------- */
  function squarify(values, x, y, w, h) {
    var total = values.reduce(function (a, b) { return a + b; }, 0);
    if (!total || w <= 0 || h <= 0) return [];
    var scale = (w * h) / total;
    var items = values.map(function (v, i) { return { area: v * scale, idx: i }; });
    var out = [];
    var cx = x, cy = y, cw = w, ch = h;
    var i = 0;

    function worst(row, area, side) {
      var mx = -Infinity, mn = Infinity;
      for (var k = 0; k < row.length; k++) {
        if (row[k].area > mx) mx = row[k].area;
        if (row[k].area < mn) mn = row[k].area;
      }
      if (!area || !mn) return Infinity;
      var s2 = side * side, a2 = area * area;
      return Math.max((s2 * mx) / a2, a2 / (s2 * mn));
    }

    while (i < items.length) {
      var side = Math.min(cw, ch);
      var row = [items[i]];
      var rowArea = items[i].area;
      var j = i + 1;
      var cur = worst(row, rowArea, side);
      while (j < items.length) {
        var na = rowArea + items[j].area;
        var nw = worst(row.concat([items[j]]), na, side);
        if (nw > cur) break;
        row.push(items[j]); rowArea = na; cur = nw; j++;
      }
      if (cw >= ch) {
        var rw = rowArea / ch;
        var yy = cy;
        for (var a = 0; a < row.length; a++) {
          var hh = row[a].area / rw;
          out.push({ idx: row[a].idx, x: cx, y: yy, w: rw, h: hh });
          yy += hh;
        }
        cx += rw; cw -= rw;
      } else {
        var rh = rowArea / cw;
        var xx = cx;
        for (var b = 0; b < row.length; b++) {
          var ww = row[b].area / rh;
          out.push({ idx: row[b].idx, x: xx, y: cy, w: ww, h: rh });
          xx += ww;
        }
        cy += rh; ch -= rh;
      }
      i = j;
    }
    return out;
  }

  /* groups: [{ title, sub, items: [{label, sub, value, cls, key}] }] */
  /* 金丝雀哨位：一个格子就是一个哨位。
     这些 coinbase 的金额全都一样（早期区块奖励固定 50 BTC），拿面积编码等于什么都没编码，
     所以这里用等大方阵，格子只承载「哪一块、动没动」。 */
  function gridSVG(groups, opts) {
    opts = opts || {};
    var narrow = window.innerWidth < 620;
    var W = narrow ? 400 : 1000;
    var cols = narrow ? 10 : 25;
    var pad = 6, gap = 3, headH = 34;
    var cell = (W - pad * 2) / cols;
    var layout = [], H = 4;
    groups.forEach(function (g) {
      var rows = Math.max(1, Math.ceil((g.items || []).length / cols));
      layout.push({ rows: rows, h: rows * cell, y: H });
      H += headH + rows * cell + 16;
    });
    var parts = ['<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' +
      esc(opts.aria || "哨位方阵") + '">'];

    groups.forEach(function (g, gi) {
      var L = layout[gi], top = L.y + headH;
      parts.push('<text class="zone-title" x="' + pad + '" y="' + (L.y + 14) + '">' + esc(g.title) + "</text>");
      if (g.sub) {
        parts.push('<text class="zone-sub" x="' + pad + '" y="' + (L.y + 29) + '">' + esc(g.sub) + "</text>");
      }
      parts.push('<rect class="zone-bg" x="0" y="' + top + '" width="' + W + '" height="' + L.h +
        '" rx="8"/>');

      (g.items || []).forEach(function (it, k) {
        var cx0 = pad + (k % cols) * cell + gap / 2;
        var cy0 = top + Math.floor(k / cols) * cell + gap / 2;
        var side = cell - gap;
        parts.push('<g class="tile" data-key="' + esc(it.key) + '" data-g="' + gi + '">' +
          '<rect x="' + cx0.toFixed(1) + '" y="' + cy0.toFixed(1) + '" width="' + side.toFixed(1) +
          '" height="' + side.toFixed(1) + '" rx="4" fill="' + it.fill + '"/>');
        if (side >= 26) {
          var num = String(it.label || "").replace(/[^0-9]/g, "");
          parts.push('<text class="t1" x="' + (cx0 + side / 2).toFixed(1) + '" y="' +
            (cy0 + side / 2 + 4).toFixed(1) + '" text-anchor="middle">' + esc(num) + "</text>");
        }
        parts.push("</g>");
      });
    });
    parts.push("</svg>");
    return parts.join("");
  }

  /* groups: [{ title, sub, items: [{label, sub, value, cls, key}] }] */
  function treemapSVG(groups, opts) {
    opts = opts || {};
    // 手机竖屏用窄画布重排：200 个方块在 1000 宽的 viewBox 里缩到 375px 会看不清
    var narrow = window.innerWidth < 620;
    var W = narrow ? 400 : 1000;
    var pad = 2, headH = narrow ? 26 : 30, gap = 12;
    var heights = [], totalH = 0;
    groups.forEach(function (g) {
      var n = g.items.length || 1;
      var h = Math.max(90, Math.min(narrow ? 420 : 360, Math.sqrt(n) * (opts.perItem || 42) * (narrow ? 1.5 : 1)));
      heights.push(h);
      totalH += h + headH + gap;
    });
    var H = totalH + 4;
    var parts = ['<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(opts.aria || "方块热力图") + '">'];
    var y = 2;

    groups.forEach(function (g, gi) {
      parts.push('<text class="zone-title" x="2" y="' + (y + 14) + '">' + esc(g.title) + "</text>");
      if (g.sub) parts.push('<text class="zone-sub" x="2" y="' + (y + 27) + '">' + esc(g.sub) + "</text>");
      y += headH;

      var h = heights[gi];
      parts.push('<rect class="zone-bg" x="0" y="' + y + '" width="' + W + '" height="' + h + '" rx="8"/>');

      var vals = g.items.map(function (it) { return Math.max(1, it.value); });
      var tiles = squarify(vals, pad, y + pad, W - pad * 2, h - pad * 2);
      tiles.forEach(function (t) {
        var it = g.items[t.idx];
        var tw = t.w - 2, th = t.h - 2;
        if (tw < 3 || th < 3) return;
        parts.push('<g class="tile" data-key="' + esc(it.key) + '" data-g="' + gi + '">' +
          '<rect x="' + t.x.toFixed(1) + '" y="' + t.y.toFixed(1) + '" width="' + tw.toFixed(1) +
          '" height="' + (th).toFixed(1) + '" rx="3" fill="' + it.fill + '"/>');
        if (tw > 46 && th > 24) {
          parts.push('<text class="t1" x="' + (t.x + 4).toFixed(1) + '" y="' + (t.y + 14).toFixed(1) + '">' + esc(it.label) + "</text>");
          if (th > 38) {
            parts.push('<text class="t2" x="' + (t.x + 4).toFixed(1) + '" y="' + (t.y + 27).toFixed(1) + '">' + esc(it.sub || "") + "</text>");
          }
        }
        parts.push("</g>");
      });
      y += h + gap;
    });
    parts.push("</svg>");
    return parts.join("");
  }

  /* ---------------- 金丝雀 ---------------- */
  var FILL = {
    ok: "#e3f4ea", warn: "#fdf0d2", bad: "#fbe3df",
    moved: "#dfe9f7", idle: "#efece5", err: "#eeeeea"
  };

  function canaryStatus(it) {
    if (it.err) return { cls: "err", label: "查询出错", fill: FILL.err };
    if (it.spent_at && it.recent) return { cls: "bad", label: "近 7 天被花", fill: FILL.bad };
    if (it.spent_at) return { cls: "moved", label: "历史已花", fill: FILL.moved };
    return { cls: "ok", label: "未动", fill: FILL.ok };
  }

  function renderCanary(snap) {
    var c = snap.canary || {};
    var tiers = c.tiers || [];
    $("canary-stamp").textContent = c.checked_at ? "检查于 " + ago(c.checked_at) + "前" : "";

    var triggered = 0, moved = 0;
    tiers.forEach(function (t) {
      (t.items || []).forEach(function (it) {
        if (it.spent_at && it.recent) triggered++;
        else if (it.spent_at) moved++;
      });
    });

    // KPI
    var k = $("kpi-canary");
    var val = k.querySelector(".val"), sub = k.querySelector(".sub");
    if (!c.n) {
      val.textContent = "暂无数据"; val.className = "val";
      sub.textContent = "采集任务还没跑完第一轮";
    } else if (triggered) {
      val.textContent = triggered + " 处异动"; val.className = "val bad";
      k.classList.add("alert");
      sub.textContent = "共 " + c.n + " 个哨位 · 另有 " + moved + " 个历史已花";
    } else {
      val.textContent = "全绿"; val.className = "val ok";
      sub.textContent = "共 " + c.n + " 个哨位 · 历史已花 " + moved + " 个";
    }

    // 横幅
    if (triggered) {
      var b = $("banner");
      b.hidden = false;
      b.textContent = "金丝雀触发：" + triggered + " 个哨位在最近 7 天内被花。先去下面「金丝雀哨位」看红色方块 —— 但先别慌，也可能只是持有人自己动了钱。";
    }

    // treemap（每个 tier 一组的说明 + 方块）
    var groups = tiers.map(function (t) {
      return {
        title: t.zh,
        sub: (t.n || (t.items || []).length) + " 个哨位 · " + (t.usd ? "余额约 $" + nf(Math.round(t.usd)) : ""),
        items: (t.items || []).map(function (it) {
          var st = canaryStatus(it);
          return {
            key: it.id,
            label: "区块 " + it.height,
            sub: btc(it.btc) + " BTC",
            value: Math.max(1, Math.log10(1 + (it.btc || 0) * (snap.prices && snap.prices.BTC || 50000) / 10)),
            fill: st.fill
          };
        })
      };
    });
    $("tm-canary").innerHTML = groups.length
      ? gridSVG(groups, { aria: "金丝雀哨位方阵（一格一个哨位）" })
      : '<div class="empty">还没有哨位数据。</div>';

    // 图例
    $("canary-legend").innerHTML =
      '<span class="lg"><i class="sw ok"></i>未动</span>' +
      '<span class="lg"><i class="sw moved"></i>历史已花（旧信号）</span>' +
      '<span class="lg"><i class="sw bad"></i>近 7 天被花（触发）</span>' +
      '<span class="lg"><i class="sw idle"></i>查询出错</span>';

    // 分档说明 + 明细
    var html = "";
    tiers.forEach(function (t, ti) {
      var items = t.items || [];
      var recent = items.filter(function (it) { return it.spent_at && it.recent; }).length;
      var old = items.filter(function (it) { return it.spent_at && !it.recent; }).length;
      var sum = items.reduce(function (a, it) { return a + (it.btc || 0); }, 0);
      html += '<div class="tier">' +
        '<div class="tier-h"><h3>' + esc(t.zh) + "</h3>" +
        '<span class="badge ' + (recent ? "bad" : "ok") + '">' +
        (recent ? recent + " 处近 7 天异动" : "静默") + "</span></div>" +
        '<p>' + esc(t.desc) + "</p>" +
        '<div class="meta"><span>哨位 <b>' + items.length + "</b></span>" +
        "<span>未动 <b>" + (items.length - recent - old) + "</b></span>" +
        "<span>历史已花 <b>" + old + "</b></span>" +
        "<span>合计 <b>" + btc(sum) + "</b> BTC</span></div>" +
        "<details><summary>展开 " + items.length + " 个哨位明细</summary><div class=\"twrap\"><table class=\"stack\"><thead><tr>" +
        "<th>区块</th><th>造币</th><th class=\"num\">金额 BTC</th><th>状态</th><th>花费交易</th></tr></thead><tbody>";
      items.slice().sort(function (a, b) { return b.height - a.height; }).forEach(function (it) {
        var st = canaryStatus(it);
        html += "<tr><td data-label=\"区块\"><a href=\"https://mempool.space/block/" + it.height + "\" target=\"_blank\" rel=\"noopener\">" + it.height + "</a></td>" +
          '<td data-label="造币" class="mono">' + esc(it.mint || "–") + "</td>" +
          '<td data-label="金额" class="num">' + btc(it.btc) + "</td>" +
          '<td data-label="状态"><span class="st ' + st.cls + '">' + st.label + "</span></td>" +
          '<td data-label="花费交易" class="mono">' + (it.spent_txid
            ? '<a href="https://mempool.space/tx/' + esc(it.spent_txid) + '" target="_blank" rel="noopener">' + shortTx(it.spent_txid) + "</a>"
            : '<span class="muted">—</span>') + "</td></tr>";
      });
      html += "</tbody></table></div></details></div>";
    });
    $("canary-tiers").innerHTML = html;

    var src = "口径：逐块读 coinbase 的 P2PK 输出（公钥明文写在脚本里），直接查输出花费状态；"
      + "近 7 天内被花才计为触发，历史已花单独标注。数据源 mempool.space。";
    $("canary-src").textContent = src;

    // 点方块看明细
    var map = {};
    tiers.forEach(function (t) {
      (t.items || []).forEach(function (it) { map[it.id] = it; });
    });
    state.canaryMap = map;
  }

  function showCanaryPanel(id) {
    var it = (state.canaryMap || {})[id];
    var panel = $("dt-canary");
    if (!it) { panel.hidden = true; return; }
    var st = canaryStatus(it);
    panel.innerHTML = '<div class="panel-h"><h3>区块 ' + it.height + " · " + btc(it.btc) + " BTC</h3>" +
      '<button type="button" class="ghost" id="panel-x">关闭</button></div>' +
      "<dl>" +
      "<dt>造币</dt><dd>" + esc(it.mint || "–") + "</dd>" +
      "<dt>状态</dt><dd><span class=\"st " + st.cls + "\">" + st.label + "</span></dd>" +
      "<dt>公钥</dt><dd class=\"mono\">" + esc((it.pubkey || "").slice(0, 34)) + "…</dd>" +
      "<dt>输出</dt><dd class=\"mono\"><a href=\"https://mempool.space/tx/" + esc(it.txid) +
      "\" target=\"_blank\" rel=\"noopener\">" + shortTx(it.txid) + ":0</a></dd>" +
      (it.spent_txid ? "<dt>花费交易</dt><dd class=\"mono\"><a href=\"https://mempool.space/tx/" +
        esc(it.spent_txid) + "\" target=\"_blank\" rel=\"noopener\">" + shortTx(it.spent_txid) + "</a></dd>" : "") +
      "</dl>";
    panel.hidden = false;
  }

  /* ---------------- 论文 ---------------- */
  function renderPapers(snap) {
    var p = snap.papers || {};
    $("paper-stamp").textContent = p.checked_at ? "扫描于 " + ago(p.checked_at) + "前" : "";
    var items = (p.items || []).slice().sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });

    var k = $("kpi-paper"), val = k.querySelector(".val"), sub = k.querySelector(".sub");
    if (!p.total) {
      val.textContent = "暂无数据"; val.className = "val";
      sub.textContent = "首次扫描尚未完成";
    } else if (!items.length) {
      val.textContent = "无预警"; val.className = "val ok";
      sub.textContent = "已扫 " + p.total + " 篇候选 · GREEN " + (p.green || 0) + " 篇";
    } else {
      var top = items[0];
      val.textContent = top.level === "RED" ? "RED" : "YELLOW";
      val.className = "val " + (top.level === "RED" ? "bad" : "warn");
      sub.textContent = top.date + " · " + (top.src || "eprint") + " · 共 " + items.length + " 条预警";
    }

    if (!items.length) {
      $("paper-body").innerHTML = '<div class="empty">本轮没有 RED 或 YELLOW。已扫描 ' + (p.total || 0) +
        " 篇候选，其中 " + (p.green || 0) + " 篇被判为 GREEN（与椭圆曲线离散对数关系弱或只是相邻问题）。</div>";
      return;
    }
    var html = '<ul class="plist">';
    items.forEach(function (it) {
      html += "<li>" +
        '<div class="ph"><span class="lv ' + esc(it.level) + '">' + esc(it.level) + "</span>" +
        '<a href="' + esc(it.url) + '" target="_blank" rel="noopener">' + esc(it.title) + "</a></div>" +
        '<div class="pd">' + esc(it.date || "") + " · " + esc(it.src || "") + " · " + esc(it.id || "") +
        (it.cred ? ' · <span class="tag">可信度 ' + esc(it.cred) + "</span>" : "") +
        (it.fulltext ? ' <span class="tag">已读全文</span>' : ' <span class="tag">全文未核对</span>') + "</div>" +
        (it.zh ? "<p>" + esc(it.zh) + "</p>" : "") +
        "</li>";
    });
    html += "</ul>";
    html += '<p class="sub src">分级规则是启发式的：命中「离散对数 / ECDLP / 椭圆曲线 + 优于 √n / 多项式 / 量子算法」这类声称才会进 RED 或 YELLOW。' +
      "它不是对论文正确性的判决 —— 真正的检验在密码学社区。</p>";
    $("paper-body").innerHTML = html;
  }

  /* ---------------- 电路成本 ---------------- */
  function renderCircuit(snap) {
    var c = snap.circuit || {};
    $("circuit-stamp").textContent = c.checked_at ? "更新于 " + ago(c.checked_at) + "前" : "";
    $("cq-qubits").textContent = c.qubits ? nf(c.qubits) : "–";
    $("cq-toffoli").textContent = c.toffoli ? nf(c.toffoli) : "–";
    $("cq-note").textContent = c.note || "公开文献里的最优构造，人工维护。";

    var k = $("kpi-circuit"), val = k.querySelector(".val"), sub = k.querySelector(".sub");
    if (c.qubits) {
      val.textContent = nf(c.qubits) + " 比特";
      val.className = "val";
      sub.textContent = nf(c.toffoli) + " Toffoli 门 · 公开最优";
    } else {
      val.textContent = "暂无数据"; val.className = "val";
    }

    var vs = c.variants || [];
    if (!vs.length) {
      $("cq-chart").innerHTML = '<div class="empty">暂无方案数据。</div>';
      $("cq-table").innerHTML = "";
      return;
    }
    var maxT = Math.max.apply(null, vs.map(function (v) { return v.toffoli; }));
    var html = '<div class="variants">';
    vs.forEach(function (v) {
      html += '<div class="variant">' +
        '<h4>' + esc(v.name) + "</h4>" +
        '<div class="vrow"><span class="vn">' + nf(v.qubits) + '</span><span class="vl">逻辑比特</span></div>' +
        '<div class="vbar"><i style="width:' + (v.toffoli / maxT * 100).toFixed(1) + '%"></i></div>' +
        '<div class="vrow small"><span class="vn">' + nf(v.toffoli) + '</span><span class="vl">Toffoli 门</span></div>' +
        (v.note ? '<p class="vnote">' + esc(v.note) + "</p>" : "") +
        "</div>";
    });
    html += "</div>";
    if (c.physical || c.hardware) {
      html += '<p class="sub">物理层：' + esc(c.physical || "") +
        (c.hardware ? "（" + esc(c.hardware) + "）" : "") + "</p>";
    }
    $("cq-chart").innerHTML = html;

    var srcs = (c.sources || []).map(function (s) {
      return '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.label) + "</a>";
    }).join(" · ");
    $("cq-table").innerHTML = srcs ? '<p class="sub src">来源：' + srcs + "</p>" : "";
  }


  /* ---------------- 公钥暴露 ---------------- */
  function renderExposure(snap) {
    var e = snap.exposure || {};
    $("exp-stamp").textContent = e.snapshot_date ? "快照 " + e.snapshot_date : "";

    var k = $("kpi-exposure"), val = k.querySelector(".val"), sub = k.querySelector(".sub");
    if (e.total) {
      val.textContent = btc(e.total) + " BTC";
      val.className = "val";
      sub.textContent = "占流通 " + (e.pct != null ? e.pct.toFixed(1) : "–") + "%" + (e.block ? " · 块高 " + nf(e.block) : "");
    } else {
      val.textContent = "暂无数据"; val.className = "val";
    }

    if (!e.total) {
      $("exp-kpis").innerHTML = "";
      $("tm-exposure").innerHTML = '<div class="empty">公钥暴露数据暂不可用。</div>';
      $("exp-legend").innerHTML = "";
      $("exp-types").innerHTML = "";
      $("exp-src").textContent = "";
      return;
    }

    $("exp-kpis").innerHTML =
      '<div class="kpi"><div class="lab">合计暴露</div><div class="val">' + btc(e.total) + '</div><div class="sub">BTC · 占流通 ' + e.pct.toFixed(1) + "%</div></div>" +
      '<div class="kpi"><div class="lab">始终暴露</div><div class="val">' + btc(e.always) + '</div><div class="sub">公钥就是输出脚本</div></div>' +
      '<div class="kpi"><div class="lab">重用后暴露</div><div class="val">' + btc(e.reuse) + '</div><div class="sub">历史花费公开了公钥</div></div>';

    var groups = [
      {
        title: "始终暴露", sub: "P2PK · P2TR · 裸多签",
        items: (e.types || []).filter(function (t) { return t.group === "always"; }).map(function (t) {
          return { key: t.key, label: t.key.toUpperCase(), sub: btc(t.btc) + " BTC", value: Math.max(1, t.btc), fill: "#fde3c8" };
        })
      },
      {
        title: "重用后暴露", sub: "P2PKH · P2WPKH · P2SH · P2WSH",
        items: (e.types || []).filter(function (t) { return t.group === "reuse"; }).map(function (t) {
          return { key: t.key, label: t.key.toUpperCase(), sub: btc(t.btc) + " BTC", value: Math.max(1, t.btc), fill: "#e6ddcf" };
        })
      }
    ];
    $("tm-exposure").innerHTML = treemapSVG(groups, { aria: "公钥暴露方块图", perItem: 30 });
    $("exp-legend").innerHTML =
      '<span class="lg"><i class="sw" style="background:#fde3c8"></i>始终暴露</span>' +
      '<span class="lg"><i class="sw" style="background:#e6ddcf"></i>重用后暴露</span>' +
      '<span class="muted">方块大小 = 该类型的暴露 BTC 数量</span>';

    var rows = (e.types || []).map(function (t) {
      return "<tr><td data-label=\"类型\" class=\"mono\">" + esc(t.key.toUpperCase()) + "</td>" +
        '<td data-label="方式">' + (t.group === "always" ? "始终暴露" : "重用后暴露") + "</td>" +
        '<td data-label="暴露量" class="num">' + btc(t.btc) + "</td>" +
        '<td data-label="占流通" class="num">' + (t.pct_supply != null ? t.pct_supply.toFixed(2) + "%" : "–") + "</td>" +
        '<td data-label="地址数" class="num">' + (t.addrs ? nf(t.addrs) : "–") + "</td></tr>";
    }).join("");

    var aged = (e.aged || []).map(function (a) {
      var lb = { "5y_plus": "5 年以上", "1_5y": "1–5 年", "30d_1y": "30 天–1 年", "lt_30d": "30 天以内" }[a.bucket] || a.bucket;
      return "<tr><td data-label=\"暴露时长\">" + lb + "</td>" +
        '<td data-label="始终暴露" class="num">' + btc(a.always) + "</td>" +
        '<td data-label="重用后暴露" class="num">' + btc(a.reuse) + "</td>" +
        '<td data-label="合计" class="num">' + btc(a.total) + "</td>" +
        '<td data-label="占比" class="num">' + (a.pct != null ? a.pct.toFixed(1) + "%" : "–") + "</td></tr>";
    }).join("");

    $("exp-types").innerHTML =
      '<details open><summary>按脚本类型</summary><div class="twrap"><table class="stack"><thead><tr>' +
      '<th>类型</th><th>方式</th><th class="num">暴露 BTC</th><th class="num">占流通</th><th class="num">地址数</th>' +
      "</tr></thead><tbody>" + rows + "</tbody></table></div></details>" +
      (aged ? '<details><summary>按暴露时长</summary><div class="twrap"><table class="stack"><thead><tr>' +
        '<th>暴露时长</th><th class="num">始终暴露</th><th class="num">重用后暴露</th><th class="num">合计</th><th class="num">占比</th>' +
        "</tr></thead><tbody>" + aged + "</tbody></table></div></details>" : "");

    $("exp-src").innerHTML = "来源：<a href=\"" + esc(e.source_url || "https://chainquery.com/reports/quantum-exposure") +
      "\" target=\"_blank\" rel=\"noopener\">ChainQuery《Quantum Exposure》周报</a>" +
      (e.snapshot_date ? " · 快照 " + esc(e.snapshot_date) : "") +
      (e.block ? " · 块高 " + nf(e.block) : "") +
      (e.circulating ? " · 流通量 " + nf(e.circulating) + " BTC" : "") +
      "。口径以原报告为准，本站每周取一次数字。";
  }

  /* ---------------- 曲线 ---------------- */
  function renderCurves(snap) {
    var cv = snap.curves || {};
    var list = cv.curves || [];
    if (!list.length) {
      $("curves-table").innerHTML = '<div class="empty">暂无数据。</div>';
      return;
    }

    var rows = list.map(function (c) {
      return "<tr><td data-label=\"曲线\" class=\"mono\">" + esc(c.zh || c.id) + "</td>" +
        '<td data-label="链">' + esc((c.chains || []).join("、")) + "</td>" +
        '<td data-label="暴露方式">' + esc(c.exposure_zh || "–") + "</td>" +
        '<td data-label="金丝雀">' + (c.canary ? "有" : '<span class="muted">无</span>') + "</td>" +
        '<td data-label="说明">' + esc(c.note_zh || "") + "</td></tr>";
    }).join("");
    $("curves-table").innerHTML = '<div class="twrap"><table class="stack"><thead><tr>' +
      "<th>曲线</th><th>链</th><th>暴露方式</th><th>金丝雀</th><th>说明</th>" +
      "</tr></thead><tbody>" + rows + "</tbody></table></div>";
  }

  /* ---------------- 还差多远 ---------------- */
  function srcLine(list) {
    if (!list || !list.length) return "";
    return "来源：" + list.map(function (s) {
      return s.url
        ? '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.label) + "</a>"
        : esc(s.label);
    }).join("；");
  }

  function renderGap(hw) {
    if (!hw || !hw.need || !hw.have) return;
    $("gap-stamp").textContent = hw.as_of ? "基线 " + hw.as_of : "";
    // 对数刻度：1,000,000 封顶，最小值保 2% 宽度，否则 48 这种数在条上等于看不见
    var LOG_MAX = 6;
    function width(v) {
      var p = Math.log10(Math.max(1, v)) / LOG_MAX * 100;
      return Math.max(2, Math.min(100, p)).toFixed(1);
    }
    function row(who, v, cls) {
      return '<div class="row"><span class="who">' + who + "</span>" +
        '<span class="track"><i class="fill ' + cls + '" style="width:' + width(v) + '%"></i></span>' +
        '<span class="num">' + nf(v) + "</span></div>";
    }
    var need = hw.need, have = hw.have;
    $("gap-bars").innerHTML =
      '<div class="grp"><div class="gtitle">逻辑比特 · 真正能拿来跑算法的单位</div>' +
      row("需要", need.logical, "need") + row("现在", have.logical, "have") +
      '<p class="fine">相差约 ' + Math.round(need.logical / have.logical) + " 倍。" +
      esc(have.logical_note || "") + "</p></div>" +
      '<div class="grp"><div class="gtitle">物理比特 · 硬件上真实存在的比特</div>' +
      row("需要", need.physical, "need") + row("现在", have.physical, "have") +
      '<p class="fine">相差约 ' + nf(Math.round(need.physical / have.physical)) + " 倍，是数量级的差距。" +
      esc(need.physical_note || "") + "</p></div>";

    var rows = (hw.machines || []).map(function (m) {
      return "<tr><td data-label=\"机器\"><b>" + esc(m.name) + "</b></td>" +
        '<td data-label="路线">' + esc(m.type) + "</td>" +
        '<td data-label="物理比特" class="num">' + nf(m.physical) + "</td>" +
        '<td data-label="逻辑比特" class="num">' + (m.logical == null ? "–" : nf(m.logical)) + "</td>" +
        '<td data-label="公布" class="num">' + esc(m.when || "") + "</td></tr>";
    }).join("");
    $("hw-table").innerHTML = rows
      ? '<table class="stack"><thead><tr><th>机器</th><th>路线</th>' +
        '<th class="num">物理比特</th><th class="num">逻辑比特</th><th class="num">公布</th>' +
        "</tr></thead><tbody>" + rows + "</tbody></table>"
      : "";
    $("gap-src").innerHTML = srcLine(hw.sources) + (hw.note ? "　" + esc(hw.note) : "");
  }

  /* ---------------- 时间表 ---------------- */
  var KIND_ZH = { event: "已发生", estimate: "估计", deadline: "期限" };

  function renderTimeline(tl) {
    if (!tl || !tl.items) return;
    $("tl-list").innerHTML = tl.items.map(function (it) {
      var kind = it.kind === "event" || it.kind === "deadline" ? it.kind : "estimate";
      return '<li class="' + kind + '">' +
        '<div class="when">' + esc(it.date) +
        '<span class="kind ' + kind + '">' + KIND_ZH[kind] + "</span></div>" +
        "<h4>" + esc(it.title) + "</h4>" +
        "<p>" + esc(it.desc || "") + "</p></li>";
    }).join("");
    $("tl-src").innerHTML = srcLine(tl.sources) + (tl.note ? "　" + esc(tl.note) : "");
  }

  /* ---------------- 地址分层：把已暴露量填进表 ---------------- */
  function fillTiers(snap) {
    var types = (snap && snap.exposure && snap.exposure.types) || [];
    var map = {};
    types.forEach(function (t) { map[t.key] = t; });
    var cells = document.querySelectorAll("[data-exp]");
    for (var i = 0; i < cells.length; i++) {
      var t = map[cells[i].getAttribute("data-exp")];
      cells[i].textContent = t ? btc(t.btc) + " BTC" : "–";
    }
  }

  /* ---------------- 主流程 ---------------- */
  function render(snap) {
    state.snap = snap;
    var gen = snap.generated_at || snap.now;
    var chip = $("gen-chip");
    chip.textContent = "数据 " + ago(gen) + "前更新";
    chip.className = "pill " + (Date.now() / 1000 - gen > 86400 * 2 ? "warn" : "ok");

    if (Date.now() / 1000 - gen > 86400 * 3) {
      var s = $("stale");
      s.hidden = false;
      s.textContent = "数据已经 " + ago(gen) + "没更新了，下面的数字可能过时。";
    }

    try { renderCanary(snap); } catch (e) { console.error("canary", e); }
    try { renderPapers(snap); } catch (e) { console.error("papers", e); }
    try { renderCircuit(snap); } catch (e) { console.error("circuit", e); }
    try { renderExposure(snap); } catch (e) { console.error("exposure", e); }
    try { renderCurves(snap); } catch (e) { console.error("curves", e); }
    try { fillTiers(snap); } catch (e) { console.error("tiers", e); }
  }

  function load() {
    var snapReq = fetch(SNAP_URL + "?t=" + Math.floor(Date.now() / 900000), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
    // 科普用的基线数据（硬件现状 / 时间表）跟快照分开取：改文案不必等采集器跑一轮
    var staticReq = state.static
      ? Promise.resolve(state.static)
      : fetch(STATIC_URL, { cache: "no-store" })
          .then(function (r) { return r.ok ? r.json() : {}; })
          .catch(function (err) { console.warn("static.json 读取失败", err); return {}; });

    Promise.all([snapReq, staticReq]).then(function (res) {
      state.static = res[1] || {};
      try { renderGap(state.static.hardware); } catch (e) { console.error("gap", e); }
      try { renderTimeline(state.static.timeline); } catch (e) { console.error("timeline", e); }
      $("load-err").hidden = true;
      render(res[0]);
    }).catch(function (err) {
      console.error("load snapshot failed", err);
      $("load-err").hidden = false;
    });
  }

  document.addEventListener("click", function (ev) {
    var btn = ev.target.closest("#reload");
    if (btn) { ev.preventDefault(); load(); return; }
    if (ev.target.closest("#panel-x")) {
      $("dt-canary").hidden = true;
      return;
    }
    var tile = ev.target.closest("#tm-canary .tile");
    if (tile) showCanaryPanel(tile.getAttribute("data-key"));
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", load);
  else load();
  setInterval(function () { if (!state.snap) load(); }, REFRESH_MS);
})();
