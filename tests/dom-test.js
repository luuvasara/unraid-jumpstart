/* jumpstart.js on the rendered tabs in jsdom, with a stand-in for jQuery's post */
'use strict';
const fs = require('fs'), path = require('path'), { JSDOM } = require('jsdom');
const here = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(here, 'tests/.work/pages.html'), 'utf8').replace(/<script defer src="[^"]+"><\/script>/g, '');
const js = fs.readFileSync(path.join(here, 'src/usr/local/emhttp/plugins/unraid-jumpstart/assets/jumpstart.js'), 'utf8');
let fail = 0, n = 0;
process.exitCode = 1;   // jsdom only prints an exception in a listener
const ok = (c, what) => { n++; console.log((c ? 'ok   ' : 'FAIL ') + what); if (!c) fail++; };
const w = new JSDOM('<!DOCTYPE html><html lang="en"><body>' + html + '</body></html>', { runScripts: 'outside-only' }).window, d = w.document;
const posts = [];
let reply = () => ({ ok: true, message: 'Saved.' }), broken = 0;
w.HTMLFormElement.prototype.reportValidity = function () { return this.checkValidity(); };
w.$ = { post: (url, p, cb) => { posts.push(p); if (!broken) cb(reply(p)); return { fail: f => { if (broken) f({ status: broken }); } }; } };
const row = (name, o) => Object.assign({ name, state: 'running', up: true, health: 'none', shares: false, net: 'own', network: 'Its own (bridge)', lost: '', unhealthy: '', wait: '', last: null }, o);
const data = JSON.parse(d.getElementById('js-data').textContent);
ok(data.docker === false && data.rows.length === 0, 'without Docker the page says so instead of showing an empty server');
data.rows = [row('<img src=x>', { shares: true, net: 'lost', network: 'Uses the network of vpn. Cut off: vpn restarted and has a new network.', wait: 'Waiting' }), row('db', { health: 'unhealthy', unhealthy: 'restart' }), row('old', { up: false, state: 'exited', health: 'off' })];
data.docker = true; data.running = true;
d.getElementById('js-data').textContent = JSON.stringify(data);
w.eval(js); w.eval(js);   // every tab includes it
w.addEventListener('load', () => {
const rows = d.querySelectorAll('#js-rows tr');
ok(rows.length === 3 && d.querySelectorAll('#js-hist-rows tr').length === 2, 'containers and history, once');
ok(d.querySelectorAll('.js-app img').length === 0 && rows[0].textContent.includes('<img src=x>'), 'a hostile name stays text');
ok(/No health check/.test(rows[0].textContent) && /Unhealthy/.test(rows[1].textContent) && /Not running/.test(rows[2].textContent), 'health in words');
ok(rows[0].querySelectorAll('select').length === 2 && rows[1].querySelectorAll('select').length === 1 && rows[1].querySelector('select').value === 'restart', 'choices');
ok(rows[0].querySelectorAll('select')[1].options[0].textContent === 'Use default (Only tell me)', 'the first choice names what the Settings tab says');
const pick = (s, v) => { s.value = v; s.dispatchEvent(new w.Event('change', { bubbles: true })); };
pick(rows[0].querySelector('select'), 'notify');
const note = id => d.getElementById(id).textContent;
ok(/Not saved/.test(note('js-ct-note')) && note('js-note') === '', 'a change says that it is not saved, on its own tab');
reply = () => ({ ok: true, view: data }); d.getElementById('js-refresh').click();
ok(d.querySelector('#js-rows select').value === 'notify', 'Refresh keeps a choice that is not saved');
d.getElementById('js-STAY_UP').value = '2';   // out of range, on the other tab
broken = 500; d.getElementById('js-ct-save').click(); broken = 0;
ok(/HTTP 500/.test(note('js-ct-note')), 'a failure is shown');
reply = () => ({ ok: true, message: 'Saved.', view: data }); d.getElementById('js-ct-save').click();
const p = posts[posts.length - 1];
ok(p.action === 'save' && JSON.parse(p.containers)['<img src=x>'].lost === 'notify' && p.settings === '{}', 'and nothing of it is lost: Apply sends it again, without the settings of the other tab');
ok(note('js-ct-note') === 'Saved.' && d.querySelector('#js-rows select').value === '', 'saved');
const c0 = posts.length; d.getElementById('js-save').click();
ok(posts.length === c0, 'a number out of range is not sent');
pick(d.querySelector('#js-rows select'), 'off');
d.getElementById('js-STAY_UP').value = '30'; d.getElementById('js-save').click();
const q = posts[posts.length - 1], qs = JSON.parse(q.settings);
ok(posts.length === c0 + 1 && Object.keys(qs).length === 8 && qs.STAY_UP === '30' && q.containers === '{}', 'the Settings tab sends all 8 settings and no container');
ok(note('js-note') === 'Saved.' && d.querySelector('#js-rows select').value === 'off', 'and a choice not saved on the Containers tab stays');
ok(Array.from(d.querySelectorAll('.js-field')).every(f => /ex\. /.test(f.textContent) && f.querySelector('label').getAttribute('for') === f.querySelector('[data-key]').id), 'every setting has a label, a reason and an example');
reply = () => { pick(d.querySelector('#js-rows select'), 'notify'); return { ok: true, message: 'Saved.', view: data }; }; d.getElementById('js-ct-save').click();
ok(/not saved yet/.test(note('js-ct-note')) && d.querySelector('#js-rows select').value === 'notify', 'a change made while Apply runs is kept and said to be not saved');
const li = Array.from(d.querySelectorAll('.js-tl > li')), r = Array.from(d.querySelectorAll('input[name="js-thread"]'));
r[2].checked = true; r[2].dispatchEvent(new w.Event('change'));
ok(li.length >= 15 && li.every(x => x.hidden === (x.dataset.thread !== 'network')) && parseInt(d.getElementById('js-tl-count').textContent, 10) === li.filter(x => !x.hidden).length, 'timeline: the filter');
ok(d.querySelectorAll('.js-tl figure').length === li.length - 1, 'an entry without a quote has no quote block');
ok(Array.from(d.querySelectorAll('.js-app a')).every(a => a.protocol === 'https:' && a.target === '_blank' && /noopener/.test(a.rel)), 'links: https, new tab');
console.log(n + ' checks, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
});
