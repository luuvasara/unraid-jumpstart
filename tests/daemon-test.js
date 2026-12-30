/* The real daemon and command against a stand-in for Docker: an HTTP server on a socket in a fake root, with containers,
 * network namespaces (links in a fake /proc) and events. JS_SPEED makes the daemon's time run faster.
 * Parts that can run at the same time: "main", "replace" and "broken" (20 times as fast) "edge" and "late" (100 times), for what takes hours.
 * What Docker itself does (which events a stop sends, and when) was taken from a real one. */
'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), { spawnSync, execFileSync } = require('child_process');
const PART = ['edge', 'replace', 'broken', 'late'].includes(process.argv[2]) ? process.argv[2] : 'main';
const HERE = path.join(__dirname, '..'), REAL = path.join(HERE, 'tests/.work/daemon-root-' + PART);
/* the path of a socket can have 107 characters, so the root is reached through a short link */
const TMP = fs.mkdtempSync(path.join(require('os').tmpdir(), 'js-')), R = path.join(TMP, 'r');
fs.symlinkSync(REAL, R);
const SPEED = ['edge', 'late'].includes(PART) ? 100 : 20, RUN = path.join(R, 'var/run/unraid-jumpstart'), CLI = path.join(R, 'usr/local/bin/jumpstart');
/* a run that broke off leaves its daemon behind */
function stopOld() { try { const p = Number(fs.readFileSync(RUN + '/lock', 'utf8')); if (fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('/usr/local/sbin/jumpstartd')) process.kill(p, 'SIGKILL'); } catch (e) { /* none */ } }
stopOld();
process.on('exit', () => { stopOld(); fs.rmSync(TMP, { recursive: true, force: true }); });
fs.rmSync(REAL, { recursive: true, force: true });
fs.mkdirSync(REAL, { recursive: true });
execFileSync('cp', ['-a', path.join(HERE, 'src') + '/.', R]);
for (const d of ['proc', 'var/run', 'tmp', 'boot/config/plugins/unraid-jumpstart', 'usr/local/emhttp/webGui/scripts']) fs.mkdirSync(path.join(R, d), { recursive: true });
fs.writeFileSync(path.join(R, 'usr/local/emhttp/webGui/scripts/notify'), '#!/bin/bash\nprintf \'%s|\' "$@" >>"' + R + '/notes"; echo >>"' + R + '/notes"\n', { mode: 0o755 });
const env = Object.assign({}, process.env, { JS_ROOT: R, JS_SPEED: String(SPEED) });

