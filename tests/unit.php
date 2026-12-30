<?php
/* Settings, HTTP answers and the comparison of networks, on a fake root with a fake /proc. */
$HERE = dirname(__DIR__);
$R = "$HERE/tests/.work/unit-root";
exec('rm -rf ' . escapeshellarg($R));
mkdir("$R/boot/config/plugins", 0755, true); mkdir("$R/proc", 0755, true); mkdir("$R/var/run", 0755, true);
putenv("JS_ROOT=$R");
require "$HERE/src/usr/local/emhttp/plugins/unraid-jumpstart/include/page.php";
$fail = $n = 0;
function ok($c, string $what): void { global $fail, $n; $n++; echo ($c ? 'ok   ' : 'FAIL ') . "$what\n"; if (!$c) $fail++; }

/* settings */
[$cfg, $cts, $p] = js_settings();
ok($cfg['LOST'] === 'restart' && $cfg['UNHEALTHY'] === 'notify' && $cts === [] && $p === '', 'no file: the defaults, without a message');
ok(js_settings_write(['STAY_UP' => '20'], ['db' => ['unhealthy' => 'restart'], '123' => ['lost' => 'off']]) === '', 'save');
[$cfg, $cts] = js_settings();
ok($cfg['STAY_UP'] === '20' && js_action('unhealthy', 'db', $cfg, $cts) === 'restart' && js_action('lost', 'db', $cfg, $cts) === 'restart' && js_action('lost', '123', $cfg, $cts) === 'off', 'read back, also a name of digits');
ok(js_settings_write([], ['db' => ['unhealthy' => '']]) === '' && !isset(js_settings()[1]['db']) && isset(js_settings()[1]['123']) && js_settings()[0]['STAY_UP'] === '20', 'a choice taken back is removed, the rest stays');
foreach ([['STAY_UP' => '4'], ['STAY_UP' => '1e2'], ['STAY_UP' => ' 20'], ['STAY_UP' => "20\n"], ['STAY_UP' => ''], ['STAY_UP' => 20], ['LOST' => 'x'], ['X' => 'yes'], ['UNHEALTHY' => 'restart']] as $bad)
  ok(js_settings_write($bad, []) !== '', 'refused: ' . json_encode($bad));
foreach ([['a/b' => ['lost' => 'off']], ["a\n" => ['lost' => 'off']], ['a' => ['lost' => 'x']], ['a' => ['x' => 'off']], ['a' => 'off']] as $bad)
  ok(js_settings_write([], $bad) !== '', 'refused: ' . json_encode($bad));
ok(js_settings()[0]['STAY_UP'] === '20' && count(js_settings()[1]) === 1, 'and nothing of it was saved');
file_put_contents(js_settings_file(), '{"settings":{"STAY_UP":"9999"},"containers":{"db":{"unhealthy":"bogus"}}}');
[$cfg, $cts, $p] = js_settings();
ok($cfg['STAY_UP'] === '10' && $cts['db']['unhealthy'] === 'notify' && strpos($p, 'STAY_UP') !== false && strpos($p, 'db') !== false, 'values that are not valid are named and not used');
foreach (['', '{"settings":'] as $broken) {
  file_put_contents(js_settings_file(), $broken);
  [$cfg, , $p] = js_settings();
  ok($cfg['LOST'] === 'notify' && $p !== '', 'a settings file that can not be read restarts nothing');
}
file_put_contents(js_settings_file(), '{"settings":');
ok(strpos(js_settings_write([], ['a' => ['lost' => 'off']]), 'so nothing was saved') !== false && file_get_contents(js_settings_file()) === '{"settings":', 'one choice is not saved over a file that can not be read');
ok(js_settings_write(array_map(fn($d) => $d[0], JS_SCHEMA), []) === '' && js_settings()[2] === '' && file_get_contents(dirname(js_settings_file()) . '/settings.damaged.json') === '{"settings":', 'all settings are, and the old file is kept');
$long = str_repeat('a', 64);
ok(js_short(['Id' => $long, 'Names' => ['/app/db', '/zdb']])['Name'] === 'zdb' && js_short(['Id' => $long, 'Names' => ['/x']])['Name'] === 'x' && js_short(['Id' => $long])['Name'] === 'aaaaaaaaaaaa', 'a name, also with links and without any');
unlink(js_settings_file());

