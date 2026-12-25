<?php
/* Renders the tabs on a fake root whose Docker socket has nobody behind it, then with rows and a hostile history put
 * in, and writes the HTML for dom-test.js. A PHP warning fails the test. */
$HERE = dirname(__DIR__);
$R = "$HERE/tests/.work/unit-root";
putenv("JS_ROOT=$R");
$docroot = "$HERE/src/usr/local/emhttp";
$fail = 0;
set_error_handler(function ($no, $str, $file, $line) { global $fail; if (!(error_reporting() & $no)) return true; fwrite(STDERR, "FAIL php: $str at $file:$line\n"); $fail++; return true; });
@mkdir("$R/var/run/unraid-jumpstart", 0755, true);
$evil = '</script><img src=x onerror=alert(1)>';
$h = [['time' => 1798190000, 'name' => 'web', 'what' => 'restarted', 'why' => 'vpn, whose network it uses, restarted and left it without a connection.', 'ok' => true], ['time' => 1798189000, 'name' => 'db', 'what' => 'failed', 'why' => $evil, 'ok' => false]];
file_put_contents("$R/var/run/unraid-jumpstart/state.json", json_encode(['wait' => [], 'last' => ['web' => $h[0]], 'history' => $h]));
$html = '';
foreach (['JumpStart', 'JumpStartContainers', 'JumpStartSettings', 'JumpStartHistory', 'JumpStartTimeline'] as $p) {
  $parts = explode("\n---\n", file_get_contents("$docroot/plugins/unraid-jumpstart/$p.page"), 2);
  if (!preg_match('/^Menu="/m', $parts[0]) || !preg_match('/^Title="/m', $parts[0])) { echo "FAIL $p: header\n"; $fail++; }
  file_put_contents("$HERE/tests/.work/page-$p.php", $parts[1] ?? '');
  ob_start();
  include "$HERE/tests/.work/page-$p.php";
  $out = ob_get_clean();
  $html .= "<!-- $p -->\n$out\n";
  echo "ok   $p renders (" . strlen($out) . " bytes)\n";
}
if (strpos($html, '<img') !== false || substr_count($html, '</script>') !== substr_count($html, '<script')) { echo "FAIL a value reached the HTML unescaped\n"; $fail++; } else echo "ok   hostile values are escaped\n";
file_put_contents("$HERE/tests/.work/pages.html", $html);
exit($fail ? 1 : 0);