let C = {}, pid = 1000, netns = 5000, streams = [], calls = [], nano = BigInt(Date.now()) * 1000000n, dead = false, server = null, n = 0, fail = 0;
const ok = (c, what) => { n++; console.log((c ? 'ok   ' : 'FAIL ') + what); if (!c) fail++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, what, ms = 8000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (f()) { ok(true, what); return true; } ok(false, what); console.log('     calls: ' + calls.join(' ')); return false; }
const notes = () => { try { return fs.readFileSync(R + '/notes', 'utf8'); } catch (e) { return ''; } };
const state = () => { try { return JSON.parse(fs.readFileSync(RUN + '/state.json', 'utf8')); } catch (e) { return { history: [], wait: {}, last: {} }; } };
const id = name => Buffer.from(name).toString('hex').padEnd(64, '0');
const at = name => Object.values(C).find(c => c.name === name);
const parentId = c => c.parentId || id(c.parent);
const did = (what, name) => calls.filter(c => c === what + ':' + name).length;
function event(c, action, attrs = {}) {
  nano += 1000n;
  const e = JSON.stringify({ Type: 'container', Action: action, Actor: { ID: c.id, Attributes: Object.assign({ name: c.name }, attrs) }, time: Number(nano / 1000000000n) }).slice(0, -1) + ',"timeNano":' + nano + '}\n';
  streams.forEach(s => s.write(e));
}
function add(name, o = {}) { const key = o.id || id(name); C[key] = Object.assign({ id: key, name, parent: '', running: false, paused: false, health: 'none', slow: 0, startFails: 0, autoRemove: false, finished: '', pid: 0 }, o); return at(name); }
function start(name, tell = true) {
  const c = at(name);
  c.running = true; c.pid = ++pid; c.started = new Date().toISOString() + '-' + pid;
  const up = c.parent ? C[parentId(c)] : null; c.error = '';
  c.ns = up ? up.ns : ++netns;
  fs.mkdirSync(`${R}/proc/${c.pid}/ns`, { recursive: true });
  fs.symlinkSync(`net:[${c.ns}]`, `${R}/proc/${c.pid}/ns/net`);
  if (tell) event(c, 'start');
}
function end(name) { const c = at(name); fs.rmSync(`${R}/proc/${c.pid}`, { recursive: true, force: true }); c.running = false; c.ends = (c.ends || 0) + 1; c.pid = 0; c.finished = new Date().toISOString() + '-' + pid; event(c, 'die', { exitCode: '0' }); if (c.vanishes) { if (c.lingers) { c.goes = true; setTimeout(() => remove(c), c.lingers); } else remove(c); } }
function again(name) { end(name); start(name); }   // it restarts by itself
function signal(name, s) { event(at(name), 'kill', { signal: String(s) }); }
const health = (name, h) => { at(name).health = h; event(at(name), 'health_status: ' + h); };
const stateOf = c => ({ Status: c.running ? 'running' : (c.fresh ? 'created' : 'exited'), Running: c.running, Paused: c.paused, Restarting: false, Pid: c.pid, StartedAt: c.started || '', FinishedAt: c.finished, Error: c.error || '', Health: c.health === 'none' ? undefined : { Status: c.health } });
function answer(q, r) {
  const u = new URL(q.url, 'http://x'), p = u.pathname;
  const send = (code, d) => { const b = d === undefined ? '' : JSON.stringify(d); r.writeHead(code, { 'Content-Length': Buffer.byteLength(b) }); r.end(b); };
  if (dead) return send(500, { message: 'out of order' });
  if (p === '/events') { r.writeHead(200); r.flushHeaders(); streams.push(r); r.on('close', () => { streams = streams.filter(s => s !== r); }); return undefined; }
  calls.push('list');
  if (p === '/containers/json') return send(200, Object.values(C).map(c => ({ Id: c.id, Names: c.links ? [...c.links, '/' + c.name] : ['/' + c.name], Labels: c.labels || {}, State: c.paused ? 'paused' : (c.running ? 'running' : (c.fresh ? 'created' : 'exited')), Status: c.running ? 'Up 5 minutes' + (c.paused ? ' (Paused)' : ({ none: '', starting: ' (health: starting)' }[c.health] ?? ` (${c.health})`)) : 'Exited (0)', HostConfig: { NetworkMode: c.parent ? 'container:' + parentId(c) : 'bridge' } })));
  calls.pop();
  if (p === '/test/create') { const name = u.searchParams.get('name'); return makes(name, made => send(made ? 201 : 500, made ? { Id: made.id } : { message: 'no' })); }
  const m = p.match(/^\/containers\/([0-9a-f]+)(?:\/(json|stop|start|restart|rename))?$/), c = m && C[m[1]];
  if (!c) return send(404, { message: 'No such container' });
  if (m[2] === 'json' && c.cuts && did('make', c.name)) { c.cuts = false; signal(c.name, 15); end(c.name); }   // stopped by someone just before this answer
  if (m[2] === 'json') return c.mute ? send(500, { message: 'no' }) : send(200, { Id: c.id, Name: '/' + c.name, Created: c.created, State: stateOf(c), HostConfig: { NetworkMode: c.parent ? 'container:' + parentId(c) : 'bridge', AutoRemove: c.autoRemove }, Config: { StopTimeout: c.timeout } });
  calls.push((m[2] || 'remove') + ':' + c.name);
  if (!m[2]) { if (c.running) return send(409, { message: 'it is running' }); if (c.goes) return send(409, { message: 'removal is already in progress' }); if (c.keeps) return send(500, { message: 'busy' }); remove(c); return send(204); }
  if (m[2] === 'rename') { const name = u.searchParams.get('name'); if (at(name)) return send(409, { message: 'in use' }); if (c.nameFails > 0) { c.nameFails--; return send(500, { message: 'no' }); } c.name = name; event(c, 'rename'); return send(204); }
  if (m[2] === 'stop' && c.hangs) return undefined;   // no answer, ever
  if (m[2] === 'stop' && c.stuck) { signal(c.name, 15); setTimeout(() => send(500, { message: 'tried to kill container, but did not receive an exit event' }), 50); const was = c.pid; setTimeout(() => { if (c.pid === was) end(c.name); }, c.stuck); return undefined; }
  if (m[2] === 'stop') { if (!c.running) return send(304); signal(c.name, 15); setTimeout(() => { if (c.running) end(c.name); send(204); }, c.slow); return undefined; }
  if (m[2] === 'restart') { signal(c.name, 15); end(c.name); start(c.name); return send(204); }
  if (c.mutes) return undefined;   // no answer to a start
  if (c.running) return send(304);
  if (c.parent && !C[parentId(c)]) { c.error = 'joining network namespace of container: No such container: ' + parentId(c); c.finished ||= new Date().toISOString(); return send(404, { message: c.error }); }
  if (c.startFails > 0) { c.startFails--; return send(500, { message: 'cannot join network <b>x</b>' }); }
  start(c.name);
  return send(204);
}
const listen = () => new Promise(r => { server = http.createServer(answer); server.listen(R + '/var/run/docker.sock', r); });
async function unlisten() { streams.forEach(s => s.destroy()); server.closeAllConnections(); await new Promise(r => server.close(r)); fs.rmSync(R + '/var/run/docker.sock', { force: true }); }
const cli = (...a) => new Promise(r => { require('child_process').execFile('php', [CLI, ...a], { env }, (e, out, err) => r({ rc: e ? e.code : 0, out: (out + err).trim() })); });
/* the rows of the Containers tab */
const view = () => new Promise(r => { require('child_process').execFile('php', ['-r', `require '${R}/usr/local/emhttp/plugins/unraid-jumpstart/include/page.php'; echo json_encode(js_view());`], { env }, (e, out) => r(JSON.parse(out).rows)); });
const settings = (s, c = {}) => fs.writeFileSync(R + '/boot/config/plugins/unraid-jumpstart/settings.json', JSON.stringify({ settings: s, containers: c }));
/* a new scene: nothing left of the one before */
async function scene(name, s = {}, c = {}) {
  console.log('-- ' + name);
  await cli('stop');
  C = {}; calls = []; dead = false;
  fs.rmSync(RUN, { recursive: true, force: true }); fs.rmSync(R + '/notes', { force: true });
  settings(s, c);
}
const quiet = s => sleep(s * 1000 / SPEED);   // seconds of the daemon's time

const kill9 = () => process.kill(Number(fs.readFileSync(RUN + '/lock', 'utf8')), 'SIGKILL');
const pair = (o = {}) => { add('vpn'); start('vpn', false); add('a', Object.assign({ parent: 'vpn' }, o)); start('a', false); };
const joined = c => at(c).running && at(c).ns === at('vpn').ns;
function finish() { console.log(`${PART}: ${n} checks, ${fail} failed`); process.exit(fail ? 1 : 0); }

