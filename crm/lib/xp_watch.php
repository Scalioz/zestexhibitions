<?php
// Weekly check of expo listing pages: every events / calendar page the team has read is "watched". Once a week the cron
// (tools/att-cron.php, every 5 minutes) re-reads them one page per run with the AI, adds new expos (tagged 🆕), moves
// changed dates, and tells admin. Needs expo_lib.php.
if (!defined('ZEST_API') && PHP_SAPI !== 'cli') exit;

const XPW_EVERY_DAYS = 7;
// watched pages: [url => ['added' => date, 'last' => datetime, 'new' => n, 'found' => n, 'err' => text]]
function xpw_pages() {
  $p = setting('xp_watch');
  if ($p === null) {   // first time: every page that brought in 2 or more expos
    $p = []; foreach (all('SELECT source_url, COUNT(*) AS n FROM ' . T('expos') . " WHERE source_url IS NOT NULL AND source_url <> '' GROUP BY source_url HAVING COUNT(*) >= 2") as $r) $p[$r['source_url']] = ['added' => today()];
    set_setting('xp_watch', $p);
  }
  return (array) $p;
}
function xpw_add($url) { $p = xpw_pages(); if ($url && !isset($p[$url]) && count($p) < 60) { $p[$url] = ['added' => today()]; set_setting('xp_watch', $p); } }
function xpw_state() { return array_replace(['next' => null, 'queue' => [], 'run' => null, 'last_run' => null, 'summary' => null], (array) setting('xp_watch_run', [])); }
function xpw_next_monday() { $t = strtotime('next monday 07:00'); return date('Y-m-d H:i', $t); }

