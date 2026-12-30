(function () {
  'use strict';

  var DATA_URL = 'data/papers.json';
  var LEVEL_LABEL = { core: '核心', related: '相关' };
  var currentLevel = 'all';
  var state = null;

  var listEl = document.getElementById('list');
  var emptyEl = document.getElementById('empty');
  var errEl = document.getElementById('err');
  var countEl = document.getElementById('count');
  var updatedEl = document.getElementById('updated');
  var filterBtns = Array.prototype.slice.call(document.querySelectorAll('.fbtn'));

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function safeUrl(u) {
    return typeof u === 'string' && /^https:\/\/eprint\.iacr\.org\//.test(u) ? u : null;
  }

  function renderCard(p) {
    var card = el('article', 'paper');

    var top = el('div', 'paper-top');
    var level = p.level === 'core' ? 'core' : 'related';
    top.appendChild(el('span', 'badge badge-' + level, LEVEL_LABEL[level]));
    if (p.date) top.appendChild(el('time', 'date', p.date));
    if (Array.isArray(p.tags) && p.tags.length) {
      var tags = el('div', 'tags');
      p.tags.forEach(function (t) { tags.appendChild(el('span', 'tag', t)); });
      top.appendChild(tags);
    }
    card.appendChild(top);

    var h = el('h2', 't-zh');
    var url = safeUrl(p.url);
    if (url) {
      var a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = p.title_zh || p.title_en || p.id;
      h.appendChild(a);
    } else {
      h.textContent = p.title_zh || p.title_en || p.id;
    }
    card.appendChild(h);

    if (p.title_en) card.appendChild(el('p', 't-en', p.title_en));
    if (p.authors) card.appendChild(el('p', 'authors', '作者：' + p.authors));
    if (p.summary) card.appendChild(el('p', 'summary', p.summary));

    if (p.so_what) {
      var box = el('div', 'sowhat');
      box.appendChild(el('span', 'sowhat-label', '这对比特币意味着什么'));
      box.appendChild(el('p', null, p.so_what));
      card.appendChild(box);
    }

    var links = el('div', 'links');
    if (url) {
      var src = document.createElement('a');
      src.href = url;
      src.target = '_blank';
      src.rel = 'noopener noreferrer';
      src.textContent = '原文 eprint ↗';
      links.appendChild(src);
    }
    var pdf = safeUrl(p.pdf);
    if (pdf) {
      var pdfA = document.createElement('a');
      pdfA.href = pdf;
      pdfA.target = '_blank';
      pdfA.rel = 'noopener noreferrer';
      pdfA.textContent = 'PDF ↗';
      links.appendChild(pdfA);
    }
    links.appendChild(el('span', 'cred', '预印本，未经同行评审'));
    card.appendChild(links);

    return card;
  }

  function render() {
    if (!state) return;
    var items = (state.items || []).slice().sort(function (a, b) {
      return String(b.date || '').localeCompare(String(a.date || ''));
    });
    var shown = items.filter(function (p) {
      return currentLevel === 'all' || p.level === currentLevel;
    });

    listEl.textContent = '';
    shown.forEach(function (p) { listEl.appendChild(renderCard(p)); });
    emptyEl.hidden = shown.length > 0;
    countEl.textContent = currentLevel === 'all'
      ? '共 ' + shown.length + ' 篇'
      : '共 ' + shown.length + ' 篇（全部 ' + items.length + ' 篇）';
    filterBtns.forEach(function (btn) {
      var on = btn.getAttribute('data-level') === currentLevel;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function setError() {
    errEl.hidden = false;
    emptyEl.hidden = true;
    countEl.textContent = '';
    updatedEl.textContent = '数据加载失败';
  }

  filterBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      currentLevel = btn.getAttribute('data-level') || 'all';
      render();
    });
  });

  fetch(DATA_URL, { cache: 'no-store' })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (data) {
      state = data;
      errEl.hidden = true;
      updatedEl.textContent = data.updated ? '最近更新 ' + data.updated : '已更新';
      render();
    })
    .catch(setError);
})();
