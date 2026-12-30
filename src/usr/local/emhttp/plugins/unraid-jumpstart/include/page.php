<?php
/* What the tabs of Jump Start show. Reads only. */
require_once __DIR__ . '/jumpstart.php';
function js_h($s): string { return htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }
function js_embed(string $id, $data): string {
  return '<script type="application/json" id="' . js_h($id) . '">' . json_encode($data, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR) . '</script>';
}
function js_head(): string {
  $v = substr(md5((string)@md5_file(__DIR__ . '/../assets/jumpstart.js') . @md5_file(__DIR__ . '/../assets/jumpstart.css')), 0, 10);
  return '<link rel="stylesheet" href="/plugins/unraid-jumpstart/assets/jumpstart.css?v=' . $v . '"><script defer src="/plugins/unraid-jumpstart/assets/jumpstart.js?v=' . $v . '"></script>';
}
/* Only links that begin with https:// */
function js_link(string $url, string $text): string {
  if (preg_match('#^https://[a-z0-9.-]+/[^\s"<>]*$#iD', $url) !== 1) return js_h($text);
  return '<a href="' . js_h($url) . '" target="_blank" rel="noopener noreferrer">' . js_h($text) . '<span class="js-sr"> (opens in a new tab)</span></a>';
}
/* A short name for a source: "moby/moby 28400", "docs.docker.com" */
function js_source_name(string $url): string {
  if (preg_match('#^https://github\.com/([\w.-]+/[\w.-]+)/(?:issues|pull)/([0-9]+)#', $url, $m) === 1) return "$m[1] $m[2]";
  if (preg_match('#^https://github\.com/([\w.-]+/[\w.-]+)#', $url, $m) === 1) return $m[1];
  return (string)parse_url($url, PHP_URL_HOST);
}
function js_network_text(string $id, array $list, array $n): string {
  $c = $list[$id];
  if ($n['state'] === 'own') return ['host' => 'The network of the server (host)', 'none' => 'None'][$c['Mode']] ?? 'Its own (' . ($c['Mode'] === 'default' || $c['Mode'] === '' ? 'bridge' : $c['Mode']) . ')';
  $p = !empty($c['ParentId']) ? $list[$c['ParentId']]['Name'] : '';
  $of = $p !== '' ? "Uses the network of $p." : 'Uses the network of a container that no longer exists.';
  $by = isset($n['by']) && isset($list[$n['by']]) ? $list[$n['by']]['Name'] : '';
  switch ($n['state']) {
    case 'ok': return "$of Connected to it.";
    case 'lost': return "$of Cut off: $by restarted and has a new network.";
    case 'replaced': return ($n['direct'] ? "Used the network of $by." : 'Uses the network of another container.') . " Cut off: $by was replaced and has a new network.";
    case 'waiting': return "$of Cut off: $by is not running.";
    case 'unknown': return "$of Not known whether it is connected.";
  }
  return $of;
}
/* One read for all tabs of a page load */
function js_view(): array {
  static $d = null;
  if ($d !== null) return $d;
  [$cfg, $cts, $problem] = js_settings();
  $state = js_read_json(js_run('state.json')) ?? [];
  $running = js_running();
  $list = js_load();
  $rows = [];
  $names = array_column($list ?? [], 'Name');
  foreach ($list ?? [] as $id => $c) {
    $name = $c['Name'];
    if (substr($name, -strlen(JS_NEW)) === JS_NEW && $c['State'] === 'created') {
      $name = substr($name, 0, -strlen(JS_NEW));
      if (in_array($name, $names, true)) continue;   // about to take the place of this one
    }
    $n = js_network($id, $list);
    $rows[] = [
      'name' => $name, 'state' => $c['State'], 'up' => $c['Up'],
      'health' => !$c['Up'] ? 'off' : ($c['Paused'] ? 'paused' : $c['Health']),
      'shares' => $c['Parent'] !== '', 'net' => $n['state'], 'network' => js_network_text($id, $list, $n),
      'lost' => $cts[$name]['lost'] ?? '', 'unhealthy' => $cts[$name]['unhealthy'] ?? '',
      'wait' => $running ? (string)($state['wait'][$name] ?? '') : '', 'last' => $state['last'][$name] ?? null,
    ];
  }
  /* what needs attention first, then those that share a network, then the rest */
  $rank = fn($r) => in_array($r['net'], ['lost', 'waiting', 'replaced', 'gone'], true) || $r['health'] === 'unhealthy' ? 0 : ($r['shares'] ? 1 : ($r['up'] ? 2 : 3));
  usort($rows, fn($a, $b) => [$rank($a), strtolower($a['name'])] <=> [$rank($b), strtolower($b['name'])]);
  return $d = ['time' => time(), 'cfg' => $cfg, 'problem' => $problem, 'running' => $running, 'docker' => $list !== null, 'unraid' => js_unraid_does_it(),
    'rows' => $rows, 'history' => array_values((array)($state['history'] ?? []))];
}