async function edge() {
  let o;
  await scene('unhealthy for good, restarts too far apart for the window', { UNHEALTHY_MINUTES: '6', WINDOW_MINUTES: '10', MAX_RESTARTS: '3', REPAIR_NOTICE: 'no' }, { a: { unhealthy: 'restart' } });
  add('a', { health: 'unhealthy' }); start('a', false); await cli('start'); await until(() => /a stays unhealthy.*3 restarts in a row/.test(notes()), 'gives up after three in a row', 25000); await quiet(1500);
  ok(did('stop', 'a') === 3 && notes().split('stays unhealthy').length === 2, 'three restarts, one notice'); await cli('stop'); await cli('start'); await quiet(900); ok(did('stop', 'a') === 3, 'also after the daemon started again');
  again('a'); await until(() => did('stop', 'a') === 4, 'started by someone else: counted anew', 12000);

  await scene('restarts that fail are no restarts', { UNHEALTHY_MINUTES: '1', REPAIR_NOTICE: 'no' }, { a: { unhealthy: 'restart' } });
  add('a', { health: 'unhealthy', startFails: 4 }); start('a', false); await cli('start'); await until(() => did('start', 'a') === 5, 'the fifth start works', 15000); await until(() => state().row && Object.values(state().row)[0] === 1, 'counted as one');

  for (const back of [0n, 3600n]) {
    await scene(`the clock is set back by ${back} s`); pair(); await cli('start'); again('vpn'); await until(() => did('start', 'a') === 1, 'first repair'); await quiet(90);
    nano -= back * 1000000000n; again('vpn'); await quiet(300); ok(did('start', 'a') === 2 && joined('a'), 'the second one too'); nano += back * 1000000000n;
  }
  for (const old of [0n, 5000n]) {
    await scene('the user stops it during its restart' + (old ? ', the events come in another order' : '')); pair({ slow: 600 }); await cli('start'); await quiet(5); again('vpn');
    await until(() => did('stop', 'a') === 1, 'the restart begins'); await sleep(100); nano -= old; signal('a', 15); nano += old;
    await until(() => at('a').ends, 'it ended'); await quiet(90); ok(did('start', 'a') === 0, 'it stays stopped');
  }

  await scene('Docker reports a failed stop, the container ends later'); pair({ stuck: 1200 }); await cli('start'); again('vpn');
  await until(() => did('stop', 'a') === 1, 'the restart begins'); await until(() => at('a').ends, 'it ended'); at('a').stuck = 0; await until(() => joined('a'), 'it is started');
  await scene('the same, and someone else stops it meanwhile'); pair({ stuck: 9e6 }); await cli('start'); again('vpn');
  await until(() => state().last.a && !state().last.a.ok, 'the stop failed'); signal('a', 15); await quiet(3); end('a'); await quiet(300); ok(did('start', 'a') === 0, 'it stays stopped');

  await scene('a stop with a container left, and a choice that changes', { REPAIR_NOTICE: 'no' }); pair({ startFails: 99 }); await cli('start'); again('vpn'); await until(() => did('start', 'a') === 1, 'the start fails');
  let before = did('start', 'a'); o = await cli('stop'); ok(did('start', 'a') === before + 1, 'the stop tries once more'); ok(/not started again: a\./.test(o.out) && /Containers are stopped.*: a\./.test(notes()), 'and says that it failed');
  await cli('start'); before = did('start', 'a'); await until(() => did('start', 'a') > before, 'the next daemon tries too'); fs.rmSync(R + '/notes', { force: true }); settings({ LOST: 'notify' }); await cli('reload');
  await until(() => /a is stopped/.test(notes()), 'only tell me: a notice names it');
  await scene('the last try of a stop works', { REPAIR_NOTICE: 'no' }); pair({ startFails: 1 }); await cli('start'); again('vpn'); await until(() => did('start', 'a') === 1, 'the start fails'); o = await cli('stop'); ok(at('a').running && o.out === 'Jump Start is stopped.', 'it runs again: ' + o.out);

  for (const lost of ['restart', 'off', 'notify']) {
    await scene('cut off and unhealthy, setting ' + lost, { LOST: lost, UNHEALTHY_MINUTES: '1' }, { a: { unhealthy: 'restart' } }); pair({ health: 'healthy' }); add('b', { parent: 'vpn', health: 'healthy' }); start('b', false);
    await cli('start'); await quiet(5); again('vpn'); await quiet(1); if (lost !== 'restart') { health('a', 'unhealthy'); health('b', 'unhealthy'); } await quiet(400);
    ok(did('start', 'a') >= 1 && joined('a'), 'the one to be restarted is'); ok(lost === 'restart' ? joined('b') : did('stop', 'b') === 0 && /b is unhealthy/.test(notes()), 'the other is ' + (lost === 'restart' ? 'reconnected' : 'reported'));
  }

  for (const t of [200, -1]) {
    await scene('killed during a stop, stop time ' + t); pair({ slow: 2500, timeout: t }); await cli('start'); again('vpn'); await until(() => did('stop', 'a') === 1, 'the restart begins'); await sleep(200); kill9(); await sleep(200); await cli('start');
    await until(() => at('a').ends, 'it ended'); await until(() => joined('a'), 'the next daemon starts it');
  }
  await scene('the parent restarts every 8 minutes', { REPAIR_NOTICE: 'no' }); pair(); await cli('start'); await quiet(5);
  for (let i = 0; i < 9; i++) { again('vpn'); await quiet(480); } ok(joined('a') && did('stop', 'a') === 9, 'connected again each time');
  await scene('the parent keeps restarting, nothing is to be restarted', { LOST: 'off' }); pair(); await cli('start'); await quiet(5); for (let i = 0; i < 7; i++) { again('vpn'); await quiet(8); } await quiet(30); ok(!/keeps restarting/.test(notes()), 'no notice');
  await scene('the same, one is only told about', { LOST: 'off' }, { a: { lost: 'notify' } }); pair(); await cli('start'); await quiet(5); for (let i = 0; i < 7; i++) { again('vpn'); await quiet(8); }
  await until(() => /keeps restarting/.test(notes()), 'a notice'); ok(/Not restarted, as chosen: a\./.test(notes()) && !/Restarted once/.test(notes()), 'without a promise to restart it');

  await scene('an unhealthy container can not be read'); add('m', { mute: true, health: 'unhealthy' }); start('m', false); await cli('start'); await quiet(600); calls = []; await quiet(600); ok(calls.length < 12, 'asked ever more rarely: ' + calls.length + ' times in 10 minutes');

  const job = path.join(R, 'proc/77777'), mark = R + '/tmp/appdata.backup';
  await scene('a new daemon and Appdata Backup', { REPAIR_NOTICE: 'no' }); pair({ startFails: 2 }); await cli('start'); again('vpn'); await until(() => did('start', 'a') === 1, 'the start fails'); await cli('stop'); ok(did('start', 'a') === 2, 'twice');
  fs.mkdirSync(job, { recursive: true }); fs.writeFileSync(job + '/cmdline', 'php /usr/local/emhttp/plugins/appdata.backup/scripts/backup.php'); fs.mkdirSync(mark, { recursive: true }); fs.writeFileSync(mark + '/running', '77777');
  await cli('start'); await quiet(60); ok(did('start', 'a') === 2 && /Backup/.test(state().wait.a), 'no start while the backup runs'); fs.rmSync(job, { recursive: true }); await until(() => joined('a'), 'and one after it', 12000);
  if (process.getuid() === 0) {
    fs.mkdirSync(job, { recursive: true }); fs.writeFileSync(job + '/cmdline', 'php /usr/local/emhttp/plugins/appdata.backup/scripts/backup.php'); fs.chownSync(mark + '/running', 65534, 65534);
    await scene('a file of another user does not hold it off'); pair(); await cli('start'); again('vpn'); await until(() => joined('a'), 'repaired'); fs.rmSync(job, { recursive: true });
  } else console.log('SKIP the owner of the backup file: needs root');
  fs.rmSync(mark, { recursive: true, force: true });

  await scene('Docker never answers a stop'); pair({ hangs: true }); add('b', { parent: 'vpn' }); start('b', false); await cli('start'); again('vpn'); await until(() => joined('b'), 'the others go on');
  await until(() => /a does not stop/.test(notes()), 'one notice'); await quiet(900); ok(notes().split('does not stop').length === 2 && did('stop', 'a') === 1, 'only one, and no second stop'); kill9();
  await scene('a container with links'); add('vpn'); start('vpn', false); add('db', { parent: 'vpn', links: ['/app/db'] }); start('db', false); await cli('start'); again('vpn'); await until(() => /db was reconnected/.test(notes()), 'its own name is used'); ok(!/app/.test(notes()), 'not that of the link');
  await cli('stop'); await unlisten(); finish();
}

