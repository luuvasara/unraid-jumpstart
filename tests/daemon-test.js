/* The real daemon and command against a stand-in for Docker: an HTTP server on a socket in a fake root, with containers,
 * network namespaces (links in a fake /proc) and events. JS_SPEED=20 makes the daemon's time run 20 times as fast.
 * What Docker itself does (which events a stop sends, and when) was taken from a real one. */
'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), { spawnSync, execFileSync } = require('child_process');
const HERE = path.join(__dirname, '..'), REAL = path.join(HERE, 'tests/.work/daemon-root');
/* the path of a socket can have 107 characters, so the root is reached through a short link */
const TMP = fs.mkdtempSync(path.join(require('os').tmpdir(), 'js-')), R = path.join(TMP, 'r');
fs.symlinkSync(REAL, R);
const SPEED = 20, RUN = path.join(R, 'var/run/unraid-jumpstart'), CLI = path.join(R, 'usr/local/bin/jumpstart');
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
const did = (what, name) => calls.filter(c => c === what + ':' + name).length;
function event(c, action, attrs = {}) {
  nano += 1000n;
  const e = JSON.stringify({ Type: 'container', Action: action, Actor: { ID: c.id, Attributes: Object.assign({ name: c.name }, attrs) }, time: Number(nano / 1000000000n) }).slice(0, -1) + ',"timeNano":' + nano + '}\n';
  streams.forEach(s => s.write(e));
}
function add(name, o = {}) { C[id(name)] = Object.assign({ id: id(name), name, parent: '', running: false, paused: false, health: 'none', slow: 0, startFails: 0, autoRemove: false, finished: '', pid: 0 }, o); return at(name); }
function start(name, tell = true) {
  const c = at(name);
  c.running = true; c.pid = ++pid; c.started = new Date().toISOString() + '-' + pid;
  const up = c.parent ? C[id(c.parent)] : null;
  c.ns = up ? up.ns : ++netns;
  fs.mkdirSync(`${R}/proc/${c.pid}/ns`, { recursive: true });
  fs.symlinkSync(`net:[${c.ns}]`, `${R}/proc/${c.pid}/ns/net`);
  if (tell) event(c, 'start');
}
function end(name) { const c = at(name); fs.rmSync(`${R}/proc/${c.pid}`, { recursive: true, force: true }); c.running = false; c.pid = 0; c.finished = new Date().toISOString() + '-' + pid; event(c, 'die', { exitCode: '0' }); }
function again(name) { end(name); start(name); }   // it restarts by itself
function signal(name, s) { event(at(name), 'kill', { signal: String(s) }); }
const health = (name, h) => { at(name).health = h; event(at(name), 'health_status: ' + h); };
const stateOf = c => ({ Status: c.running ? 'running' : 'exited', Running: c.running, Paused: c.paused, Restarting: false, Pid: c.pid, StartedAt: c.started || '', FinishedAt: c.finished, Error: '', Health: c.health === 'none' ? undefined : { Status: c.health } });
function answer(q, r) {
  const u = new URL(q.url, 'http://x'), p = u.pathname;
  const send = (code, d) => { const b = d === undefined ? '' : JSON.stringify(d); r.writeHead(code, { 'Content-Length': Buffer.byteLength(b) }); r.end(b); };
  if (dead) return send(500, { message: 'out of order' });
  if (p === '/events') { r.writeHead(200); r.flushHeaders(); streams.push(r); r.on('close', () => { streams = streams.filter(s => s !== r); }); return undefined; }
  calls.push('list');
  if (p === '/containers/json') return send(200, Object.values(C).map(c => ({ Id: c.id, Names: ['/' + c.name], State: c.paused ? 'paused' : (c.running ? 'running' : 'exited'), Status: c.running ? 'Up 5 minutes' + (c.paused ? ' (Paused)' : ({ none: '', starting: ' (health: starting)' }[c.health] ?? ` (${c.health})`)) : 'Exited (0)', HostConfig: { NetworkMode: c.parent ? 'container:' + id(c.parent) : 'bridge' } })));
  calls.pop();
  const m = p.match(/^\/containers\/([0-9a-f]+)\/(json|stop|start|restart)$/), c = m && C[m[1]];
  if (!c) return send(404, { message: 'No such container' });
  if (m[2] === 'json') return c.mute ? send(500, { message: 'no' }) : send(200, { Id: c.id, Name: '/' + c.name, State: stateOf(c), HostConfig: { NetworkMode: c.parent ? 'container:' + id(c.parent) : 'bridge', AutoRemove: c.autoRemove }, Config: { StopTimeout: c.timeout } });
  calls.push(m[2] + ':' + c.name);
  if (m[2] === 'stop') { if (!c.running) return send(304); signal(c.name, 15); setTimeout(() => { if (c.running) end(c.name); send(204); }, c.slow); return undefined; }
  if (m[2] === 'restart') { signal(c.name, 15); end(c.name); start(c.name); return send(204); }
  if (c.running) return send(304);
  if (c.startFails > 0) { c.startFails--; return send(500, { message: 'cannot join network <b>x</b>' }); }
  start(c.name);
  return send(204);
}
const listen = () => new Promise(r => { server = http.createServer(answer); server.listen(R + '/var/run/docker.sock', r); });
async function unlisten() { streams.forEach(s => s.destroy()); server.closeAllConnections(); await new Promise(r => server.close(r)); fs.rmSync(R + '/var/run/docker.sock', { force: true }); }
const cli = (...a) => new Promise(r => { require('child_process').execFile('php', [CLI, ...a], { env }, (e, out, err) => r({ rc: e ? e.code : 0, out: (out + err).trim() })); });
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

(async () => {
  await listen();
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
  console.log(`${n} checks, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
