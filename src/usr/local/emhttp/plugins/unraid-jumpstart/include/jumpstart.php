<?php
/* Jump Start: what the daemon, the command and the pages share. Settings, a small Docker client, and the comparison of
 * network namespaces. Reads only, except js_settings_write().
 *
 * A container with the network setting "container:<parent>" joins the network namespace of its parent once, when it
 * starts. When the parent restarts, Docker gives the parent a new namespace and leaves the child in the old one, which
 * has only loopback. The ID of the parent stays the same, so comparing IDs does not show it; comparing the namespaces
 * of the two processes on the host does.
 *
 * When the parent is replaced instead (an update creates it anew), its ID does change. The child then stores the ID of a
 * container that no longer exists: it is cut off too, and Docker refuses to start it again. Only a new container with the
 * same settings helps. The settings come from the Unraid template of the child, which names its parent. */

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
const JS_NEW = '.jumpstart-new';   // a container with this at the end of its name is about to take the place of the one without
const JS_REFUSED_DAYS = 7;         // a stopped container that Docker refused to start is looked after for this long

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
  [$status, $body] = js_call('GET', $path);
  if ($status === 404) return false;
  $d = $status === 200 ? json_decode($body, true) : null;
  return is_array($d) ? $d : null;
}
/* Send a request that Docker answers at once, and wait for it: [HTTP status, body], status 0 without an answer */
function js_call(string $method, string $path): array {
  $s = js_http_send($method, $path);
  if (!$s) return [0, ''];
  $raw = '';
  $end = hrtime(true) + 10e9;
  while (!feof($s) && strlen($raw) < 32 << 20 && hrtime(true) < $end) {
    $d = @fread($s, 65536);
    if ($d === false || ($d === '' && stream_get_meta_data($s)['timed_out'])) break;
    $raw .= $d;
  }
  fclose($s);
  return js_http_answer($raw);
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
    'Unraid' => ($c['Labels']['net.unraid.docker.managed'] ?? '') === 'dockerman',
    'Stack' => (string)($c['Labels']['com.docker.compose.project'] ?? ''),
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
    'Created' => (string)($i['Created'] ?? ''),
    'Error' => (string)($s['Error'] ?? ''),
    'AutoRemove' => !empty($i['HostConfig']['AutoRemove']),
    'StopTimeout' => $i['Config']['StopTimeout'] ?? null,
    'StopSignal' => (string)($i['Config']['StopSignal'] ?? ''),
    'Known' => true,
  ];
}
/* The name of the container whose network the Unraid template of $name uses; '' when it uses none, null without a template.
 * The first template with this name counts, as in Unraid. */
function js_template_parent(string $name): ?string {
  $dir = js_p('/boot/config/plugins/dockerMan/templates-user');
  $files = [];
  if (is_dir($dir)) foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::LEAVES_ONLY, RecursiveIteratorIterator::CATCH_GET_CHILD) as $f => $i) {
    if ($i->isFile() && $i->getExtension() === 'xml' && $i->getBasename()[0] !== '.') $files[$f] = $i->getBasename('.xml');
  }
  natcasesort($files);
  foreach (array_keys($files) as $f) {
    $x = @simplexml_load_string((string)@file_get_contents($f, false, null, 0, 4 << 20), 'SimpleXMLElement', LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);
    if ($x === false || (string)$x->Name !== $name) continue;
    /* a network among the extra parameters replaces the one in its own field; text in quotes can only look like one */
    preg_match_all('/(?:[^\s"\']|"(?:\\\\.|[^"\\\\])*"|\'[^\']*\')+/', (string)$x->ExtraParams, $m);
    $net = trim((string)$x->Network);
    foreach ($m[0] as $i => $arg) {
      if (preg_match('/^--net(?:work)?(?:=(.*))?$/sD', $arg, $v) === 1) { $net = trim($v[1] ?? $m[0][$i + 1] ?? '', "\"'"); break; }
    }
    return preg_match('/^container:([A-Za-z0-9_.-]+)$/D', $net, $m) === 1 ? $m[1] : '';
  }
  return null;
}
/* For a container whose parent does not exist any more: the container that has the place of the parent now, as
 * ['NewParentId' => ID or null, 'Gone' => what to do about it when there is none] */
function js_new_parent(string $id, array $c, array $names): array {
  $gone = fn($why) => ['NewParentId' => null, 'Gone' => $why];
  if (!$c['Unraid']) return $gone($c['Stack'] !== '' ? "It belongs to the Compose stack {$c['Stack']}. Take that stack down and up again." : 'It was not created with an Unraid template. Create it again the way you created it.');
  $p = js_template_parent($c['Name']);
  if ($p === null) return $gone('It has no Unraid template any more. Create it again on the Docker page with Add Container.');
  if ($p === '') return $gone('Its Unraid template names another network now. On the Docker page open it with Edit and press Apply.');
  if (!isset($names[$p]) || $names[$p] === $id) return $gone("Its Unraid template names the container $p, which does not exist. Create $p again, or open this one with Edit on the Docker page and choose another network.");
  return ['NewParentId' => $names[$p], 'Gone' => ''];
}
/* Did Docker refuse the last start of this stopped container because its parent no longer exists? Someone wanted it to
 * run then. One that ended long ago is not brought back. */