/* ---------- a parent that is replaced ---------- */
let made = 0;
const newId = () => (++made).toString(16).padStart(64, 'f');
const remove = c => { delete C[c.id]; event(c, 'destroy'); };
const TPL = R + '/boot/config/plugins/dockerMan/templates-user', OF_UNRAID = { 'net.unraid.docker.managed': 'dockerman' };
/* what the script "recreate" does on a server: a second container from the template */
let create = { fails: 0, slow: 0, net: '' };
function makes(name, done) {
  calls.push('make:' + name);
  if (create.fails > 0) { create.fails--; done(null); return; }
  setTimeout(() => { const parent = create.net || template(name); done(add(name + '.jumpstart-new', { id: newId(), parent, parentId: at(parent).id, labels: OF_UNRAID, fresh: true, finished: '0001-01-01T00:00:00Z', first: true })); }, create.slow);
}
const template = name => (fs.readFileSync(`${TPL}/my-${name}.xml`, 'utf8').match(/container:([\w.-]+)/) || [])[1];
const withTemplate = (name, net, extra = '') => fs.writeFileSync(`${TPL}/my-${name}.xml`, `<?xml version="1.0"?><Container version="2"><Name>${name}</Name><Network>${net}</Network><ExtraParams>${extra}</ExtraParams></Container>`);
/* an update of Unraid: the container is removed and created again under the same name */
function update(name) { const c = at(name); if (c.running) { signal(name, 15); end(name); } remove(c); add(name, { id: newId(), labels: OF_UNRAID }); start(name); }
const family = (o = {}) => { add('vpn', { labels: OF_UNRAID }); start('vpn', false); add('a', Object.assign({ parent: 'vpn', labels: OF_UNRAID }, o)); start('a', false); withTemplate('a', 'container:vpn'); };
const fixed = c => at(c) && at(c).running && at(c).ns === at('vpn').ns && at(c).name === c && !Object.values(C).some(x => /jumpstart-new/.test(x.name));
async function rscene(...x) { await scene(...x); create = { fails: 0, slow: 0, net: '' }; fs.rmSync(TPL, { recursive: true, force: true }); fs.mkdirSync(TPL, { recursive: true }); }

const makeRecreate = () => fs.writeFileSync(R + '/usr/local/emhttp/plugins/unraid-jumpstart/scripts/recreate', `#!/usr/bin/env php
<?php require getenv('JS_ROOT') . '/usr/local/emhttp/plugins/unraid-jumpstart/include/jumpstart.php';
[$s, $b] = js_call('POST', '/test/create?name=' . $argv[1]); if ($s !== 201) { echo "Docker could not create it\n"; exit(1); } echo 'ok ' . json_decode($b, true)['Id'] . "\n";`, { mode: 0o755 });

async function replace() {
  let was; makeRecreate();
  await rscene('the parent is replaced'); family(); add('b', { parent: 'vpn', labels: OF_UNRAID }); start('b', false); withTemplate('b', 'none', '--memory=1g --net=container:vpn');
  add('off', { parent: 'vpn', labels: OF_UNRAID }); withTemplate('off', 'container:vpn'); await cli('start'); await quiet(5); update('vpn');
  await until(() => fixed('a') && fixed('b'), 'both are created again and connected'); ok(calls.indexOf('make:a') < calls.indexOf('stop:a') && calls.indexOf('stop:a') < calls.indexOf('remove:a'), 'first the new one, then the old one is stopped and removed');
  await until(() => /Containers were reconnected.*was replaced.*(a, b|b, a)\./.test(notes()), 'one notice'); ok(!at('off').running && did('make', 'off') === 0, 'the one that was off stays as it was');
  await quiet(900); ok(did('make', 'a') === 1 && did('stop', 'a') === 1, 'only once'); ok(state().last.a.what === 'recreated', 'and is in the history');

  await rscene('a chain'); family(); add('c', { parent: 'a', labels: OF_UNRAID }); start('c', false); withTemplate('c', 'container:a'); await cli('start'); await quiet(5); update('vpn');
  await until(() => fixed('a') && fixed('c'), 'the middle one and the last one'); ok(did('rename', 'a.jumpstart-new') === 1 && did('start', 'a') === 1 && did('make', 'c') === 1 && calls.indexOf('make:c') > calls.indexOf('start:a') && calls.indexOf('start:a') > calls.indexOf('rename:a.jumpstart-new'), 'in this order'); await until(() => /vpn was replaced[^\n]*reconnect them: (a, )?c\./.test(notes()), 'the notice about the last one names what was replaced'); ok(!/a was replaced/.test(notes()), 'not the one in between');

  await rscene('it was stopped, and Docker refuses to start it'); family(); end('a'); await cli('start'); update('vpn'); await quiet(60); ok(did('make', 'a') === 0 && !at('a').running, 'stopped: left alone');
  at('a').error = 'joining network namespace of container: No such container: x'; await until(() => fixed('a'), 'refused: created again and started'); ok(did('stop', 'a') === 0, 'without a stop');
  await rscene('the same, long ago'); family(); end('a'); at('a').error = 'No such container: x'; at('a').finished = new Date(Date.now() - 8 * 864e5).toISOString(); await cli('start'); update('vpn'); await quiet(90); ok(did('make', 'a') === 0, 'left alone');

  await rscene('the same, and it never ran'); family(); end('a'); Object.assign(at('a'), { fresh: true, finished: '0001-01-01T00:00:00Z', created: new Date().toISOString(), error: 'No such container: x' }); await cli('start'); update('vpn'); await until(() => fixed('a'), 'created again and started');
  await rscene('someone stops it just before the old one would be'); family({ cuts: true }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('make', 'a') === 1, 'it begins'); await quiet(90); ok(at('a') && !at('a').running && did('start', 'a') === 0 && !at('a.jumpstart-new'), 'it stays stopped');
  await rscene('someone renames it meanwhile'); family(); create.slow = 400; await cli('start'); await quiet(5); update('vpn'); await until(() => did('make', 'a') === 1, 'it begins'); const ren = at('a'); ren.name = 'mine'; await quiet(60); ok(C[ren.id] && ren.running && did('stop', 'mine') === 0 && !at('a'), 'it is left alone');

  await rscene('it can not be created', { REPAIR_NOTICE: 'no' }); family(); create.fails = 3; await cli('start'); await quiet(5); was = at('a').pid; update('vpn'); await until(() => did('make', 'a') === 2, 'tried again');
  ok(at('a').pid === was && did('stop', 'a') === 0 && did('remove', 'a') === 0, 'the old one still runs'); ok(!/could not be reconnected/.test(notes()) && state().last.a.what === 'failed', 'no notice yet'); await until(() => fixed('a'), 'then it works', 15000);
  await rscene('the new one uses another network'); family(); add('other'); start('other', false); create.net = 'other'; await cli('start'); await quiet(5); was = at('a').pid; update('vpn'); await until(() => state().last.a, 'refused'); ok(at('a').pid === was && did('remove', 'a.jumpstart-new') === 1 && did('stop', 'a') === 0, 'the new one is removed, the old one runs on');

  await rscene('the old one can not be removed'); family({ keeps: true }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('remove', 'a') === 1, 'it fails'); await quiet(8); ok(at('a') && !Object.values(C).some(c => /jumpstart-new/.test(c.name)), 'the new one is removed'); at('a').keeps = false; await until(() => fixed('a'), 'the next try works', 12000);
  await rscene('the new one does not get the name'); family(); await cli('start'); await quiet(5); update('vpn'); create.slow = 0; const t = setInterval(() => { const x = at('a.jumpstart-new'); if (x && x.first) { x.first = false; x.nameFails = 2; } }, 1); await until(() => fixed('a'), 'a later look gives it the name and starts it', 12000); clearInterval(t); ok(did('rename', 'a.jumpstart-new') === 3 && did('make', 'a') === 1, 'the third time'); ok(notes().split('a is stopped').length === 2, 'and one notice');
  await rscene('the new one does not start'); family(); await cli('start'); await quiet(5); update('vpn'); const t2 = setInterval(() => { const x = at('a.jumpstart-new'); if (x && x.first) { x.first = false; x.startFails = 2; } }, 1); await until(() => fixed('a'), 'it is started later', 12000); clearInterval(t2); ok(did('make', 'a') === 1, 'without a second one'); await until(() => /vpn was replaced[^\n]*reconnect them: a\./.test(notes()), 'and told as created again');
  await cli('stop'); await unlisten(); finish();
}

