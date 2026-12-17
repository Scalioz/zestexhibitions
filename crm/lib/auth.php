<?php
require_once __DIR__ . '/db.php';

function start_session() {
  if (session_status() === PHP_SESSION_ACTIVE) return;
  $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
  session_name('zestcrm');
  session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'httponly' => true, 'secure' => $https, 'samesite' => 'Lax']);
  session_start();
  if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(16));
  // auto-logout after 10 hours idle
  if (!empty($_SESSION['uid']) && time() - ($_SESSION['seen'] ?? time()) > 36000) { $_SESSION = []; session_destroy(); start_session(); }
  $_SESSION['seen'] = time();
}

function current_user() {
  static $u = false;
  if ($u !== false) return $u;
  start_session();
  $u = null;
  if (!empty($_SESSION['uid'])) {
    $u = one('SELECT * FROM ' . T('users') . ' WHERE id = ? AND active = 1', [$_SESSION['uid']]);
    if ($u) unset($u['pass_hash'], $u['mail_pass']);
    if (!$u) { $_SESSION = []; }
  }
  return $u;
}

// Everything a person works on: their main department plus any extra departments admin gave them.
function user_depts($u) { $x = json_decode($u['extra_depts'] ?? '', true); return array_values(array_unique(array_filter(array_merge([$u['department'] ?? ''], is_array($x) ? $x : [])))); }
// Extra access admin can switch on for any one person (Team → Access), each with an optional end date — e.g. covering for someone on leave.
// sections = a whole department's menu; pages = one admin screen, with only the server actions that screen uses
const GRANT_SECTIONS = ['records' => 'Sales — clients & orders', 'leads' => 'Data research — expo data', 'calls' => 'Telecalling — expo data', 'design' => 'Design jobs', 'ops' => 'Production jobs', 'accounts' => 'Accounts'];
// [label, actions that only read (always allowed with the page), actions that change things (only with “Can edit”)]
// without “Can edit” the person sees the whole page but changes only what they could change anyway (their own entries)
const GRANT_PAGES = [
  'expocal' => ['Expo calendar', ['xp_list', 'xp_get', 'xp_rows', 'xp_watch', 'xp_dupes'], ['expo_merge', 'xp_not_dupes', 'xp_watch_add', 'xp_watch_del', 'xp_watch_now', 'xp_save', 'xp_fetch', 'xp_extract', 'xp_update', 'xp_del', 'xp_assign', 'xp_done', 'xp_link_add', 'xp_link_del', 'xp_rows_add', 'xp_src', 'upload', 'file_del', 'sheet_read']],
  'leadlog' => ['Expo data log', ['lexpos', 'lexpo'], ['lexpo_save', 'expo_save', 'expo_del', 'expo_merge', 'lead_assign', 'lead_heat', 'lead_import', 'lead_bulk', 'lead_add', 'lead_update', 'lead_del', 'lead_follow', 'sheet_read', 'upload', 'file_del']],
  'jobs' => ['Design & production board', ['jobs_board', 'design_jobs', 'ops_jobs', 'ops_job'], ['design_save', 'design_source', 'ops_save']],
  'clientlog' => ['Client log', ['client_log', 'client_full'], []],
  'saleslog' => ['Sales log & approvals', ['sales_log', 'acc_meta'], ['appr_decide']],
  'reportlog' => ['Daily reports (everyone\'s)', ['report_log'], []],
  'att' => ['Attendance (everyone\'s)', ['att_board', 'att_month', 'att_requests', 'dir_detail', 'dir_list'], ['att_decide', 'att_set', 'att_cancel']],
  'dnq' => ['Do-not-quote list', ['clients'], ['dnq', 'client_import']],
  'estimates' => ['Stall cost estimator', ['est_meta', 'est_list', 'est_get'], ['est_save', 'est_del', 'est_rates_save']],
  'devices' => ['Office devices', ['dev_list'], ['dev_save', 'dev_issue_save', 'dev_give', 'dev_return', 'dev_replace', 'dev_undo', 'dev_del', 'dev_status']],
];
// switched-on grants still in date: ['expocal' => '2026-12-10' or '' (no end), ...]
// switched-on grants still in date: ['expocal' => ['until' => '2026-12-10' or null, 'edit' => false], ...]  (stored as "until" or {"until":…, "edit":1})
function grant_norm($v) { return is_array($v) ? ['until' => ($v['until'] ?? '') ?: null, 'edit' => !empty($v['edit'])] : ['until' => $v ?: null, 'edit' => false]; }
function user_grants($u) { $g = json_decode($u['grants'] ?? '', true); if (!is_array($g)) return []; $t = date('Y-m-d'); $o = [];
  foreach ($g as $k => $v) { $v = grant_norm($v); if ((isset(GRANT_SECTIONS[$k]) || isset(GRANT_PAGES[$k])) && (!$v['until'] || $v['until'] >= $t)) $o[$k] = $v; }
  return $o; }
function user_mods($u) { if (($u['role'] ?? '') === 'auditor') return ['accounts'];   // auditor: accounts screens only, view only
  return user_mods_dept($u); }
function user_mods_dept($u) { $m = (array) setting('dept_modules', []); $mods = array_map(fn($d) => $m[$d] ?? null, user_depts($u));
  foreach (array_keys(user_grants($u)) as $k) if (isset(GRANT_SECTIONS[$k])) $mods[] = $k;
  return array_values(array_unique(array_filter($mods, fn($v) => $v && $v !== 'none'))); }
function has_mod($u, $mod) { return in_array($mod, user_mods($u), true); }
function is_admin() { $u = current_user(); return $u && $u['role'] === 'admin'; }

function try_login($email, $pass) {
  start_session();
  $_SESSION['fails'] = $_SESSION['fails'] ?? 0;
  if ($_SESSION['fails'] >= 5 && time() - ($_SESSION['fail_at'] ?? 0) < 300) return 'Too many attempts. Try again in 5 minutes.';
  $u = one('SELECT id, pass_hash, active FROM ' . T('users') . ' WHERE email = ?', [strtolower(trim($email))]);
  if (!$u || !password_verify($pass, $u['pass_hash'])) {
    $_SESSION['fails']++; $_SESSION['fail_at'] = time(); usleep(400000);
    return 'Email or password is wrong.';
  }
  if (!$u['active']) return 'This login has been disabled. Contact admin.';
  session_regenerate_id(true);
  $_SESSION['uid'] = (int) $u['id']; $_SESSION['fails'] = 0;
  return null;
}

function logout() { start_session(); $_SESSION = []; session_destroy(); }
