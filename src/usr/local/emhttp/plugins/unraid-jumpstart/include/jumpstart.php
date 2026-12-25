<?php
/* Jump Start: what the daemon, the command and the pages share. Settings, a small Docker client, and the comparison of
 * network namespaces. Reads only, except js_settings_write().
 *
 * A container with the network setting "container:<parent>" joins the network namespace of its parent once, when it
 * starts. When the parent restarts, Docker gives the parent a new namespace and leaves the child in the old one, which
 * has only loopback. The ID of the parent stays the same, so comparing IDs does not show it; comparing the namespaces
 * of the two processes on the host does. */

const JS_ID = 'unraid-jumpstart';
/* key => [default, type, lowest, highest] or [default, choices] */
const JS_SCHEMA = [
  'SERVICE'           => ['yes', ['yes', 'no']],
  'LOST'              => ['restart', ['restart', 'notify', 'off']],
  'STAY_UP'           => ['10', 'int', 5, 600],
  'REPAIR_NOTICE'     => ['yes', ['yes', 'no']],
  'UNHEALTHY'         => ['notify', ['notify', 'off']],
  'UNHEALTHY_MINUTES' => ['5', 'int', 1, 1440],
  'MAX_RESTARTS'      => ['3', 'int', 1, 20],
  'WINDOW_MINUTES'    => ['60', 'int', 10, 1440],
];
/* per container; '' = the setting above */
const JS_CHOICES = ['lost' => ['', 'restart', 'notify', 'off'], 'unhealthy' => ['', 'notify', 'restart', 'off']];
const JS_NAME_RE = '/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/D';
const JS_HISTORY = 200;

/* JS_ROOT: a directory in place of / for the tests */
function js_p(string $path): string { return (string)getenv('JS_ROOT') . $path; }
function js_run(string $file = ''): string { return js_p('/var/run/' . JS_ID) . ($file === '' ? '' : "/$file"); }
function js_settings_file(): string { return js_p('/boot/config/plugins/' . JS_ID . '/settings.json'); }

/* ---------- files ---------- */
function js_read_json(string $file): ?array {
  if (!is_file($file)) return null;
  $d = json_decode((string)@file_get_contents($file, false, null, 0, 4 << 20), true);
  return is_array($d) ? $d : null;
}
function js_write_json(string $file, array $data): bool {
  $text = json_encode($data, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PRETTY_PRINT);
  if ($text === false) return false;
  $dir = dirname($file);
  if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) return false;
  $tmp = "$file.new" . getmypid();
  if (@file_put_contents($tmp, "$text\n") !== strlen($text) + 1 || !@rename($tmp, $file)) { @unlink($tmp); return false; }
  return true;
}

/* ---------- settings ---------- */
function js_valid(string $key, $value): bool {
  $s = JS_SCHEMA[$key] ?? null;
  if ($s === null || !is_string($value)) return false;
  if (is_array($s[1])) return in_array($value, $s[1], true);
  return preg_match('/^(0|[1-9][0-9]{0,5})$/D', $value) === 1 && (int)$value >= $s[2] && (int)$value <= $s[3];
}
/* [settings, containers => [name => ['lost', 'unhealthy']], problem or ''].
 * A file that can't be read is not "the defaults": a container that must not be restarted could be named in it. Nothing
 * is restarted then, only reported. */