/* what takes long */
async function late() {
  let was; makeRecreate();
  await rscene('never'); family(); create.fails = 99; await cli('start'); await quiet(5); was = at('a').pid; update('vpn'); await until(() => /a could not be reconnected.*Docker could not create it/.test(notes()), 'one notice', 40000); ok(at('a').pid === was, 'the old one still runs');
  await rscene('only tell', { LOST: 'notify' }); family(); await cli('start'); await quiet(5); update('vpn'); await until(() => /was replaced.*have no connection.*: a\. Create them again/.test(notes()), 'a notice'); await quiet(900); ok(did('make', 'a') === 0 && notes().split('without a network').length === 2, 'one, and nothing else');
  await rscene('off', { LOST: 'off' }); family(); add('s', { parent: 'vpn', labels: { 'com.docker.compose.project': 'media' } }); start('s', false); await cli('start'); await quiet(5); update('vpn'); await quiet(900); ok(did('make', 'a') === 0 && notes() === '', 'nothing');
  await rscene('nothing says what its parent is'); family(); add('s', { parent: 'vpn', labels: { 'com.docker.compose.project': 'media' } }); start('s', false); add('n', { parent: 'vpn' }); start('n', false); add('w', { parent: 'vpn', labels: OF_UNRAID }); start('w', false); withTemplate('w', 'container:old');
  await cli('start'); await quiet(5); update('vpn'); await until(() => fixed('a'), 'the one with a template is repaired'); ok(!/s has no network/.test(notes()), 'no hurry with the others'); await until(() => /s has no network.*Compose stack media/.test(notes()) && /n has no network.*not created with an Unraid/.test(notes()) && /w has no network.*names the container old/.test(notes()), 'a notice for each', 25000); await quiet(400); event(at('vpn'), 'rename'); await quiet(500); ok(notes().split('has no network').length === 4, 'only one');
  await cli('stop'); await unlisten(); finish();
}

