<?php
/* The order of the steps in the .plg: nothing is stopped or deleted before the package is downloaded and checked. */
$x = simplexml_load_file(dirname(__DIR__) . '/unraid-jumpstart.plg', null, LIBXML_NOENT | LIBXML_NOCDATA);
$seen = []; $fail = 0;
function ok(bool $c, string $what): void { global $fail; if (!$c) $fail++; echo $c ? 'ok   ' : 'FAIL ', $what, "\n"; }
foreach ($x->FILE as $f) if ((string)$f['Method'] !== 'remove') $seen[] = $f;
$pkg = null; foreach ($seen as $k => $f) if ((string)$f->URL !== '') $pkg = $k;
ok($pkg !== null && (string)$seen[$pkg]->MD5 !== '' && (string)$seen[$pkg]['Run'] === '', '.plg: the package is only downloaded, with a checksum');
$bad = false; foreach (array_slice($seen, 0, (int)$pkg) as $f) if (preg_match('/jumpstart stop|\brm\b|removepkg|upgradepkg/', (string)$f->INLINE)) $bad = true;
ok(!$bad, '.plg: nothing is stopped or deleted before that');
$after = ''; foreach (array_slice($seen, (int)$pkg + 1) as $f) $after .= $f->INLINE;
$at = array_map(fn($w) => strpos($after, $w), ['jumpstart stop', 'if ! upgradepkg', 'rm -f "$f"', "\n/usr/local/bin/jumpstart start"]);
$sorted = $at; sort($sorted);
ok(!in_array(false, $at, true) && $at === $sorted, '.plg: then stop, install, drop older packages, start');
exit($fail ? 1 : 0);
