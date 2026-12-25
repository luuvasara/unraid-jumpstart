<?php
/* Requests of the page. Unraid checks the csrf_token of every POST before this file runs, and only of POST, so nothing
 * else is answered. */
header('Content-Type: application/json');
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') { http_response_code(405); echo '{"ok":false,"error":"POST only"}'; exit; }
require_once __DIR__ . '/page.php';
function js_answer(array $d): void { echo json_encode($d, JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR); }
/* [worked, what it printed] */
function js_exec(string $command): array {
  $p = @proc_open([js_p('/usr/local/bin/jumpstart'), $command], [['file', '/dev/null', 'r'], ['pipe', 'w'], ['redirect', 1]], $pipes);
  if (!is_resource($p)) return [false, 'the jumpstart command could not be started'];
  $out = trim((string)stream_get_contents($pipes[1]));
  fclose($pipes[1]);
  return [proc_close($p) === 0, $out];
}
switch ((string)($_POST['action'] ?? '')) {
  case 'view':
    js_answer(['ok' => true, 'view' => js_view()]);
    break;
  case 'save':
    $s = json_decode((string)($_POST['settings'] ?? ''), true);
    $c = json_decode((string)($_POST['containers'] ?? ''), true);
    if (!is_array($s) || !is_array($c)) { js_answer(['ok' => false, 'error' => 'The settings did not arrive. Nothing was saved.']); break; }
    $error = js_settings_write($s, $c);
    if ($error !== '') { js_answer(['ok' => false, 'error' => $error]); break; }
    $on = js_settings()[0]['SERVICE'] === 'yes';
    [$ok, $out] = js_exec(!$on ? 'stop' : (js_running() ? 'reload' : 'start'));
    js_answer($ok ? ['ok' => true, 'message' => $on ? 'Saved.' : 'Saved. Jump Start is off.', 'view' => js_view()] : ['ok' => false, 'error' => "Saved, but not in use yet: $out"]);
    break;
  default:
    js_answer(['ok' => false, 'error' => 'Unknown request.']);
}