function js_settings(): array {
  $cfg = array_map(fn($s) => $s[0], JS_SCHEMA);
  $file = js_settings_file();
  if (!file_exists($file)) return [$cfg, [], ''];
  $d = js_read_json($file);
  if ($d === null) {
    $cfg['LOST'] = 'notify';
    return [$cfg, [], "The settings file $file can't be read. Until then Jump Start restarts nothing and only tells you. Press Apply on the Settings tab to write it anew. The choices per container then start empty, and the old file is kept as settings.damaged.json."];
  }
  $bad = [];
  foreach ((array)($d['settings'] ?? []) as $k => $v) {
    if (js_valid((string)$k, $v)) $cfg[$k] = $v; elseif (isset(JS_SCHEMA[$k])) $bad[] = $k;
  }
  $cts = [];
  foreach ((array)($d['containers'] ?? []) as $name => $c) {
    $name = (string)$name;
    if (preg_match(JS_NAME_RE, $name) !== 1 || !is_array($c)) continue;
    foreach (JS_CHOICES as $k => $choices) {
      $v = $c[$k] ?? '';
      if (in_array($v, $choices, true)) $cts[$name][$k] = $v;
      else { $cts[$name][$k] = 'notify'; $bad[] = "$name ($k)"; }
    }
  }
  return [$cfg, $cts, $bad ? 'Not valid in the settings file, so not used: ' . implode(', ', $bad) . '.' : ''];
}
/* Change some settings and some containers, keep the rest. Returns '' or what went wrong. */
function js_settings_write(array $settings, array $containers): string {
  $file = js_settings_file();
  $dir = dirname($file);
  if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) return "Can't create $dir.";
  if (!is_dir(js_run())) @mkdir(js_run(), 0755, true);
  $lock = @fopen(js_run('settings.lock'), 'ce');
  if (!$lock || !flock($lock, LOCK_EX)) return "Can't lock the settings.";
  $bad = [];
  foreach ($settings as $k => $v) if (!js_valid((string)$k, $v)) $bad[] = (string)$k;
  foreach ($containers as $name => $c) {
    if (preg_match(JS_NAME_RE, (string)$name) !== 1 || !is_array($c)) { $bad[] = 'a container name'; continue; }
    foreach ($c as $k => $v) if (!isset(JS_CHOICES[$k]) || !in_array($v, JS_CHOICES[$k], true)) $bad[] = "$name";
  }
  if ($bad) return 'Not valid: ' . implode(', ', array_slice(array_unique($bad), 0, 10)) . '. Nothing was saved.';
  if (file_exists($file) && js_read_json($file) === null) {
    /* the choices in it can't be kept, so this must not happen by the way */
    if (array_diff_key(JS_SCHEMA, $settings)) return "The settings file can't be read, so nothing was saved. Press Apply on the Settings tab first: that writes the file anew.";
    if (!@copy($file, "$dir/settings.damaged.json")) return "The settings file can't be read, and no copy of it could be kept. Nothing was saved.";
  }
  [$cfg, $cts] = js_settings();
  $cfg = array_merge($cfg, $settings);
  foreach ($containers as $name => $c) {
    $cts[$name] = array_merge(['lost' => '', 'unhealthy' => ''], $cts[$name] ?? [], $c);
    if ($cts[$name] === ['lost' => '', 'unhealthy' => '']) unset($cts[$name]);
  }
  ksort($cts);
  return js_write_json($file, ['settings' => $cfg, 'containers' => (object)$cts]) ? '' : "Can't write $file.";
}
function js_action(string $kind, string $name, array $cfg, array $cts): string {
  $own = $cts[$name][$kind] ?? '';
  return $own !== '' ? $own : $cfg[$kind === 'lost' ? 'LOST' : 'UNHEALTHY'];
}

/* Does this file belong to the user this runs as (root on a server)? */
function js_ours(string $path): bool { return @fileowner($path) === posix_geteuid(); }
function js_notify(string $about, string $subject, string $text, string $level = 'warning'): bool {
  /* in the background: a mail program can take long */
  $p = @proc_open(['setsid', '-f', js_p('/usr/local/emhttp/webGui/scripts/notify'), '-e', "Jump Start - $about", '-s', js_text($subject), '-d', js_text($text, 900), '-i', $level, '-l', '/Settings/JumpStart'],
    [['file', '/dev/null', 'r'], ['file', '/dev/null', 'w'], ['file', '/dev/null', 'w']], $pipes);
  return is_resource($p) && proc_close($p) === 0;
}

/* ---------- Docker ---------- */
/* Send a request; the answer is read later with js_http_answer(). HTTP/1.0: Docker closes the connection at the end. */
function js_http_send(string $method, string $path) {
  $s = @stream_socket_client('unix://' . js_p('/var/run/docker.sock'), $errno, $error, 5);
  if (!$s) return null;
  stream_set_timeout($s, 5);
  $r = "$method $path HTTP/1.0\r\nHost: docker\r\nContent-Length: 0\r\n\r\n";
  if (@fwrite($s, $r) !== strlen($r)) { fclose($s); return null; }
  return $s;
}
/* [HTTP status, body]; status 0 when the answer is not complete */
function js_http_answer(string $raw): array {
  $at = strpos($raw, "\r\n\r\n");
  if ($at === false || preg_match('#^HTTP/1\.[01] ([0-9]{3})#', $raw, $m) !== 1) return [0, ''];
  $body = substr($raw, $at + 4);
  if (preg_match('/\r\nContent-Length: *([0-9]+)/i', substr($raw, 0, $at), $l) === 1 && strlen($body) < (int)$l[1]) return [0, ''];
  return [(int)$m[1], $body];
}
/* The reason in an error answer of Docker, as plain text */
function js_http_reason(int $status, string $body): string {
  $d = json_decode($body, true);
  $text = is_array($d) && is_string($d['message'] ?? null) ? $d['message'] : '';
  return $text !== '' ? js_text($text) : ($status ? "Docker answered HTTP $status" : 'no answer from Docker');
}
/* GET: the decoded answer, false when it does not exist (404), null when Docker did not answer or answered with an
 * error. The last two are not the same: a container Docker says nothing about can still need its network back. */
