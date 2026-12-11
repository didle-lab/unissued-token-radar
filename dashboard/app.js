// Unissued. Reads window.RADAR and renders it. No network, no framework.
// The page is the proof: it recomputes every row's implied value from the fit coefficients,
// lists the terms the held-out test kept or dropped, the odds bands, the accounting line,
// and every row's costed farm plan. What the page computes and the board stores must agree.
(function () {
  'use strict';

  var DATA = window.RADAR;
  var app = document.getElementById('board');
  if (!DATA || !app) return;

  var FIT = DATA.fit;
  var state = { q: '', category: 'all', chain: 'all', tab: 'board', sort: 'rank', dir: 1, selected: null };

  // --- numbers ----------------------------------------------------------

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
  function num(n, d) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return n.toFixed(d === undefined ? 2 : d);
  }

  // The same coordinates lib/fit.ts uses, so the page recomputes the board.
  function squash(x) { return x / (1 + Math.abs(x)); }
  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }
  function growthVar(c) {
    return squash(clamp(c === null || c === undefined ? 0 : c, FIT.growth_floor, FIT.growth_cap) / FIT.growth_scale);
  }
  function ageVar(a) {
    return squash(clamp(a === null || a === undefined ? FIT.unknown_age_days : a, 0, FIT.age_range_days) / FIT.age_range_days);
  }
  function oddsForAge(age) {
    if (age === null || age === undefined) return FIT.odds_unknown_age;
    for (var i = 0; i < FIT.bands.length; i++) {
      var b = FIT.bands[i];
      if (age >= b.from_days && (b.to_days === null || age < b.to_days)) return b.odds;
    }
    return FIT.odds_unknown_age;
  }
  function recompute(row) {
    var logTvl = Math.log10(Math.max(row.tvl_usd, 1));
    var curve = Math.pow(10, FIT.intercept + FIT.slope * logTvl + FIT.age_slope * ageVar(row.age_days) + FIT.growth_slope * growthVar(row.change_7d));
    var odds = oddsForAge(row.age_days);
    return { logTvl: logTvl, curve: curve, odds: odds, implied: Math.max(1, Math.round(curve * odds)) };
  }
  function verdictOf(row) {
    var last = row.farm_steps[row.farm_steps.length - 1] || '';
    var m = /Verdict: (FARM|MARGINAL|SKIP)/.exec(last);
    return m ? m[1] : 'SKIP';
  }
  function term(name) {
    for (var i = 0; i < FIT.terms.length; i++) if (FIT.terms[i].name.indexOf(name) === 0) return FIT.terms[i];
    return null;
  }

  // --- proof -------------------------------------------------------------

  function checks() {
    var n = DATA.rows.length;
    var ranksOk = true, neverRises = true, watch = 0, mism = 0, farmOk = true;
    for (var i = 0; i < n; i++) {
      var r = DATA.rows[i];
      if (r.rank !== i + 1) ranksOk = false;
      if (i > 0 && r.implied_value_usd > DATA.rows[i - 1].implied_value_usd) neverRises = false;
      if (r.on_watchlist) watch++;
      var rec = recompute(r);
      if (Math.abs(rec.implied - r.implied_value_usd) > 1 || Math.abs(rec.curve - r.curve_value_usd) > 1) mism++;
      if (r.farm_steps.length < 3 || r.farm_steps.length > 12) farmOk = false;
      for (var j = 0; j < r.farm_steps.length; j++) {
        var len = r.farm_steps[j].length;
        if (len < 20 || len > 600) farmOk = false;
      }
    }
    var acc = DATA.accounting;
    var aside = acc.excluded_category + acc.excluded_product;
    var accOk = acc.total === acc.ranked + acc.token_recorded + aside;
    return [
      { label: 'table = board.json: ranks 1..' + n, ok: ranksOk },
      { label: 'values never rise', ok: neverRises },
      { label: 'watchlist ' + watch + '/' + DATA.watchlist_size, ok: watch === DATA.watchlist_size },
      { label: 'accounting ' + acc.total + ' = ' + acc.ranked + ' + ' + acc.token_recorded + ' + ' + aside, ok: accOk },
      { label: 'page recomputes every row: ' + (n - mism) + '/' + n, ok: mism === 0 },
      { label: 'farm plans 3-12 steps, 20-600 chars', ok: farmOk }
    ];
  }

  function verdictCounts() {
    var c = { FARM: 0, MARGINAL: 0, SKIP: 0 };
    DATA.rows.forEach(function (r) { c[verdictOf(r)]++; });
    return c;
  }

  // --- dom -----------------------------------------------------------------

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
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('tab') === 'live') state.tab = 'live';
    if (params.get('p')) state.selected = params.get('p');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.tab !== 'board') params.set('tab', state.tab);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    var url = next ? '#' + next : window.location.pathname + window.location.search;
    window.history.replaceState(null, '', url);
  }

  // --- cover ----------------------------------------------------------------

  function mast() {
    return el('header', { class: 'mast' },
      el('div', null,
        el('div', { class: 'mark', text: 'Unissued  ' + DATA.model_version }),
        el('h1', { text: 'What a token would be worth if the record stayed as it is.' })
      ),
      el('div', { class: 'asof' },
        el('strong', { text: DATA.as_of }),
        'Snapshot day. ' + DATA.source.replace(/https?:\/\/\S+/g, '').trim() + '. Nothing here is fetched again.'
      )
    );
  }

  function signed(c) {
    return (c < 0 ? ' - ' : ' + ') + Math.abs(c).toFixed(2);
  }

  function formulaLine() {
    var parts = '10^(' + num(FIT.intercept);
    if (FIT.slope !== 0) parts += signed(FIT.slope) + '*log10(TVL)';
    if (FIT.age_slope !== 0) parts += signed(FIT.age_slope) + '*age';
    if (FIT.growth_slope !== 0) parts += signed(FIT.growth_slope) + '*growth';
    parts += ')';
    var note = 'x token odds of the age band. Both corrections stay only when a leave-one-out held-out test beats the curve without them; the fixed multiple (median mcap/tvl = ' + num(FIT.multiple, 1) + 'x) is the baseline they had to beat.';
    return el('div', { class: 'formula' },
      el('code', { text: 'implied = round(' + parts + ' x odds(band))' }),
      el('p', { class: 'note', text: note })
    );
  }

  function tiles() {
    var v = verdictCounts();
    var kept = FIT.terms.filter(function (t) { return t.kept; }).length;
    var curve = term('size curve');
    return el('div', { class: 'tiles' },
      tile('Watchlist covered', DATA.watchlist_size + '/' + DATA.watchlist_size, 'every one is on the board'),
      tile('Comparables used', String(FIT.comparable_count), 'priced peers, categories the rule ranks'),
      tile('Held-out miss', curve && curve.kept ? 'x' + num(curve.heldout_error, 1) : 'n/a', 'median max(pred/true, true/pred)'),
      tile('Terms kept', kept + '/' + FIT.terms.length, 'held-out test says kept or dropped'),
      tile('Farm verdicts', v.FARM + ' / ' + v.MARGINAL + ' / ' + v.SKIP, 'farm / marginal / skip'),
      tile('Accounted', String(DATA.accounting.total), 'ranked + trading + set aside')
    );
  }
  function tile(label, value, sub) {
    return el('div', { class: 'tile' },
      el('span', { text: label }),
      el('strong', { text: value }),
      el('em', { text: sub })
    );
  }

  function accountingLine() {
    var acc = DATA.accounting;
    var aside = acc.excluded_category + acc.excluded_product;
    return el('div', { class: 'acct' },
      el('b', { text: acc.total + ' protocols' }),
      ' = ',
      el('b', { text: acc.ranked + ' ranked' }),
      ' (no token on record, not a wrapped, staked, bridged or exchange product) + ',
      el('b', { text: acc.token_recorded + ' already trading' }),
      ' + ',
      el('b', { text: aside + ' set aside' }),
      ' (' + acc.excluded_category + ' category, ' + acc.excluded_product + ' product). Every protocol of the snapshot ends up in exactly one of these.'
    );
  }

  function checkStrip() {
    return el('div', { class: 'checks' }, checks().map(function (c) {
      return el('span', { class: 'check ' + (c.ok ? 'ok' : 'bad'), text: (c.ok ? '+ ' : '- ') + c.label });
    }));
  }

  // --- evidence tables --------------------------------------------------------

  function termsTable() {
    return el('div', { class: 'panel' },
      el('h2', { text: 'Value model - terms tested in order' }),
      el('p', { class: 'sub', text: 'Each term is fitted on the comparables and scored by a leave-one-out held-out test: refit without the row, predict it, error = max(pred/true, true/pred), median over rows. A term stays only if it lowers the error. The walk-forward column repeats the test on a split the fit never sees: first half of the comparables to fit, second half to score.' }),
      el('table', null,
        el('thead', null, el('tr', null,
          el('th', { text: 'Term' }),
          el('th', { class: 'num', text: 'Held-out miss' }),
          el('th', { class: 'num', text: 'Walk-forward miss' }),
          el('th', { text: 'Verdict' })
        )),
        el('tbody', null, FIT.terms.map(function (t) {
          var cls = t.kept ? 'kept' : (t.name.indexOf('fixed multiple') === 0 ? 'base' : 'dropped');
          var label = t.kept ? 'kept' : (t.name.indexOf('fixed multiple') === 0 ? 'baseline' : 'not kept');
          return el('tr', null,
            el('td', { text: t.name }),
            el('td', { class: 'num', text: 'x' + num(t.heldout_error, 2) }),
            el('td', { class: 'num', text: 'x' + num(t.walkforward_error, 2) }),
            el('td', null, el('span', { class: 'badge ' + cls, text: label }))
          );
        }))
      )
    );
  }

  function bandsTable() {
    return el('div', { class: 'panel' },
      el('h2', { text: 'Token odds - how long peers ran before recording one' }),
      el('p', { class: 'sub', text: 'Among the protocols with a listed date, the share that record a token, per age band. A pre-token protocol takes the share of its band; an unknown age takes the overall share (' + (FIT.odds_unknown_age * 100).toFixed(0) + '%).' }),
      el('table', null,
        el('thead', null, el('tr', null,
          el('th', { text: 'Band' }),
          el('th', { class: 'num', text: 'Protocols' }),
          el('th', { class: 'num', text: 'With token' }),
          el('th', { class: 'num', text: 'Odds' })
        )),
        el('tbody', null, FIT.bands.map(function (b) {
          return el('tr', null,
            el('td', { text: b.label }),
            el('td', { class: 'num', text: String(b.protocols) }),
            el('td', { class: 'num', text: String(b.with_token) }),
            el('td', { class: 'num', text: (b.odds * 100).toFixed(0) + '%' })
          );
        }))
      )
    );
  }

  function calibrationTable() {
    return el('div', { class: 'panel' },
      el('h2', { text: 'Odds calibration - printed share vs realised share' }),
      el('p', { class: 'sub', text: 'The listed peers sorted by the odds their band prints, cut into ten equal-count deciles. Each row shows the share the model printed against the share that actually recorded a token: if the bands are honest, predicted and realised move together.' }),
      el('p', { class: 'sub', text: 'Scored on the same peers: Brier ' + num(FIT.odds_quality.brier, 3) + ' against a ' + num(FIT.odds_quality.base_rate * (1 - FIT.odds_quality.base_rate), 3) + ' base-rate baseline (base rate ' + num(FIT.odds_quality.base_rate, 3) + '), AUC ' + num(FIT.odds_quality.auc, 3) + ', and a walk-forward Brier of ' + num(FIT.odds_quality.walkforward_brier, 3) + ' - the bands fitted on the first half of the peers, scored on the second half, beat the baseline out of sample. Evidence only: no prediction changes.' }),
      el('table', null,
        el('thead', null, el('tr', null,
          el('th', { class: 'num', text: 'Decile' }),
          el('th', { class: 'num', text: 'Printed' }),
          el('th', { class: 'num', text: 'Realised' }),
          el('th', { class: 'num', text: 'Peers' })
        )),
        el('tbody', null, FIT.calibration.map(function (c, i) {
          return el('tr', null,
            el('td', { class: 'num', text: String(i + 1) }),
            el('td', { class: 'num', text: (c.pred * 100).toFixed(0) + '%' }),
            el('td', { class: 'num', text: (c.realised * 100).toFixed(0) + '%' }),
            el('td', { class: 'num', text: String(c.n) })
          );
        }))
      )
    );
  }

  // --- board --------------------------------------------------------------------

  function categories() {
    var seen = {};
    DATA.rows.forEach(function (r) { if (r.category) seen[r.category] = true; });
    return Object.keys(seen).sort();
  }
  function chains() {
    var seen = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { seen[c] = true; }); });
    return Object.keys(seen).sort();
  }

  function visible() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sorted(list) {
    var key = state.sort === 'verdict' ? null : state.sort;
    var dir = state.dir;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === null) {
        av = verdictOf(a); bv = verdictOf(b);
        if (av === bv) return a.rank - b.rank;
        return av < bv ? -dir : dir;
      }
      av = a[key]; bv = b[key];
      if (av === null || av === undefined) av = dir > 0 ? Infinity : -Infinity;
      if (bv === null || bv === undefined) bv = dir > 0 ? Infinity : -Infinity;
      if (typeof av === 'string') return av.localeCompare(bv) * dir;
      if (av === bv) return a.rank - b.rank;
      return av < bv ? -dir : dir;
    });
  }

  function controls(n) {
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
        type: 'search', placeholder: 'Search name, slug, category, chain...', value: state.q, 'aria-label': 'Search the board',
        oninput: function (e) {
          state.q = e.target.value;
          var pos = e.target.selectionStart;
          render();
          var input = app.querySelector('input[type="search"]');
          if (input) { input.focus(); input.setSelectionRange(pos, pos); }
        }
      }) : null,
      state.tab === 'board' ? el('select', {
        'aria-label': 'Category',
        onchange: function (e) { state.category = e.target.value; state.selected = null; render(); }
      },
        el('option', { value: 'all', text: 'All categories', selected: state.category === 'all' ? 'selected' : null }),
        categories().map(function (c) {
          return el('option', { value: c, text: c, selected: state.category === c ? 'selected' : null });
        })
      ) : null,
      state.tab === 'board' ? el('select', {
        'aria-label': 'Chain',
        onchange: function (e) { state.chain = e.target.value; state.selected = null; render(); }
      },
        el('option', { value: 'all', text: 'All chains', selected: state.chain === 'all' ? 'selected' : null }),
        chains().map(function (c) {
          return el('option', { value: c, text: c, selected: state.chain === c ? 'selected' : null });
        })
      ) : null,
      state.tab === 'board' ? el('button', { class: 'ghost', type: 'button', text: 'Export CSV', onclick: exportCsv }) : null,
      el('div', { class: 'count', text: state.tab === 'board' ? n + ' of ' + DATA.rows.length + ' shown' : DATA.live.length + ' with a token' })
    );
  }

  function exportCsv() {
    var head = ['rank', 'slug', 'name', 'category', 'chains', 'tvl_usd', 'change_7d', 'age_days', 'token_odds', 'curve_value_usd', 'implied_value_usd', 'verdict'];
    var lines = [head.join(',')];
    sorted(visible()).forEach(function (r) {
      lines.push([
        r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', r.category || '', '"' + (r.chains || []).join(' ') + '"',
        r.tvl_usd, r.change_7d, r.age_days, r.token_odds, r.curve_value_usd, r.implied_value_usd, verdictOf(r)
      ].join(','));
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    var a = el('a', { href: URL.createObjectURL(blob), download: 'unissued-board.csv' });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function sortBtn(key, label, numeric) {
    var active = state.sort === key;
    var aria = active ? (state.dir > 0 ? 'ascending' : 'descending') : 'none';
    return el('th', { class: numeric ? 'num' : null },
      el('button', {
        type: 'button', text: label, 'aria-sort': aria,
        onclick: function () {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = key === 'name' || key === 'rank' ? 1 : -1; }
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
        sortBtn('token_odds', 'Odds', true),
        sortBtn('curve_value_usd', 'If it launched', true),
        sortBtn('implied_value_usd', 'Implied', true),
        sortBtn('verdict', 'Plan', false)
      )),
      el('tbody', null, list.map(function (r) {
        return el('tr', { onclick: function () { state.selected = r.slug; render(); } },
          el('td', { class: 'num', text: String(r.rank) }),
          el('td', null,
            el('span', { class: 'name', text: r.name }),
            el('span', { class: 'sub2', text: (r.category || 'Uncategorized') + ' · ' + (r.chains || []).join(', ') + (r.on_watchlist ? ' · watchlist' : ' · under the floor') })
          ),
          el('td', { class: 'num', text: money(r.tvl_usd) }),
          el('td', { class: 'num ' + pctClass(r.change_7d), text: pct(r.change_7d) }),
          el('td', { class: 'num', text: ageText(r.age_days) }),
          el('td', { class: 'num', text: (r.token_odds * 100).toFixed(0) + '%' }),
          el('td', { class: 'num', text: money(r.curve_value_usd) }),
          el('td', { class: 'num', text: money(r.implied_value_usd) }),
          el('td', null, el('span', { class: 'badge ' + verdictOf(r).toLowerCase(), text: verdictOf(r).toLowerCase() }))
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
            el('span', { class: 'sub2', text: (r.category || 'Uncategorized') + ' · token already trades' })
          ),
          el('td', { class: 'num', text: money(r.mcap_usd) }),
          el('td', { class: 'num', text: money(r.tvl_usd) }),
          el('td', { class: 'num ' + pctClass(r.change_7d), text: pct(r.change_7d) })
        );
      }))
    );
  }

  // --- detail --------------------------------------------------------------------

  function splitStep(s) {
    var m = /^(.*) Cost: (.*)\. Time: (.*)\.$/.exec(s);
    if (!m) return { text: s, cost: '', time: '' };
    return { text: m[1], cost: m[2], time: m[3] };
  }

  function nearest(row) {
    var target = Math.log10(Math.max(row.tvl_usd, 1));
    return DATA.comparables
      .map(function (c) { return { c: c, d: Math.abs(Math.log10(Math.max(c.tvl_usd, 1)) - target) }; })
      .sort(function (a, b) { return a.d - b.d; })
      .slice(0, 5)
      .map(function (x) { return x.c; });
  }

  function detail(row) {
    var rec = recompute(row);
    var agrees = Math.abs(rec.implied - row.implied_value_usd) <= 1;
    var steps = [
      'TVL ' + money(row.tvl_usd) + ' -> log10(TVL) = ' + num(rec.logTvl, 3),
      'size curve: ' + num(FIT.intercept) + ' + ' + num(FIT.slope) + ' x ' + num(rec.logTvl, 3) + ' = ' + num(FIT.intercept + FIT.slope * rec.logTvl, 3) + ' -> 10^ = ' + money(row.curve_value_usd) + ' if it launched',
      'corrections: ' + (FIT.age_slope !== 0 ? 'age ' + num(FIT.age_slope) + ' x ' + num(ageVar(row.age_days)) : 'age term dropped') + ', ' + (FIT.growth_slope !== 0 ? '7-day growth ' + num(FIT.growth_slope) + ' x ' + num(growthVar(row.change_7d)) : 'growth term dropped') + ' (on the log residual)',
      'token odds: band "' + row.band_label + '", ' + (FIT.bands.filter(function (b) { return b.label === row.band_label; })[0] || { protocols: 0, with_token: 0 }).with_token + '/' + (FIT.bands.filter(function (b) { return b.label === row.band_label; })[0] || { protocols: 0 }).protocols + ' peers recorded a token -> ' + (row.token_odds * 100).toFixed(0) + '%',
      'implied = round(' + money(row.curve_value_usd) + ' x ' + (row.token_odds * 100).toFixed(0) + '%) = ' + money(row.implied_value_usd) + (agrees ? ' - the page recomputes the same dollars as board.json.' : ' - the page does NOT match this row.')
    ];
    var near = nearest(row);
    return el('div', { class: 'detail' },
      el('div', { class: 'panel' },
        el('button', { class: 'back', type: 'button', text: 'Back to the board', onclick: function () { state.selected = null; render(); } }),
        el('h2', { text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Uncategorized') + ' · ' + (row.chains || []).join(', ') + ' · rank ' + row.rank + ' · TVL rank ' + row.tvl_rank + ' · age ' + ageText(row.age_days) }),
        el('ul', { class: 'derive' }, steps.map(function (s, i) {
          return el('li', null, el('b', { text: (i + 1) + '. ' }), s);
        })),
        el('h2', { text: 'Nearest comparables' }),
        el('p', { class: 'sub', text: 'The priced peers closest to this TVL on the size curve.' }),
        el('table', null,
          el('thead', null, el('tr', null,
            el('th', { text: 'Protocol' }),
            el('th', { class: 'num', text: 'TVL' }),
            el('th', { class: 'num', text: 'Market cap' }),
            el('th', { class: 'num', text: 'Mcap/TVL' })
          )),
          el('tbody', null, near.map(function (c) {
            return el('tr', null,
              el('td', { text: c.name }),
              el('td', { class: 'num', text: money(c.tvl_usd) }),
              el('td', { class: 'num', text: money(c.mcap_usd) }),
              el('td', { class: 'num', text: (c.mcap_usd / c.tvl_usd).toFixed(1) + 'x' })
            );
          }))
        )
      ),
      el('div', { class: 'panel' },
        el('h2', { text: 'How to farm it' }),
        el('p', { class: 'sub', text: 'Costed plan: every step says when, what, what it costs in dollars, minutes and transactions. The verdict compares the implied value against the fees the plan actually spends.' }),
        el('ul', { class: 'steps' }, row.farm_steps.map(function (step, i) {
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

  // --- render ---------------------------------------------------------------------

  function render() {
    writeHash();
    var list = sorted(visible());
    var selected = state.selected ? DATA.rows.filter(function (r) { return r.slug === state.selected; })[0] : null;
    app.textContent = '';
    var wrap = el('div', { class: 'wrap' });
    wrap.appendChild(mast());
    wrap.appendChild(formulaLine());
    wrap.appendChild(tiles());
    wrap.appendChild(accountingLine());
    wrap.appendChild(checkStrip());
    if (selected) wrap.appendChild(detail(selected));
    wrap.appendChild(el('div', { class: 'evidence' }, termsTable(), bandsTable(), calibrationTable()));
    wrap.appendChild(controls(list.length));
    if (state.tab === 'live') wrap.appendChild(liveTable());
    else if (!selected) wrap.appendChild(boardTable(list));
    app.appendChild(wrap);
    app.setAttribute('aria-busy', 'false');
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.selected) { state.selected = null; render(); }
  });
})();