// one page → expo rows (same rules as reading it by hand: expos only, no stand-alone conferences)
function xpw_read($url) {
  $r = xp_fetch($url);
  if (str_contains($r['type'], 'pdf') || str_starts_with($r['body'], '%PDF')) throw new Exception('the link is a PDF');
  $text = xp_html_text($r['body'], $r['url']);
  if (mb_strlen($text) < 2500 && ($md = xp_reader($r['url'])) !== null && mb_strlen($md) > mb_strlen($text) + 300) $text = "PAGE ADDRESS: {$r['url']}\nPAGE TEXT (as shown in a browser):\n" . $md;
  if (mb_strlen($text) < 200) throw new Exception('the page had almost no text');
  $rows = [];
  foreach (array_slice(xp_chunks($text, 14000), 0, 12) as $part) {
    $d = xp_json(xp_ai([['type' => 'text', 'text' => sprintf(XP_EXPO_PROMPT, today(), $url) . "\n\n----- PAGE -----\n" . $part]], 16000));
    foreach ((array) ($d['expos'] ?? []) as $x) { $x = (array) $x; $name = trim((string) ($x['name'] ?? '')); if ($name === '') continue;
      if (preg_match('/\b(conference|summit|symposium|seminar|webinar|conclave|awards?)\b/i', $name) && !preg_match('/\b(expo|exhibition|fair|show|mela|exhibitions?)\b/i', $name)) continue;
      $row = []; foreach (['name', 'venue', 'city', 'country', 'start_date', 'end_date', 'halls', 'organiser', 'industry', 'website', 'exhibitor_list_url', 'description'] as $k) $row[$k] = mb_substr(trim((string) ($x[$k] ?? '')), 0, $k === 'description' ? 2000 : 250);
      if ($cf = mb_substr(trim((string) ($x['conference'] ?? '')), 0, 300)) $row['description'] = trim($row['description'] . ' Alongside: ' . $cf . '.');
      $row['source_url'] = $url; $rows[] = $row; }
  }
  return $rows;
}
// add / update one expo found on a watched page → 'new' | 'moved' | 'updated' | 'same' | 'past'
function xpw_apply($x) {
  $s = xp_date($x['start_date'] ?? ''); $e = xp_date($x['end_date'] ?? '');
  if (($e ?: $s) && ($e ?: $s) < today()) return ['past', 0];
  // same expo with new dates: same name, dates within ~5 months of each other → move it instead of adding a copy
  if ($s && !val('SELECT id FROM ' . T('expos') . ' WHERE LOWER(name) = LOWER(?) AND edate = ?', [$x['name'], $s])) {
    $o = one('SELECT * FROM ' . T('expos') . ' WHERE LOWER(name) = LOWER(?) AND edate IS NOT NULL AND edate >= ? ORDER BY edate LIMIT 1', [$x['name'], today()]);
    if ($o && abs(strtotime($o['edate']) - strtotime($s)) <= 150 * 86400) {
      upd('expos', $o['id'], ['edate' => $s, 'end_date' => $e && $e >= $s ? $e : null, 'updated_at' => now(),
        'description' => trim(($o['description'] ?? '') . ' [Dates changed ' . date('d M Y') . ': was ' . date('d M', strtotime($o['edate'])) . ']')]);
      return ['moved', (int) $o['id']];
    }
  }
  [$id, $how] = xp_upsert($x);
  if ($how === 'new') upd('expos', $id, ['found_auto' => now()]);
  return [$how, $id];
}
// called every 5 minutes by the cron; does at most one page per call
function xpw_tick() {
  $st = xpw_state(); $now = date('Y-m-d H:i');
  if (!$st['next']) { $st['next'] = xpw_next_monday(); set_setting('xp_watch_run', $st); return; }
  $lock = setting('xp_watch_lock'); if ($lock && strtotime($lock) > time() - 900) return;   // a page is being read right now
  if (!$st['run'] && $now >= $st['next']) {   // start this week's round
    if (cards_ai()['key'] === '') { $st['next'] = date('Y-m-d H:i', strtotime('+1 day')); set_setting('xp_watch_run', $st); return; }
    $st['queue'] = array_keys(xpw_pages()); $st['run'] = ['started' => $now, 'new' => [], 'moved' => [], 'updated' => 0, 'errors' => []];
    if (!$st['queue']) { $st['run'] = null; $st['next'] = date('Y-m-d H:i', strtotime('+' . XPW_EVERY_DAYS . ' days', strtotime($st['next']))); }
    set_setting('xp_watch_run', $st); return;
  }
  if (!$st['run']) return;
  if ($st['queue']) {
    set_setting('xp_watch_lock', date('Y-m-d H:i:s'));
    $url = array_shift($st['queue']); $pages = xpw_pages(); $info = (array) ($pages[$url] ?? []); $n = 0;
    try { $rows = xpw_read($url); $info['found'] = count($rows); unset($info['err']);
      foreach ($rows as $x) { [$how, $id] = xpw_apply($x); if ($how === 'new') { $st['run']['new'][] = $id; $n++; } elseif ($how === 'moved') $st['run']['moved'][] = $id; elseif ($how === 'updated') $st['run']['updated']++; }
    } catch (Throwable $e) { $info['err'] = mb_substr($e->getMessage(), 0, 160); $st['run']['errors'][] = $url; }
    $info['last'] = date('Y-m-d H:i'); $info['new'] = $n; $pages = xpw_pages(); if (isset($pages[$url])) { $pages[$url] = $info; set_setting('xp_watch', $pages); }
    set_setting('xp_watch_run', $st); set_setting('xp_watch_lock', null);
    if ($st['queue']) return;
  }
  // round finished → summary + tell admin
  $r = $st['run']; $names = fn($ids) => array_column(all('SELECT name, edate FROM ' . T('expos') . ' WHERE id IN (' . (implode(',', array_map('intval', $ids ?: [0]))) . ') ORDER BY edate'), 'name');
  $st['summary'] = ['at' => $now, 'new' => count($r['new']), 'moved' => count($r['moved']), 'updated' => $r['updated'], 'errors' => count($r['errors']), 'pages' => count(xpw_pages())];
  $st['last_run'] = $now; $st['run'] = null; $st['queue'] = []; $st['next'] = xpw_next_monday();   // always the coming Monday, 7 am
  set_setting('xp_watch_run', $st);
  if ($r['new'] || $r['moved']) {
    $txt = "📅 Zest CRM — weekly expo check\n" . ($r['new'] ? count($r['new']) . " new expo" . (count($r['new']) > 1 ? 's' : '') . " found:\n• " . implode("\n• ", array_slice($names($r['new']), 0, 15)) . (count($r['new']) > 15 ? "\n…and more" : '') . "\n" : '')
      . ($r['moved'] ? count($r['moved']) . " expo" . (count($r['moved']) > 1 ? 's' : '') . " changed dates: " . implode(', ', array_slice($names($r['moved']), 0, 10)) . "\n" : '')
      . "Open Expo calendar → 🆕 New to mark them 🎯 or ⛔.";
    xpw_notify($txt);
  }
}
function xpw_notify($txt) {
  foreach (all('SELECT * FROM ' . T('users') . " WHERE role = 'admin' AND active = 1") as $u) {
    if (function_exists('wa_send_to') && ($p = al_phone($u['phone'] ?? ''))) { try { wa_send_to($p, $txt); } catch (Throwable $e) {} }
    if (function_exists('mail_user_ready') && mail_user_ready($u['id'])) { try { mail_send_as($u, ['to' => [$u['email']], 'subject' => 'Weekly expo check — new expos found', 'text' => $txt]); } catch (Throwable $e) {} }
  }
}
