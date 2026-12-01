<?php
// Run every 5 minutes from Hostinger → Advanced → Cron Jobs, so attendance, report and sales alerts go out on time
// even when nobody has the CRM open.   php /home/<user>/domains/zestexhibitions.com/public_html/crm/tools/att-cron.php
if (PHP_SAPI !== 'cli') { http_response_code(403); exit; }
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/calc.php';
require_once __DIR__ . '/../lib/schema.php';
require_once __DIR__ . '/../lib/att.php';
require_once __DIR__ . '/../lib/alerts.php';
if (!cfg()) exit("Not installed\n");
migrate();
set_setting('alerts_cron', date('Y-m-d H:i'));
att_tick(); alerts_tick();
// weekly expo page check (one page per run; does nothing between rounds)
if (!function_exists('fail')) { function fail($msg, $code = 400) { throw new Exception($msg); } }
if (!function_exists('s')) { function s($v, $max = 2000) { $v = trim((string) ($v ?? '')); return $v === '' ? null : mb_substr($v, 0, $max); } }
if (!function_exists('d')) { function d($v) { $v = trim((string) ($v ?? '')); return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : null; } }
try { require_once __DIR__ . '/../lib/mailer.php'; require_once __DIR__ . '/../lib/expo_lib.php'; require_once __DIR__ . '/../lib/xp_watch.php'; $GLOBALS['MID'] = 0; xpw_tick(); }
catch (Throwable $e) { set_setting('xp_watch_lock', null); error_log('[zestcrm] expo check: ' . $e->getMessage()); }
echo "ok\n";