/* interrupted, and the rarer cases */
async function broken() {
  makeRecreate();
  await rscene('someone stops it while the new one is made'); family(); create.slow = 600; await cli('start'); await quiet(5); update('vpn'); await until(() => did('make', 'a') === 1, 'it begins'); signal('a', 15); end('a'); await quiet(120); ok(!at('a').running && did('start', 'a') === 0 && !at('a.jumpstart-new'), 'it stays stopped, and the new one is removed');
  await rscene('the same, and it takes its time to end'); family({ slow: 900 }); create.slow = 300; await cli('start'); await quiet(5); update('vpn'); await until(() => did('make', 'a') === 1, 'it begins'); signal('a', 15); await sleep(600); ok(did('stop', 'a') === 0 && !at('a.jumpstart-new'), 'no stop of our own'); end('a'); await quiet(60); ok(!at('a').running && did('remove', 'a') === 0, 'it stays stopped');
  await rscene('someone stops it during our stop'); family({ slow: 600 }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('stop', 'a') === 1, 'it begins'); await sleep(100); signal('a', 15); await until(() => at('a').ends, 'it ended'); await quiet(60); ok(!at('a').running && did('remove', 'a') === 0 && !at('a.jumpstart-new'), 'the same');
  await rscene('someone removes it while the new one is made'); family(); create.slow = 600; await cli('start'); await quiet(5); update('vpn'); await until(() => did('make', 'a') === 1, 'it begins'); signal('a', 9); end('a'); remove(at('a')); await quiet(120); ok(!at('a') && !at('a.jumpstart-new'), 'it is not brought back');
  await rscene('killed while the new one is made'); family(); create.slow = 600; await cli('start'); await quiet(5); update('vpn'); await until(() => did('make', 'a') === 1, 'it begins'); kill9(); await sleep(800); ok(at('a.jumpstart-new') && at('a').running, 'the new one is left over'); create.slow = 0; await cli('start'); await until(() => fixed('a'), 'the next daemon removes it and does it afresh');
  await rscene('killed during the stop'); family({ slow: 1500 }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('stop', 'a') === 1, 'it begins'); await sleep(100); kill9(); await cli('start'); await until(() => at('a').ends, 'it ended'); await until(() => fixed('a'), 'the next daemon goes on', 12000);
  await rscene('killed after the old one was removed'); family(); await cli('start'); await quiet(5); update('vpn'); const t3 = setInterval(() => { const x = at('a.jumpstart-new'); if (x && x.first) { x.first = false; x.nameFails = 99; } }, 1); await until(() => did('rename', 'a.jumpstart-new') > 0, 'it has no name yet'); clearInterval(t3); const v = await view(); ok(v.filter(x => x.name === 'a').length === 1 && !v.some(x => /jumpstart-new/.test(x.name)), 'the page shows it under its own name'); kill9(); at('a.jumpstart-new').nameFails = 0; await sleep(100); await cli('start'); await until(() => fixed('a'), 'the next daemon starts it');
  await rscene('created with --rm, and Docker takes a while to remove it'); family({ autoRemove: true, vanishes: true, lingers: 400 }); await cli('start'); await quiet(5); update('vpn'); await until(() => at('a') && at('a').goes, 'it ended'); await until(() => fixed('a'), 'the new one takes its place', 12000); ok(did('make', 'a') === 1, 'without a second one');
  await rscene('the same, killed during the stop'); family({ autoRemove: true, vanishes: true, slow: 700, lingers: 1200 }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('stop', 'a') === 1, 'it begins'); await sleep(100); kill9(); await cli('start'); await until(() => fixed('a'), 'the next daemon does that too', 12000); ok(did('make', 'a') === 1, 'without a second one');
  await rscene('created with --rm, Docker reports a failed stop, it ends later'); family({ autoRemove: true, vanishes: true, stuck: 700 }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('stop', 'a') === 1, 'it begins'); await until(() => fixed('a'), 'the new one takes its place', 12000); ok(did('make', 'a') === 1, 'without a second one');
  await rscene('the same, and someone else stops it meanwhile'); family({ autoRemove: true, vanishes: true, stuck: 9e6 }); await cli('start'); await quiet(5); update('vpn'); await until(() => /was not restarted|tried to kill/.test(JSON.stringify(state().history)), 'the stop failed'); signal('a', 15); end('a'); await quiet(120); ok(!at('a') && !at('a.jumpstart-new'), 'it stays away, as with any --rm');
  await rscene('a failed stop ends it while the next new one is made'); family({ stuck: 9e6 }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('stop', 'a') === 1, 'it begins'); create.slow = 600; await until(() => did('make', 'a') === 2, 'a second try', 15000); at('a').stuck = 0; end('a'); await until(() => fixed('a'), 'it is replaced and started', 12000);
  await rscene('killed while the new one starts'); family(); await cli('start'); await quiet(5); update('vpn'); const t5 = setInterval(() => { const x = at('a.jumpstart-new'); if (x && x.first) { x.first = false; x.mutes = true; } }, 1); await until(() => did('start', 'a') === 1, 'it begins'); clearInterval(t5); kill9(); at('a').mutes = false; await sleep(100); await cli('start'); await until(() => fixed('a'), 'the next daemon starts it'); await until(() => /vpn was replaced[^\n]*reconnect them: a\./.test(notes()), 'and tells it as created again');
  await rscene('created with --rm, killed during the stop'); family({ autoRemove: true, vanishes: true, slow: 700 }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('stop', 'a') === 1, 'it begins'); await sleep(100); kill9(); await until(() => !at('a'), 'the old one is gone'); ok(at('a.jumpstart-new') !== undefined, 'only the new one is left'); await cli('start'); await until(() => fixed('a'), 'the next daemon gives it the name and starts it', 12000);
  await rscene('created with --rm, killed, and it goes only afterwards'); family({ autoRemove: true, vanishes: true, slow: 2500 }); await cli('start'); await quiet(5); update('vpn'); await until(() => did('stop', 'a') === 1, 'it begins'); await sleep(100); kill9(); await cli('start'); await until(() => fixed('a'), 'the next daemon waits, then starts the new one', 15000);
  await rscene('restarted because of its health, reconnecting is off', { LOST: 'off', UNHEALTHY_MINUTES: '1' }, { a: { unhealthy: 'restart' } }); family({ health: 'unhealthy', startFails: 99 }); await cli('start'); await until(() => did('start', 'a') > 0 && !at('a').running, 'it was stopped and does not start', 20000); update('vpn'); const t4 = setInterval(() => { const x = at('a.jumpstart-new'); if (x && x.first) { x.first = false; x.startFails = 2; } }, 1); await until(() => fixed('a'), 'the new one starts in the end, although its first start failed', 40000); clearInterval(t4);
  await rscene('created with --rm'); family({ autoRemove: true, vanishes: true }); await cli('start'); await quiet(5); update('vpn'); await until(() => fixed('a'), 'connected', 12000);


  await rscene('while Unraid updates, and during a backup'); family(); const job = path.join(R, 'proc/88888'), mark = R + '/tmp/appdata.backup'; fs.mkdirSync(job, { recursive: true }); fs.writeFileSync(job + '/cmdline', '/usr/bin/php\0-q\0/usr/local/emhttp/plugins/dynamix.docker.manager/scripts/update_container\0b\0');
  await cli('start'); await quiet(5); update('vpn'); await quiet(60); ok(did('make', 'a') === 0 && /updating/.test(state().wait.a), 'not while it updates'); fs.writeFileSync(job + '/cmdline', 'php\0/usr/local/emhttp/plugins/appdata.backup/scripts/backup.php\0'); fs.mkdirSync(mark, { recursive: true }); fs.writeFileSync(mark + '/running', '88888');
  await quiet(60); ok(did('make', 'a') === 0 && /Backup/.test(state().wait.a), 'not during a backup'); fs.rmSync(job, { recursive: true }); fs.rmSync(mark, { recursive: true }); await until(() => fixed('a'), 'then it is done');
  await rscene('it does not stay up'); family(); at('vpn').health = 'healthy'; await cli('start'); await quiet(5); update('vpn'); health('vpn', 'starting'); await quiet(60); ok(did('make', 'a') === 0, 'not while the new parent is not healthy'); health('vpn', 'healthy'); await until(() => fixed('a'), 'then it is done');
  await rscene('its parent is replaced while it is stopped here', { REPAIR_NOTICE: 'no' }); family({ startFails: 99 }); await cli('start'); await quiet(5); again('vpn'); await until(() => did('start', 'a') === 1, 'the start fails'); update('vpn'); await until(() => fixed('a'), 'created again', 15000);
  await cli('stop'); ok(!fs.existsSync(RUN + '/pending.json'), 'nothing is left to do'); await unlisten(); finish();
}

