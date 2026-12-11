// Unissued. Reads window.RADAR and renders it. No network, no framework.
// The implied value is the same arithmetic as lib/model.ts. Farm steps are the strings that
// arithmetic's board wrote, shown whole so the page and board.json say the same thing.
(function () {
  'use strict';

  var DATA = window.RADAR;
  var app = document.getElementById('board');
  if (!DATA || !app) return;

  var state = { q: '', category: 'all', watch: 'all', tab: 'board', sort: 'rank', dir: 1, selected: null };

  function impliedOf(row, model) {
    var raw = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, raw));
    var x = growth / model.growth_scale;
    var growthMult = 1 + model.growth_weight * (x / (1 + Math.abs(x)));
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var size = Math.pow(row.tvl_usd, model.size_exponent);
    return Math.max(1, Math.round(size * growthMult * maturity * model.scale));
  }

  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var sign = n < 0 ? '-' : '';
    var v = Math.abs(n);
    if (v >= 1e9) return sign + '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return sign + '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return sign + '$' + Math.round(v / 1e3) + 'K';
    return sign + '$' + Math.round(v);
  }
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }
  function ageText(days) {
    if (days === null || days === undefined) return 'unlisted';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return days + 'd';
  }
  function pctClass(n) {
    if (n === null || n === undefined || !isFinite(n) || Math.abs(n) < 0.05) return 'flat';
    return n > 0 ? 'up' : 'down';
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (params.get('q')) state.q = params.get('q');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('watch') === 'floor') state.watch = 'floor';
    if (params.get('tab') === 'live') state.tab = 'live';
    if (params.get('p')) state.selected = params.get('p');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.watch !== 'all') params.set('watch', state.watch);
    if (state.tab !== 'board') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    var url = next ? '#' + next : window.location.pathname + window.location.search;
    window.history.replaceState(null, '', url);
  }

  function categories() {
    var seen = {};
    DATA.rows.forEach(function (r) { if (r.category) seen[r.category] = true; });
    return Object.keys(seen).sort();
  }

  function visible() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.watch === 'floor' && !r.on_watchlist) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sorted(list) {
    var key = state.sort;
    var dir = state.dir;
    return list.slice().sort(function (a, b) {
      var av = a[key];
      var bv = b[key];
      if (av === null || av === undefined) av = dir > 0 ? Infinity : -Infinity;
      if (bv === null || bv === undefined) bv = dir > 0 ? Infinity : -Infinity;
      if (typeof av === 'string') return av.localeCompare(bv) * dir;
      if (av === bv) return a.slug < b.slug ? -1 : 1;
      return av < bv ? -dir : dir;
    });
  }

  function splitStep(s) {
    var m = /^(.*) Cost: (.*)\. Time: (.*)\.$/.exec(s);
    if (!m) return { text: s, cost: '', time: '' };
    return { text: m[1], cost: m[2], time: m[3] };
  }

  function mast() {
    return el('header', { class: 'mast' },
      el('div', null,
        el('div', { class: 'mark', text: 'Unissued  ' + DATA.model_version }),
        el('h1', { text: 'What a token would be worth if the record held.' })
      ),
      el('div', { class: 'asof' },
        el('strong', { text: DATA.as_of }),
        'Snapshot day. Nothing here is fetched again.'
      )
    );
  }

  function lede() {
    return el('p', { class: 'lede' },
      el('b', { text: String(DATA.board_size) + ' protocols' }),
      ' record no token and are not a wrapped, staked, or bridged product. ',
      el('b', { text: String(DATA.watchlist_size) }),
      ' sit on the watchlist, at or above ',
      money(DATA.floor_usd),
      '. The other ',
      el('b', { text: String(DATA.early_size) }),
      ' are under that floor. ',
      el('b', { text: String(DATA.live_size) }),
      ' protocols already trade and are kept off this board.'
    );
  }

  function formula() {
    var m = DATA.model;
    return el('section', { class: 'formula', 'aria-label': 'Value model' },
      el('div', null,
        el('span', { text: 'Implied value' }),
        el('p', { text: 'round(TVL^' + m.size_exponent + ' × growth × maturity × ' + m.scale + ')' })
      ),
      el('div', null,
        el('span', { text: 'Growth, from the 7-day change' }),
        el('p', { text: '1 + ' + m.growth_weight + ' × squash(clamp(change, ' + m.growth_floor + ', ' + m.growth_cap + ') / ' + m.growth_scale + ')' })
      ),
      el('div', null,
        el('span', { text: 'Time with no token' }),
        el('p', { text: m.maturity_floor + ' + ' + m.maturity_range + ' × min(age, ' + m.maturity_days + ') / ' + m.maturity_days + '. Unknown age uses ' + m.unknown_age_days + ' days.' })
      )
    );
  }

  function controls(n) {
    var cats = categories();
    return el('div', { class: 'controls' },
      el('div', { class: 'seg', role: 'tablist' },
        el('button', {
          type: 'button', role: 'tab', 'aria-pressed': state.tab === 'board' ? 'true' : 'false', text: 'No token yet',
          onclick: function () { state.tab = 'board'; state.selected = null; render(); }
        }),
        el('button', {
          type: 'button', role: 'tab', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Already trading',
          onclick: function () { state.tab = 'live'; state.selected = null; render(); }
        })
      ),
      state.tab === 'board' ? el('input', {
        type: 'search', placeholder: 'Filter by name, chain, or category', value: state.q, 'aria-label': 'Filter the board',
        oninput: function (e) {
          state.q = e.target.value;
          var pos = e.target.selectionStart;
          render();
          var input = app.querySelector('input[type="search"]');
          if (input) {
            input.focus();
            input.setSelectionRange(pos, pos);
          }
        }
      }) : null,
      state.tab === 'board' ? el('select', {
        'aria-label': 'Category',
        onchange: function (e) { state.category = e.target.value; state.selected = null; render(); }
      },
        el('option', { value: 'all', text: 'All categories', selected: state.category === 'all' ? 'selected' : null }),
        cats.map(function (c) {
          return el('option', { value: c, text: c, selected: state.category === c ? 'selected' : null });
        })
      ) : null,
      state.tab === 'board' ? el('select', {
        'aria-label': 'Watchlist',
        onchange: function (e) { state.watch = e.target.value; render(); }
      },
        el('option', { value: 'all', text: 'Floor and below', selected: state.watch === 'all' ? 'selected' : null }),
        el('option', { value: 'floor', text: 'Watchlist only', selected: state.watch === 'floor' ? 'selected' : null })
      ) : null,
      el('div', { class: 'count', text: state.tab === 'board' ? n + ' shown' : DATA.live.length + ' with a token' })
    );
  }

  function sortBtn(key, label, numeric) {
    var active = state.sort === key;
    var aria = active ? (state.dir > 0 ? 'ascending' : 'descending') : 'none';
    return el('th', { class: numeric ? 'num' : null },
      el('button', {
        type: 'button', text: label, 'aria-sort': aria,
        onclick: function () {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = key === 'name' || key === 'rank' || key === 'tvl_rank' ? 1 : -1; }
          render();
        }
      })
    );
  }

  function boardTable(list) {
    return el('table', null,
      el('thead', null, el('tr', null,
        sortBtn('rank', 'Rank', true),
        sortBtn('name', 'Protocol', false),
        sortBtn('tvl_usd', 'TVL', true),
        sortBtn('change_7d', '7-day', true),
        sortBtn('age_days', 'Age', true),
        sortBtn('tvl_rank', 'TVL rank', true),
        sortBtn('implied_value_usd', 'Implied', true)
      )),
      el('tbody', null, list.map(function (r) {
        var delta = r.tvl_rank - r.rank;
        var deltaText = delta === 0 ? 'same' : (delta > 0 ? '+' + delta : String(delta));
        return el('tr', { onclick: function () { state.selected = r.slug; render(); } },
          el('td', { class: 'num', text: String(r.rank) }),
          el('td', null,
            el('span', { class: 'name', text: r.name }),
            el('span', { class: 'sub', text: (r.category || 'Uncategorized') + (r.on_watchlist ? ' · watchlist' : ' · under the floor') })
          ),
          el('td', { class: 'num', text: money(r.tvl_usd) }),
          el('td', { class: 'num ' + pctClass(r.change_7d), text: pct(r.change_7d) }),
          el('td', { class: 'num', text: ageText(r.age_days) }),
          el('td', { class: 'num ' + (delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'), text: r.tvl_rank + ' (' + deltaText + ')' }),
          el('td', { class: 'num', text: money(r.implied_value_usd) })
        );
      }))
    );
  }

  function liveTable() {
    return el('table', null,
      el('thead', null, el('tr', null,
        el('th', { text: 'Protocol' }),
        el('th', { class: 'num', text: 'Market cap' }),
        el('th', { class: 'num', text: 'TVL' }),
        el('th', { class: 'num', text: '7-day' })
      )),
      el('tbody', null, DATA.live.map(function (r) {
        return el('tr', null,
          el('td', null,
            el('span', { class: 'name', text: r.name }),
            el('span', { class: 'sub', text: (r.category || 'Uncategorized') + ' · token already trades' })
          ),
          el('td', { class: 'num', text: money(r.mcap_usd) }),
          el('td', { class: 'num', text: money(r.tvl_usd) }),
          el('td', { class: 'num ' + pctClass(r.change_7d), text: pct(r.change_7d) })
        );
      }))
    );
  }

  function detail(row) {
    var check = impliedOf(row, DATA.model);
    var agreed = check === row.implied_value_usd;
    var delta = row.tvl_rank - row.rank;
    return el('article', { class: 'detail' },
      el('div', { class: 'panel' },
        el('button', { class: 'back', type: 'button', text: 'Back to the board', onclick: function () { state.selected = null; render(); } }),
        el('h2', { text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Uncategorized') + ' · ' + (row.chains || []).join(', ') }),
        el('div', { class: 'kvs' },
          kv('Implied value', money(row.implied_value_usd)),
          kv('Model rank', String(row.rank)),
          kv('TVL', money(row.tvl_usd)),
          kv('TVL rank', String(row.tvl_rank) + (delta === 0 ? '' : ' · ' + (delta > 0 ? 'up ' : 'down ') + Math.abs(delta))),
          kv('7-day change', pct(row.change_7d)),
          kv('Age with no token', ageText(row.age_days)),
          kv('Growth multiplier', String(row.growth_multiplier)),
          kv('Maturity multiplier', String(row.maturity_multiplier))
        ),
        el('p', { class: 'math' },
          'Growth used after the clamp: ',
          el('b', { text: pct(row.growth_pct) }),
          '. The page recomputes ',
          el('b', { text: money(check) }),
          agreed ? ', the same dollars as this row.' : ', which does not match the row.'
        )
      ),
      el('div', { class: 'panel' },
        el('h2', { text: 'How to farm it' }),
        el('ol', null, row.farm_steps.map(function (step, i) {
          var parts = splitStep(step);
          return el('li', null,
            el('span', { class: 'chip', text: String(i + 1) }),
            el('div', null,
              el('div', { text: parts.text }),
              el('em', { text: 'Cost ' + parts.cost + ' · ' + parts.time })
            )
          );
        }))
      )
    );
  }

  function kv(label, value) {
    return el('div', null, el('span', { text: label }), el('strong', { text: value }));
  }

  function render() {
    writeHash();
    var list = sorted(visible());
    var selected = state.selected ? DATA.rows.filter(function (r) { return r.slug === state.selected; })[0] : null;
    app.textContent = '';
    var wrap = el('div', { class: 'wrap' });
    wrap.appendChild(mast());
    wrap.appendChild(lede());
    wrap.appendChild(formula());
    wrap.appendChild(controls(list.length));
    if (state.tab === 'live') wrap.appendChild(liveTable());
    else if (selected) wrap.appendChild(detail(selected));
    else wrap.appendChild(boardTable(list));
    app.appendChild(wrap);
    app.setAttribute('aria-busy', 'false');
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.selected) { state.selected = null; render(); }
  });
})();