function js_get(string $path) {
  $s = js_http_send('GET', $path);
  if (!$s) return null;
  $raw = '';
  $end = hrtime(true) + 10e9;
  while (!feof($s) && strlen($raw) < 32 << 20 && hrtime(true) < $end) {
    $d = @fread($s, 65536);
    if ($d === false || ($d === '' && stream_get_meta_data($s)['timed_out'])) break;
    $raw .= $d;
  }
  fclose($s);
  [$status, $body] = js_http_answer($raw);
  if ($status === 404) return false;
  $d = $status === 200 ? json_decode($body, true) : null;
  return is_array($d) ? $d : null;
}
/* Text from Docker or a file name, safe to show in a log line and in a notification that a mail program may render */
function js_text(string $s, int $max = 300): string {
  $s = trim((string)preg_replace('/[\x00-\x20\x7f<>"`\\\\]+/', ' ', $s));
  return strlen($s) > $max ? substr($s, 0, $max - 3) . '...' : $s;
}

/* ---------- containers ---------- */
/* What the list of Docker says about a container */
function js_short(array $c): array {
  /* with --link there is an entry "/app/db" for each link too */
  $own = array_values(array_filter((array)($c['Names'] ?? []), fn($n) => is_string($n) && strpos(ltrim($n, '/'), '/') === false));
  $mode = (string)($c['HostConfig']['NetworkMode'] ?? '');
  $status = (string)($c['Status'] ?? '');
  $state = (string)($c['State'] ?? '');
  return [
    'Name' => ltrim($own[0] ?? substr($c['Id'], 0, 12), '/'),
    'Mode' => $mode,
    'Parent' => strncmp($mode, 'container:', 10) === 0 ? substr($mode, 10) : '',
    'State' => $state,
    'Up' => $state === 'running' || $state === 'paused',
    'Paused' => $state === 'paused',
    'Health' => preg_match('/\((?:health: )?(unhealthy|healthy|starting)\)/', $status, $m) === 1 ? $m[1] : 'none',
    'Status' => $status,
    'Pid' => 0, 'StartedAt' => '', 'Known' => false,
  ];
}
/* What "inspect" adds */
function js_detail(array $i): array {
  $s = $i['State'] ?? [];
  $mode = (string)($i['HostConfig']['NetworkMode'] ?? '');
  $running = !empty($s['Running']);
  return [
    'Name' => ltrim((string)($i['Name'] ?? ''), '/'),
    'Mode' => $mode,
    'Parent' => strncmp($mode, 'container:', 10) === 0 ? substr($mode, 10) : '',
    'State' => (string)($s['Status'] ?? ''),
    /* a container that waits for its next automatic restart is "Running" without a process */
    'Up' => $running && !empty($s['Pid']) && empty($s['Restarting']),
    'Running' => $running,
    'Paused' => !empty($s['Paused']),
    'Health' => (string)($s['Health']['Status'] ?? 'none') ?: 'none',
    'Pid' => (int)($s['Pid'] ?? 0),
    'StartedAt' => (string)($s['StartedAt'] ?? ''),
    'FinishedAt' => (string)($s['FinishedAt'] ?? ''),
    'Error' => (string)($s['Error'] ?? ''),
    'AutoRemove' => !empty($i['HostConfig']['AutoRemove']),
    'StopTimeout' => $i['Config']['StopTimeout'] ?? null,
    'StopSignal' => (string)($i['Config']['StopSignal'] ?? ''),
    'Known' => true,
  ];
}
/* All containers as [full ID => js_short() or js_detail()], null when Docker did not say. Details only for the ones that
 * share a network, for the unhealthy ones, and for $also. 'ParentId' is '' when there is no parent, null when the parent
 * does not exist. */
