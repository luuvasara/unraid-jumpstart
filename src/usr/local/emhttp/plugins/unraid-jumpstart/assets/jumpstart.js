/* Jump Start pages. Every value goes in with textContent, never as HTML. Nothing is fetched on a timer: the page is
 * read again with Refresh, after Apply, and when its browser tab comes back to the front. */
(function () {
  'use strict';
  var AJAX = '/plugins/unraid-jumpstart/include/ajax.php';
  var LOST = { '': '', restart: 'Restart it', notify: 'Only tell me', off: 'Do nothing' };
  var SICK = { '': '', notify: 'Only tell me', restart: 'Restart it', off: 'Do nothing' };
  var WHAT = { restarted: 'Restarted', recreated: 'Created again', failed: 'Not restarted', told: 'You were told', left: 'Left alone', 'gave up': 'Gave up' };
  var view = null, dirty = Object.create(null), busy = false, edits = { 'js-note': 0, 'js-ct-note': 0 };
  function el(id) { return document.getElementById(id); }
  function node(tag, text, cls) { var n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; }
  function when(t) {
    var d = new Date(t * 1000), n = node('time', d.toLocaleString());
    n.setAttribute('datetime', d.toISOString());
    return n;
  }
  function cell(tr, label) { var td = node('td'); td.setAttribute('role', 'cell'); td.setAttribute('data-label', label); tr.appendChild(td); return td; }
  function row() { var tr = node('tr'); tr.setAttribute('role', 'row'); return tr; }

  function choice(td, r, key, words, label) {
    var s = node('select');
    s.setAttribute('aria-label', label + ', ' + r.name);
    Object.keys(words).forEach(function (v) {
      var o = node('option', v === '' ? 'Use default (' + words[view.cfg[key === 'lost' ? 'LOST' : 'UNHEALTHY']] + ')' : words[v]);
      o.value = v;
      s.appendChild(o);
    });
    s.value = dirty[r.name] && dirty[r.name][key] !== undefined ? dirty[r.name][key] : r[key];
    s.addEventListener('change', function () { (dirty[r.name] = dirty[r.name] || {})[key] = s.value; edited('js-ct-note'); });
    td.appendChild(s);
  }
  function health(td, r) {
    var t = { off: ['Not running'], paused: ['Paused'], none: ['Running', 'No health check'], healthy: ['Running', 'Healthy'], starting: ['Running', 'Health check is starting'], unhealthy: ['Running', 'Unhealthy'] }[r.health] || [r.health];
    if (r.health === 'off' && r.state === 'restarting') t = ['Restarting'];
    t.forEach(function (x) { td.appendChild(node('span', x, x === 'Unhealthy' ? 'js-bad' : '')); });
  }
  function drawContainers() {
    var body = el('js-rows');
    if (!body) return;
    var focus = document.activeElement && body.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    body.textContent = '';
    view.rows.forEach(function (r) {
      var tr = row();
      cell(tr, 'Container').appendChild(node('span', r.name, 'js-name'));
      health(cell(tr, 'Health'), r);
      cell(tr, 'Network').appendChild(node('span', r.network, ['lost', 'waiting', 'replaced', 'gone'].indexOf(r.net) >= 0 ? 'js-bad' : ''));
      var td = cell(tr, 'When cut off');
      if (r.shares) choice(td, r, 'lost', LOST, 'When cut off'); else td.appendChild(node('span', 'Does not share a network', 'js-muted'));
      choice(cell(tr, 'When unhealthy'), r, 'unhealthy', SICK, 'When unhealthy');
      td = cell(tr, 'Last action');
      if (r.wait) td.appendChild(node('span', r.wait));
      if (r.last) {
        var s = node('span');
        s.appendChild(when(r.last.time));
        s.appendChild(document.createTextNode(' ' + (WHAT[r.last.what] || r.last.what) + '. ' + r.last.why));
        td.appendChild(s);
      } else if (!r.wait) td.appendChild(node('span', 'None', 'js-muted'));
      body.appendChild(tr);
    });
    if (focus) Array.prototype.some.call(body.querySelectorAll('select'), function (s) { if (s.getAttribute('aria-label') === focus) { s.focus(); return true; } return false; });
    var e = el('js-empty');
    e.hidden = view.rows.length > 0;
    e.textContent = view.docker ? 'There are no containers.' : 'Docker does not answer, so its containers are not known. It is off, or being started or stopped.';
  }
  function drawStatus() {
    var s = el('js-status');
    if (!s) return;
    var on = view.cfg.SERVICE === 'yes', t = [];
    t.push(view.running ? 'Jump Start is running.' : (view.running === null ? 'Not known whether Jump Start is running.' : (on ? 'Jump Start is not running. Press Apply to start it. The system log shows why it ended.' : 'Jump Start is off. Nothing is watched.')));
    if (view.problem) t.push(view.problem);
    if (view.unraid) t.push('This version of Unraid restarts containers that lost their network itself, so Jump Start leaves that to it and only looks after unhealthy ones.');
    t.push('As of ' + new Date(view.time * 1000).toLocaleString() + '.');
    s.textContent = '';
    t.forEach(function (x) { s.appendChild(node('span', x)); });
    s.className = 'js-status' + (view.running && !view.problem ? '' : ' js-warn');
  }
  function drawHistory() {
    var body = el('js-hist-rows');
    if (!body) return;
    body.textContent = '';
    view.history.forEach(function (h) {
      var tr = row();
      cell(tr, 'Time').appendChild(when(h.time));
      cell(tr, 'Container').appendChild(node('span', h.name, 'js-name'));
      cell(tr, 'What').appendChild(node('span', WHAT[h.what] || h.what, h.ok ? '' : 'js-bad'));
      cell(tr, 'Why').appendChild(node('span', h.why));
      body.appendChild(tr);
    });
    el('js-hist-empty').hidden = view.history.length > 0;
  }
  function draw(v) { view = v; drawStatus(); drawContainers(); drawHistory(); }

  function say(id, text) { var n = el(id); if (n) n.textContent = text; }
  function edited(note) { edits[note]++; say(note, 'Not saved yet: press Apply.'); }
  function post(note, params, done) {
    busy = true;
    $.post(AJAX, params, function (d) {
      busy = false;
      if (!d || typeof d !== 'object') { say(note, 'The answer was not the expected one. Load the page again; the session may have ended.'); done({}); return; }
      if (!d.ok) say(note, d.error || 'It did not work.');
      done(d);
    }).fail(function (x) { busy = false; say(note, x.status ? 'The server answered HTTP ' + x.status + '.' : 'No answer from the server.'); done({}); });
  }
  function refresh() { if (!busy) post('js-ct-note', { action: 'view' }, function (d) { if (d.view) draw(d.view); }); }
  /* each tab saves what it shows: the server keeps what isn't sent */
  function save(note, settings, containers, failed) {
    var before = edits[note];
    say(note, 'Saving...');
    post(note, { action: 'save', settings: JSON.stringify(settings), containers: JSON.stringify(containers) }, function (d) {
      if (!d.ok) { failed(); return; }
      say(note, edits[note] === before ? d.message : 'Saved. What you changed since then is not saved yet: press Apply.');
      if (d.view) draw(d.view);
    });
  }
  function saveSettings() {
    var form = el('js-form'), s = {};
    if (busy || !form.reportValidity()) return;
    form.querySelectorAll('[data-key]').forEach(function (i) { s[i.getAttribute('data-key')] = i.type === 'number' ? String(Number(i.value)) : i.value; });
    save('js-note', s, {}, function () {});
  }
  function saveContainers() {
    var sent = dirty;
    if (busy) return;
    dirty = Object.create(null);
    /* not saved: keep the choices, and those made meanwhile */
    save('js-ct-note', {}, sent, function () { Object.keys(sent).forEach(function (k) { dirty[k] = Object.assign({}, sent[k], dirty[k]); }); });
  }
  function filter() {
    var t = document.querySelector('input[name="js-thread"]:checked').value, n = 0;
    document.querySelectorAll('.js-tl li').forEach(function (li) { li.hidden = t !== '' && li.getAttribute('data-thread') !== t; if (!li.hidden) n++; });
    el('js-tl-count').textContent = n + ' entries, oldest first';
  }
  function start() {
    var d = el('js-data');
    /* the script is included by every tab, and all tabs share one page */
    if (window.jumpStartPage) return;
    window.jumpStartPage = true;
    document.querySelectorAll('input[name="js-thread"]').forEach(function (r) { r.addEventListener('change', filter); });
    if (!d) return;
    draw(JSON.parse(d.textContent));
    el('js-ct-save').addEventListener('click', saveContainers);
    el('js-save').addEventListener('click', saveSettings);
    el('js-form').addEventListener('submit', function (e) { e.preventDefault(); saveSettings(); });
    el('js-form').addEventListener('input', function () { edited('js-note'); });
    el('js-refresh').addEventListener('click', refresh);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}());