/* HTTP */
ok(js_http_answer("HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\n[]") === [200, '[]'], 'answer');
ok(js_http_answer("HTTP/1.0 200 OK\r\nContent-Length: 3\r\n\r\n[]")[0] === 0 && js_http_answer("HTTP/1.0 204")[0] === 0 && js_http_answer('')[0] === 0, 'an answer that was cut is none');
ok(js_http_reason(409, '{"message":"a <b>\"x\"</b>\nc"}') === 'a b x /b c', 'the reason is plain text: ' . js_http_reason(409, '{"message":"a <b>\"x\"</b>\nc"}'));

/* networks (process ids that this script can't have itself) */
function ns(int $pid, string $ns): void { global $R; @mkdir("$R/proc/$pid/ns", 0755, true); @unlink("$R/proc/$pid/ns/net"); symlink("net:[$ns]", "$R/proc/$pid/ns/net"); }
function ct(string $name, int $pid, ?string $parent = '', bool $up = true, array $more = []): array { return $more + ['Name' => $name, 'Mode' => $parent === '' ? 'bridge' : "container:$parent", 'Parent' => $parent === '' ? '' : 'x', 'ParentId' => $parent, 'Up' => $up, 'Known' => true, 'Pid' => $pid]; }
ns(getmypid(), '1'); ns(9000010, '100'); ns(9000020, '100'); ns(9000030, '100'); ns(9000011, '101');
$l = ['v' => ct('vpn', 9000010), 'p' => ct('proxy', 9000020, 'v'), 'a' => ct('app', 9000030, 'p')];
ok(js_network('v', $l)['state'] === 'own' && js_network('p', $l)['state'] === 'ok' && js_network('a', $l)['state'] === 'ok', 'all in one network');
$l['v']['Pid'] = 9000011;
ok(js_network('p', $l) === ['state' => 'lost', 'by' => 'v', 'direct' => true], 'the top restarted: the next one is lost');
ok(js_network('a', $l) === ['state' => 'lost', 'by' => 'v', 'direct' => false], 'and the one below it, but not by its own parent');
ns(9000020, '101');
ok(js_network('p', $l)['state'] === 'ok' && js_network('a', $l) === ['state' => 'lost', 'by' => 'p', 'direct' => true], 'the middle one is back: now the last one is next');
$l['v']['Up'] = false;
ok(js_network('p', $l)['state'] === 'waiting' && js_network('p', $l)['by'] === 'v', 'the top is down: waiting for it');
$l['v']['Up'] = true; ns(9000030, '101'); $l['p']['Up'] = false;
ok(js_network('a', $l)['state'] === 'ok', 'only the middle one is down: the network is still there');
$l['a']['ParentId'] = null;
ok(js_network('a', $l) === ['state' => 'gone', 'by' => 'a', 'direct' => true], 'the parent was removed');
$l['a'] += ['Gone' => 'x', 'NewParentId' => 'n']; $l['n'] = ct('vpn', 9000011);
ok(js_network('a', $l) === ['state' => 'replaced', 'by' => 'n', 'direct' => true], 'the parent was replaced');
$l['b'] = ct('b', 9000030, 'a');
ok(js_network('b', $l) === ['state' => 'replaced', 'by' => 'n', 'direct' => false], 'and the one below it');
$l['a']['Up'] = false;
ok(js_network('a', $l) === ['state' => 'down'], 'stopped: down');
$l['a']['Refused'] = true;
ok(js_network('a', $l)['state'] === 'replaced', 'stopped because Docker refused to start it: replaced');
$l['n']['Up'] = false;
ok(js_network('a', $l) === ['state' => 'waiting', 'by' => 'n', 'direct' => true], 'the new parent does not run yet: waiting');
$l = ['v' => ct('v', 9000010), 'a' => ct('a', 9000099, 'v')];
ok(js_network('a', $l)['state'] === 'unknown', 'a process that just ended: not known');
$l = ['v' => ct('v', 9000011, '', true, ['Known' => false]), 'a' => ct('a', 9000020, 'v')]; ns(9000020, '100');
$l['v']['Pid'] = 0;
ok(js_network('a', $l)['state'] === 'unknown', 'Docker said nothing about the parent: not known');
ns(9000020, '1');
$l = ['v' => ct('v', 0, '', false), 'a' => ct('a', 9000020, 'v')];
ok(js_network('a', $l)['state'] === 'ok', 'the network of the server stays');
$l = ['a' => ct('a', 9000010, 'b'), 'b' => ct('b', 9000011, 'a')];
ok(js_network('a', $l)['state'] === 'unknown', 'a circle ends');