(async () => {
  await listen();
  if (PART === 'edge') return edge();
  if (PART === 'replace') return replace();
  if (PART === 'broken') return broken();
  if (PART === 'late') return late();
  await scene('one parent, two children');
  add('vpn'); start('vpn', false); add('a', { parent: 'vpn' }); start('a', false); add('b', { parent: 'vpn' }); start('b', false); add('other'); start('other', false);
  let o = await cli('start'); ok(o.rc === 0 && o.out === 'Jump Start is running.', o.out);
  o = await cli('start'); ok(o.out === 'Jump Start is already running.', o.out);
  ok(spawnSync('php', [R + '/usr/local/sbin/jumpstartd'], { env, timeout: 9000 }).status === 3, 'a second daemon ends');
  ok((fs.statSync(RUN + '/control.sock').mode & 0o777) === 0o600, 'only root can talk to it');
  await quiet(40); ok(did('stop', 'a') === 0, 'nothing is done while all is well');
  const looks = calls.length; await quiet(200); ok(calls.length === looks, 'and Docker is not asked again');
  again('vpn'); await quiet(5); ok(did('stop', 'a') === 0, 'not at once');
  await until(() => at('a').ns === at('vpn').ns && at('b').ns === at('vpn').ns, 'both are in the new network');
  await quiet(20); ok(did('stop', 'a') === 1 && did('start', 'a') === 1 && did('stop', 'b') === 1 && did('stop', 'other') === 0 && did('stop', 'vpn') === 0, 'each once, nobody else');
  await until(() => /Containers were reconnected/.test(notes()), 'one notice'); ok(notes().split('\n').length === 2 && /: a, b\.|: b, a\./.test(notes()), 'that names both');
  ok(state().last.a.what === 'restarted' && state().history.length === 2, 'history');

  await scene('a chain, and the parent keeps restarting', { REPAIR_NOTICE: 'no' });
  add('vpn'); start('vpn', false); add('p', { parent: 'vpn' }); start('p', false); add('a', { parent: 'p' }); start('a', false);
  await cli('start'); again('vpn');
  await until(() => at('a').ns === at('vpn').ns && at('p').ns === at('vpn').ns, 'the chain is back');
  ok(did('stop', 'a') === 1 && did('stop', 'p') === 1 && calls.indexOf('start:p') < calls.indexOf('stop:a'), 'in order, each once');
  again('vpn'); await quiet(14); ok(did('stop', 'p') === 1, 'the second time it waits longer than 10 seconds');
  await until(() => did('stop', 'p') === 2 && at('a').ns === at('vpn').ns, 'then does it');
  for (let i = 0; i < 6; i++) { again('vpn'); await quiet(4); }
  await until(() => /vpn keeps restarting/.test(notes()), 'after six starts there is one notice'); ok(did('stop', 'p') === 2, 'and no restart in between');
  again('vpn'); await quiet(8); ok(notes().split('\n').length === 2, 'not a second one');

  await scene('what must not be touched');
  add('vpn'); start('vpn', false); for (const c of ['stopped', 'paused', 'stopping', 'told', 'off', 'mid']) { add(c, { parent: 'vpn' }); start(c, false); }
  settings({}, { told: { lost: 'notify' }, off: { lost: 'off' } });
  end('stopped'); at('paused').paused = true;
  await cli('start'); await quiet(5); again('vpn'); at('mid').slow = 600; await quiet(9.5); signal('stopping', 15);
  await until(() => did('stop', 'mid') === 1, 'the restart of one begins'); signal('mid', 15);
  await until(() => !at('mid').running, 'someone else stops it at the same time'); await quiet(60);
  ok(did('start', 'mid') === 0 && state().last.mid.what === 'left', 'so it stays stopped: ' + state().last.mid.why);
  ok(['stopped', 'paused', 'told', 'off'].every(c => did('stop', c) + did('start', c) === 0), 'stopped, paused, only told, nothing: no call');
  ok(/Containers without a network/.test(notes()) && /: told\./.test(notes()), 'the notice for the one to be told about');
  ok(did('stop', 'stopping') === 1, 'one with a signal that did not stop it is restarted after its stop time');
  at('paused').paused = false; event(at('paused'), 'unpause'); await until(() => did('stop', 'paused') === 1, 'unpaused: restarted');

  await scene('health of the parent, backup, slow stop');
  add('vpn', { health: 'healthy' }); start('vpn', false); add('slow', { parent: 'vpn', slow: 4000, timeout: 200 }); start('slow', false); add('a', { parent: 'vpn' }); start('a', false);
  await cli('start'); at('vpn').health = 'starting'; again('vpn'); await quiet(60);
  ok(did('stop', 'a') === 0 && /healthy/.test(state().wait.a), 'waits while the parent is starting: ' + state().wait.a);
  const job = spawnSync('bash', ['-c', 'exec -a "php /usr/local/emhttp/plugins/appdata.backup.beta/scripts/backup.php" sleep 60 >/dev/null 2>&1 & echo $!']).stdout.toString().trim();
  await until(() => fs.readFileSync(`/proc/${job}/cmdline`, 'utf8').startsWith('php '), 'the stand-in for the backup runs');   // while a program is being started this file is empty
  fs.mkdirSync(`${R}/proc/${job}`, { recursive: true }); fs.writeFileSync(`${R}/proc/${job}/cmdline`, fs.readFileSync(`/proc/${job}/cmdline`));
  fs.mkdirSync(R + '/tmp/appdata.backup'); fs.writeFileSync(R + '/tmp/appdata.backup/running', job);
  health('vpn', 'healthy'); await quiet(40); ok(did('stop', 'a') === 0 && /Backup/.test(state().wait.a), 'waits for Appdata Backup');
  process.kill(Number(job)); fs.rmSync(`${R}/proc/${job}`, { recursive: true });
  await until(() => at('a').ns === at('vpn').ns, 'then a is back'); ok(at('slow').running && did('stop', 'slow') === 1, 'while the slow one still stops');
  await until(() => /a was reconnected/.test(notes()), 'and it is told without waiting for the slow one', 4000); ok(did('start', 'slow') === 0, 'which has not ended');
  await until(() => at('slow').ns === at('vpn').ns, 'the slow one follows');

  await scene('a start that fails, --rm, a daemon that is killed');
  add('vpn'); start('vpn', false); add('a', { parent: 'vpn', startFails: 2 }); start('a', false); add('rm', { parent: 'vpn', autoRemove: true }); start('rm', false);
  await cli('start'); again('vpn'); await until(() => at('a').ns === at('vpn').ns, 'the third start works'); ok(did('start', 'a') === 3, 'three starts');
  ok(did('restart', 'rm') === 1 && did('stop', 'rm') === 0, '--rm: one restart, no stop');
  ok(state().history.some(h => !h.ok && /cannot join network b x \/b/.test(h.why)), 'the reason is in the history, as plain text');
  at('a').slow = 1500; again('vpn'); await until(() => did('stop', 'a') === 2, 'a restart begins');
  process.kill(Number(fs.readFileSync(RUN + '/lock', 'utf8')), 'SIGKILL'); await sleep(1700); ok(!at('a').running, 'the daemon is killed: a is stopped');
  await cli('start'); await until(() => at('a').running, 'the next daemon starts it');
  at('a').slow = 1000; again('vpn'); await quiet(30); await until(() => did('stop', 'a') === 3, 'once more'); o = await cli('stop');
  ok(o.out === 'Jump Start is stopped.' && at('a').running, 'an orderly stop finishes the restart first');

  await scene('eight at once');
  const eight = [...'abcdefgh'].map(c => 'k' + c); add('vpn'); start('vpn', false); for (const c of eight) { add(c, { parent: 'vpn', slow: 800 }); start(c, false); }
  await cli('start'); again('vpn'); await until(() => did('stop', 'ka') === 1, 'it begins'); await quiet(8);
  ok(eight.filter(c => did('stop', c)).length === 6, 'six at a time: ' + eight.filter(c => did('stop', c)).length);
  await until(() => eight.every(c => at(c).ns === at('vpn').ns && did('stop', c) === 1), 'then the others, each once');

  await scene('a retry that is called off');
  add('vpn'); start('vpn', false); add('a', { parent: 'vpn', startFails: 99 }); start('a', false); await cli('start'); again('vpn'); await until(() => did('start', 'a') === 1, 'the start fails');
  o = await cli('stop'); ok(/not started again: a\./.test(o.out), 'a stop names the container that is left: ' + o.out);
  await cli('start'); await until(() => did('start', 'a') >= 2, 'the next daemon tries again');
  settings({}, { a: { lost: 'off' } }); await cli('reload'); await until(() => /as chosen/.test((state().last.a || {}).why), 'the choice changes to do nothing');
  o = await cli('stop'); ok(o.out === 'Jump Start is stopped.' && !fs.existsSync(RUN + '/pending.json'), 'nothing is kept for a later run'); at('a').startFails = 0; await cli('start'); await quiet(60);
  ok(!at('a').running, 'and a later run leaves it stopped');

  await scene('unhealthy', { UNHEALTHY_MINUTES: '1', WINDOW_MINUTES: '10', MAX_RESTARTS: '2' }, { pick: { unhealthy: 'restart' }, off: { unhealthy: 'off' } });
  for (const c of ['db', 'pick', 'off', 'short']) { add(c, { health: 'healthy' }); start(c, false); } add('kid', { parent: 'pick', health: 'healthy' }); start('kid', false);
  await cli('start'); await quiet(3); for (const c of ['db', 'pick', 'off', 'short', 'kid']) health(c, 'unhealthy'); await quiet(30); health('short', 'healthy'); ok(did('stop', 'pick') === 0, 'not at once');
  await until(() => /db is unhealthy/.test(notes()), 'the user is told'); await until(() => did('start', 'pick') === 1, 'the chosen one is restarted'); at('pick').health = 'unhealthy';
  await until(() => did('stop', 'kid') === 0 && did('stop', 'pick') === 2, 'and once more'); at('pick').health = 'unhealthy';
  await until(() => /pick stays unhealthy/.test(notes()), 'then it gives up and says so'); await quiet(400);
  ok(did('stop', 'pick') === 2 && notes().split('pick stays unhealthy').length === 2, 'two restarts, one notice');
  ok(did('stop', 'db') + did('stop', 'off') + did('stop', 'short') === 0 && !/(off|short|kid) is unhealthy/.test(notes()), 'the others are left alone');
  health('pick', 'healthy'); await until(() => did('stop', 'kid') === 1, 'its child was cut off and follows once it is healthy');

  await scene('Unraid does it itself');
  const own = R + '/usr/local/emhttp/plugins/dynamix.docker.manager/scripts'; fs.mkdirSync(own, { recursive: true }); fs.writeFileSync(own + '/network_dependents', '');
  add('vpn'); start('vpn', false); add('a', { parent: 'vpn' }); start('a', false); await cli('start'); again('vpn'); await quiet(60);
  ok(did('stop', 'a') === 0 && /Left to Unraid/.test(state().wait.a), 'left to Unraid'); fs.rmSync(own, { recursive: true });

  await scene('Docker goes away');
  add('vpn'); start('vpn', false); add('a', { parent: 'vpn' }); start('a', false); await cli('start'); await quiet(5);
  o = await cli('hold'); again('vpn'); await quiet(60); ok(o.rc === 0 && did('stop', 'a') === 0, 'hold: no restart begins');
  await unlisten(); await sleep(300); ok((await cli('status')).rc === 0, 'the daemon stays'); await listen(); await cli('resume');
  await until(() => did('start', 'a') === 1, 'Docker is back: it looks and repairs');
  dead = true; event(at('vpn'), 'start'); await until(() => /Docker does not answer/.test(notes()), 'no answers: one notice', 12000); dead = false;

  await scene('one container can not be read');
  add('vpn'); start('vpn', false); add('a', { parent: 'vpn' }); start('a', false); add('m', { parent: 'vpn', mute: true }); start('m', false); await cli('start'); again('vpn');
  await until(() => at('a').ns === at('vpn').ns, 'the others are still repaired'); ok(did('stop', 'm') === 0, 'that one is left'); calls = []; await quiet(600); ok(calls.length < 12, 'asked again ever more rarely: ' + calls.length + ' times in 10 minutes');

  await scene('off, and a broken settings file', { SERVICE: 'no' });
  o = await cli('start'); ok(/turned off/.test(o.out) && (await cli('status')).rc === 3, 'off: does not start');
  fs.writeFileSync(R + '/boot/config/plugins/unraid-jumpstart/settings.json', '{');
  add('vpn'); start('vpn', false); add('a', { parent: 'vpn' }); start('a', false); await cli('start'); again('vpn'); await quiet(60); ok(did('stop', 'a') === 0 && /Containers without a network/.test(notes()), 'broken: tells, restarts nothing');
  settings({}); await cli('reload'); await until(() => did('start', 'a') === 1, 'repaired and read again: restarts');
  await cli('stop'); ok((await cli('status')).rc === 3 && !fs.existsSync(RUN + '/control.sock'), 'stopped, nothing left');
  await unlisten();
  finish();
})();