function js_load(array $also = []): ?array {
  $answer = js_get('/containers/json?all=1');
  if (!is_array($answer)) return null;
  $list = $names = [];
  foreach ($answer as $c) {
    if (!is_array($c) || !is_string($c['Id'] ?? null)) return null;
    $list[$c['Id']] = js_short($c);
    $names[$list[$c['Id']]['Name']] = $c['Id'];
  }
  /* Docker stores the ID of the parent, or its name when it did not exist yet at the time the child was created */
  foreach ($list as $id => $c) {
    $p = $c['Parent'];
    $list[$id]['ParentId'] = $p === '' ? '' : (isset($list[$p]) ? $p : ($names[$p] ?? null));
  }
  $queue = $also;
  foreach ($list as $id => $c) if (($c['Up'] && $c['Parent'] !== '') || $c['Health'] === 'unhealthy') $queue[] = $id;
  $seen = [];
  while ($queue) {
    $id = array_pop($queue);
    if (isset($seen[$id]) || !isset($list[$id])) continue;
    $seen[$id] = true;
    $i = js_get("/containers/$id/json");
    if ($i === false) { unset($list[$id]); continue; }   // removed meanwhile
    if ($i !== null) $list[$id] = js_detail($i) + $list[$id];
    if (!empty($list[$id]['ParentId'])) $queue[] = $list[$id]['ParentId'];
  }
  foreach ($list as $id => $c) if (!empty($c['ParentId']) && !isset($list[$c['ParentId']])) $list[$id]['ParentId'] = null;
  return $list;
}
/* Network namespace of a process, like "net:[4026532621]"; empty when the process has ended */
function js_ns(int $pid): string { return $pid > 0 ? (string)@readlink(js_p("/proc/$pid/ns/net")) : ''; }

/* The network of a container, as ['state', 'by' => ID, 'direct' => bool].
 *   own      it does not use the network of another container
 *   ok       it is in the network that its parent has now
 *   lost     "by" restarted and took the network with it; "direct" when "by" is its own parent
 *   waiting  "by", whose network it uses, is not running
 *   gone     the parent no longer exists under the ID that Docker stored
 *   down     it is not running itself
 *   unknown  Docker or the kernel did not say
 * In a chain (vpn <- proxy <- app) the network belongs to the top, vpn: app keeps it when only proxy stops. */
function js_network(string $id, array $list): array {
  $c = $list[$id];
  if ($c['Parent'] === '') return ['state' => 'own'];
  if (!$c['Up']) return ['state' => 'down'];
  $own = $c['Known'] ? js_ns($c['Pid']) : '';
  if ($own === '') return ['state' => 'unknown'];
  /* the network of the host stays when a container that shares it stops */
  if ($own === js_ns(getmypid())) return ['state' => 'ok'];
  $seen = [];
  for ($top = $id; $list[$top]['Parent'] !== ''; $top = $list[$top]['ParentId']) {
    if (isset($seen[$top])) return ['state' => 'unknown'];
    $seen[$top] = true;
    if ($list[$top]['ParentId'] === null) return ['state' => 'gone', 'by' => $top, 'direct' => $top === $id];
  }
  if ($list[$top]['Up'] && $own === js_ns($list[$top]['Pid'])) return ['state' => 'ok'];
  for ($x = $id; $list[$x]['Parent'] !== ''; $x = $y) {
    $y = $list[$x]['ParentId'];
    if (!$list[$y]['Known']) return ['state' => 'unknown'];
    if (!$list[$y]['Up']) return ['state' => 'waiting', 'by' => $y, 'direct' => $x === $id];
    $old = js_ns($list[$x]['Pid']);
    $new = js_ns($list[$y]['Pid']);
    if ($old === '' || $new === '') return ['state' => 'unknown'];   // one of them ended just now
    if ($old !== $new) return ['state' => 'lost', 'by' => $y, 'direct' => $x === $id];
  }
  return ['state' => 'unknown'];
}
/* Does Unraid itself reconnect such containers? Then this plugin leaves it to Unraid. */
function js_unraid_does_it(): bool { return is_file(js_p('/usr/local/emhttp/plugins/dynamix.docker.manager/scripts/network_dependents')); }

/* ---------- daemon ---------- */
/* The daemon holds this lock for its whole life. null = not known. */
function js_running(): ?bool {
  if (!is_file(js_run('lock'))) return false;
  $h = @fopen(js_run('lock'), 're');
  if (!$h) return null;
  $free = flock($h, LOCK_SH | LOCK_NB);
  fclose($h);
  return !$free;
}
/* Send one command to the daemon and return its answer, null when it did not answer within $wait seconds */
function js_control(string $command, float $wait = 5): ?string {
  $s = @stream_socket_client('unix://' . js_run('control.sock'), $errno, $error, 2);
  if (!$s) return null;
  @fwrite($s, "$command\n");
  stream_set_timeout($s, (int)$wait, (int)(fmod($wait, 1) * 1e6));
  $a = fgets($s, 1024);
  fclose($s);
  return $a === false ? null : trim($a);
}