/* templates */
$dir = "$R/boot/config/plugins/dockerMan/templates-user"; @mkdir($dir, 0755, true);
$tpl = fn($file, $name, $net, $extra = '') => file_put_contents("$dir/$file", "<?xml version=\"1.0\"?><Container><Name>$name</Name><Network>$net</Network><ExtraParams>$extra</ExtraParams></Container>");
$tpl('my-a.xml', 'a', 'container:vpn'); $tpl('my-b.xml', 'b', 'none', "--cpus=1 --network 'container:vpn2' -e X=1"); $tpl('my-c.xml', 'c', 'br0'); $tpl('my-A.xml', 'A', 'container:x'); file_put_contents("$dir/my-0.xml", '<broken');
ok(js_template_parent('a') === 'vpn' && js_template_parent('A') === 'x', 'the network in a template, by the exact name');
ok(js_template_parent('b') === 'vpn2', 'and in its extra parameters');
mkdir("$dir/sub"); $tpl('sub/my-e.xml', 'e', 'container:vpn'); $tpl('my-f.xml', 'f', 'none', '--network  container:vpn3');
ok(js_template_parent('e') === 'vpn' && js_template_parent('f') === 'vpn3', 'a template in a folder, and two spaces');
$tpl('my-g.xml', 'g', 'container:vpn', "--env 'HELP=--network=container:x --network container:x' -e A=\"b --net=container:x\""); $tpl('my-h.xml', 'h', 'container:vpn', '--network=bridge'); $tpl('my-i.xml', 'i', 'container:vpn', '--network-alias=k');
ok(js_template_parent('g') === 'vpn' && js_template_parent('i') === 'vpn', 'text that only looks like a network');
ok(js_template_parent('h') === '', 'another network in the extra parameters');
ok(js_template_parent('c') === '' && js_template_parent('d') === null, 'another network, and no template');
$c = ['Name' => 'a', 'Unraid' => true, 'Stack' => ''];
ok(js_new_parent('1', $c, ['vpn' => 'n']) === ['NewParentId' => 'n', 'Gone' => ''], 'the container that has its name now');
ok(js_new_parent('1', $c, ['vpn' => '1'])['NewParentId'] === null && js_new_parent('1', $c, [])['Gone'] !== '', 'not itself, and none');
ok(strpos(js_new_parent('1', ['Unraid' => false, 'Stack' => 's'] + $c, ['vpn' => 'n'])['Gone'], 'Compose stack s') !== false, 'a Compose stack');

/* links */
ok(strpos(js_link('https://github.com/a/b?x=1&y=2#z', 'T'), 'href="https://github.com/a/b?x=1&amp;y=2#z"') !== false, 'an https link');
foreach (['javascript:alert(1)', 'http://a.b/', 'https://a.b/"x', "https://a.b/\n", '//a.b/', 'https://u@a.b/'] as $u) ok(strpos(js_link($u, 'T'), '<a') === false, 'no link: ' . json_encode($u));
ok(js_source_name('https://github.com/moby/moby/pull/22719#x') === 'moby/moby 22719' && js_source_name('https://docs.docker.com/a/') === 'docs.docker.com', 'names of sources');

/* the shipped timeline */
$t = js_read_json("$HERE/src/usr/local/emhttp/plugins/unraid-jumpstart/data/timeline.json");
$bad = 0; $before = '';
foreach ($t as $e) {
  foreach (['date', 'thread', 'kind', 'title', 'text', 'quote', 'who', 'url', 'state', 'checked'] as $k) if (!is_string($e[$k] ?? null) || ($e[$k] === '' && $k !== 'quote')) $bad++;
  if ($e['date'] < $before || strpos(js_link($e['url'], 'x'), '<a') === false || !in_array($e['thread'], ['health', 'network'], true)) $bad++;
  $before = $e['date'];
}
ok(count($t) >= 15 && $bad === 0, count($t) . ' timeline entries, complete, sorted, with https links');
$s = js_read_json("$HERE/src/usr/local/emhttp/plugins/unraid-jumpstart/data/summary.json");
ok(count(array_filter($s, 'is_array')) === 3, 'three summaries');
echo "$n checks, $fail failed\n";
exit($fail ? 1 : 0);