function js_refused(array $c): bool { return js_ended_lately($c) && stripos($c['Error'], 'No such container') !== false; }
function js_ended_lately(array $c): bool { return $c['Known'] && !$c['Running'] && time() - max((int)strtotime($c['FinishedAt']), (int)strtotime($c['Created'])) < JS_REFUSED_DAYS * 86400; }   // one that never ran has no end
/* All containers as [full ID => js_short() or js_detail()], null when Docker did not say. Details only for the ones that
 * share a network, for the unhealthy ones, and for $also. 'ParentId' is '' when there is no parent, null when the parent
 * does not exist; then there are 'NewParentId' and 'Gone' too, and 'Refused': it is stopped but was meant to run. */
function js_load(array $also = []): ?array {
  $answer = js_get('/containers/json?all=1');
  if (!is_array($answer)) return null;
  $list = $names = $seen = [];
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
  $inspect = function (array $queue) use (&$list, &$seen) {
    while ($queue) {
      $id = array_pop($queue);
      if (isset($seen[$id]) || !isset($list[$id])) continue;
      $seen[$id] = true;
      $i = js_get("/containers/$id/json");
      if ($i === false) { unset($list[$id]); continue; }   // removed meanwhile
      if ($i !== null) $list[$id] = js_detail($i) + $list[$id];
      if (!empty($list[$id]['ParentId'])) $queue[] = $list[$id]['ParentId'];
    }
  };
  $queue = $also;
  foreach ($list as $id => $c) if (($c['Up'] && $c['Parent'] !== '') || $c['Health'] === 'unhealthy' || $c['ParentId'] === null) $queue[] = $id;
  $inspect($queue);
  foreach ($list as $id => $c) if (!empty($c['ParentId']) && !isset($list[$c['ParentId']])) $list[$id]['ParentId'] = null;
  $queue = [];
  foreach ($list as $id => $c) {
    if ($c['ParentId'] !== null) continue;
    $list[$id] = ['Refused' => js_refused($c)] + js_new_parent((string)$id, $c, $names) + $c;
    $queue[] = $list[$id]['NewParentId'];
  }
  $inspect(array_filter($queue));
  foreach ($list as $id => $c) if (isset($c['NewParentId']) && !isset($list[$c['NewParentId']])) $list[$id] = ['NewParentId' => null, 'Gone' => 'The container whose network it uses was just removed.'] + $c;
  return $list;
}
/* Network namespace of a process, like "net:[4026532621]"; empty when the process has ended */
function js_ns(int $pid): string { return $pid > 0 ? (string)@readlink(js_p("/proc/$pid/ns/net")) : ''; }

/* The network of a container, as ['state', 'by' => ID, 'direct' => bool].
 *   own      it does not use the network of another container
 *   ok       it is in the network that its parent has now
 *   lost     "by" restarted and took the network with it; "direct" when "by" is its own parent
 *   waiting  "by", whose network it uses, is not running
 *   replaced its parent was removed and created again, as "by"; a restart fails, it has to be created again too. Also when it
 *            is stopped, if it was meant to run. "direct" is false when that is so for a container between it and "by"
 *   gone     the parent no longer exists, and nothing says which container has its place; 'Gone' in the list has the advice
 *   down     it is not running itself
 *   unknown  Docker or the kernel did not say
 * In a chain (vpn <- proxy <- app) the network belongs to the top, vpn: app keeps it when only proxy stops. */
function js_network(string $id, array $list): array {
  $c = $list[$id];
  if ($c['Parent'] === '') return ['state' => 'own'];
  if (!$c['Up'] && empty($c['Refused'])) return ['state' => 'down'];
  if (!$c['Up']) return js_network_lost_parent($id, $id, $list);
  $own = $c['Known'] ? js_ns($c['Pid']) : '';
  if ($own === '') return ['state' => 'unknown'];
  /* the network of the host stays when a container that shares it stops */
  if ($own === js_ns(getmypid())) return ['state' => 'ok'];
  $seen = [];
  for ($top = $id; $list[$top]['Parent'] !== ''; $top = $list[$top]['ParentId']) {
    if (isset($seen[$top])) return ['state' => 'unknown'];
    $seen[$top] = true;
    if ($list[$top]['ParentId'] === null) return js_network_lost_parent($id, $top, $list);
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
/* The same for a container whose parent, or that of the container $top above it, no longer exists */
function js_network_lost_parent(string $id, string $top, array $list): array {
  $new = $list[$top]['NewParentId'] ?? null;
  if ($new === null) return ['state' => 'gone', 'by' => $top, 'direct' => $top === $id];
  if (!$list[$new]['Known']) return ['state' => 'unknown'];
  return ['state' => $list[$new]['Up'] ? 'replaced' : 'waiting', 'by' => $new, 'direct' => $top === $id];
}
/* Is Unraid, or Auto Update NG with Unraid's code, creating containers again right now? */
function js_updating(): bool {
  foreach (glob(js_p('/proc/[0-9]*'), GLOB_NOSORT) ?: [] as $d) {
    $c = (string)@file_get_contents("$d/cmdline", false, null, 0, 4096);
    if (preg_match('#/(update_container|rebuild_container|rebuild_dependents|update_containers)(\.php)?(\0|$)#', $c) === 1 && js_ours($d)) return true;
  }
  return false;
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
