<?php
// Expo calendar actions (xp_*). The helpers live in expo_lib.php.
if (!defined('ZEST_API')) exit;
require_once __DIR__ . '/expo_lib.php';
require_once __DIR__ . '/xp_watch.php';

switch ($A) {

// ---------- reading expo pages (admin) ----------
case 'xp_fetch':   // a web page → text parts for the AI (the browser sends each part to xp_extract)
  need_admin();
  $url = xp_url($in['url'] ?? '') ?? fail('Enter a web link.');
  $r = xp_fetch($url);
  if (str_contains($r['type'], 'pdf') || str_starts_with($r['body'], '%PDF')) fail('This link is a PDF file. Download it and use “Paste page text”, or add it under an expo’s exhibitor list.');
  $text = xp_html_text($r['body'], $r['url']); $links = xp_site_links($r['body'], $r['url']); $via = 'direct';
  if (mb_strlen($text) < 2500) {   // probably built in the browser: read it the way a browser shows it
    $md = xp_reader($r['url']);
    if ($md !== null && mb_strlen($md) > mb_strlen($text) + 300) {
      $text = "PAGE ADDRESS: {$r['url']}\nPAGE TEXT (as shown in a browser):\n" . $md; $via = 'reader';
      $anchors = ''; if (preg_match_all('~\[([^\]]{0,200})\]\((https?://[^)\s]+)\)~', $md, $mm, PREG_SET_ORDER)) foreach ($mm as $a) $anchors .= '<a href="' . htmlspecialchars($a[2]) . '">' . htmlspecialchars($a[1]) . '</a>';
      $links = array_values(array_merge(array_column($links, null, 'url'), array_column(xp_site_links($anchors, $r['url']), null, 'url')));
    }
  }
  if (mb_strlen($text) < 200) fail('The page loaded but had almost no text (the site builds it in the browser). Use the “Send to Zest CRM” bookmark button on that page, or copy the page text and use “Paste page text”.');
  $parts = xp_chunks($text, 14000);   // smaller parts: a long events list is read in pieces so nothing gets cut off
  out(['url' => $r['url'], 'parts' => array_slice($parts, 0, 30), 'more' => max(0, count($parts) - 30), 'chars' => mb_strlen($text), 'links' => $links, 'via' => $via]);

case 'xp_extract':   // one part of page text → expos found
  need_admin();
  $text = s($in['text'] ?? null, 60000) ?? fail('No text to read.');
  $url = xp_url($in['url'] ?? '') ?? 'pasted text';
  $d = xp_json(xp_ai([['type' => 'text', 'text' => sprintf(XP_EXPO_PROMPT, today(), $url) . "\n\n----- PAGE -----\n" . $text]], 16000));
  if (!is_array($d) || !isset($d['expos'])) fail('Could not make out the expo details on this page. Try “Paste page text” with just the part about the expo.');
  $out = [];
  foreach (array_slice((array) $d['expos'], 0, 150) as $x) { $x = (array) $x; if (trim((string) ($x['name'] ?? '')) === '') continue;
    $row = []; foreach (['name', 'venue', 'city', 'country', 'start_date', 'end_date', 'halls', 'organiser', 'industry', 'website', 'exhibitor_list_url', 'description'] as $k) $row[$k] = mb_substr(trim((string) ($x[$k] ?? '')), 0, $k === 'description' ? 2000 : 300);
    foreach (['start_date', 'end_date'] as $k) $row[$k] = xp_date($row[$k]) ?? '';
    if ($cf = mb_substr(trim((string) ($x['conference'] ?? '')), 0, 300)) $row['description'] = trim($row['description'] . ' Alongside: ' . $cf . '.');
    if (preg_match('/\b(conference|summit|symposium|seminar|webinar|conclave|awards?)\b/i', $row['name']) && !preg_match('/\b(expo|exhibition|fair|show|mela|exhibitions?)\b/i', $row['name'])) continue;   // safety net: conference-only events
    $row['website'] = xp_url($row['website']) ?? ''; $row['exhibitor_list_url'] = xp_url($row['exhibitor_list_url']) ?? '';
    $ex = xp_find($row['name'], $row['start_date'] ?: null);   // same expo even if named a little differently ("HPCI India" / "HPCI India 2027")
    $out[] = $row + ['source_url' => $url === 'pasted text' ? '' : $url, 'existing_id' => $ex ? (int) $ex['id'] : null, 'existing_name' => $ex && $ex['name'] !== $row['name'] ? $ex['name'] : null];
  }
  $more = [];
  foreach (array_slice((array) ($d['other_pages'] ?? []), 0, 12) as $m) { $u = xp_url(((array) $m)['url'] ?? ''); if ($u && $u !== $url) $more[$u] = ['url' => $u, 'title' => mb_substr(trim((string) (((array) $m)['title'] ?? '')), 0, 120)]; }
  if (count($out) >= 2 && $url !== 'pasted text') xpw_add($url);   // a page listing several expos → checked again every week
  out(['expos' => $out, 'other_pages' => array_values($more)]);

case 'xp_save':   // ticked expos from the preview → expo list (an expo already there only gets its empty details filled)
  need_admin();
  $res = ['new' => 0, 'updated' => 0, 'same' => 0, 'ids' => []];
  tx();
  foreach (array_slice((array) ($in['expos'] ?? []), 0, 300) as $x) { [$id, $how] = xp_upsert((array) $x); if (!$id) continue; $res[$how]++; $res['ids'][] = $id; }
  db()->commit();
  out($res);

// ---------- calendar + one expo ----------
case 'xp_watch':   // the weekly check: watched pages, when it last ran, what it found
  need_admin();
  $st = xpw_state(); $cron = setting('alerts_cron');
  out(['pages' => array_map(fn($u, $i) => ['url' => $u] + (array) $i, array_keys(xpw_pages()), array_values(xpw_pages())), 'next' => $st['next'] ?: xpw_next_monday(), 'running' => (bool) $st['run'],
    'left' => count($st['queue']), 'summary' => $st['summary'], 'cron' => $cron, 'cron_ok' => $cron && strtotime($cron) > time() - 3600, 'ai' => cards_ai()['key'] !== '']);
case 'xp_watch_add':
  need_admin(); $u = xp_url($in['url'] ?? '') ?? fail('Paste a web link.');
  $p = xpw_pages(); if (count($p) >= 60) fail('Up to 60 pages can be watched.'); if (!isset($p[$u])) { $p[$u] = ['added' => today()]; set_setting('xp_watch', $p); } out(['ok' => true]);
case 'xp_watch_del':
  need_admin(); $p = xpw_pages(); unset($p[(string) ($in['url'] ?? '')]); set_setting('xp_watch', $p); out(['ok' => true]);
case 'xp_watch_now':   // start a round at the next cron run (within ~5 minutes)
  need_admin(); $st = xpw_state(); if ($st['run']) fail('A check is already running.'); $st['next'] = date('Y-m-d H:i'); set_setting('xp_watch_run', $st); out(['ok' => true]);

case 'xp_dupes':   // look-alike expos: same core name, dates within a week
  need_admin();
  $rows = all('SELECT e.id, e.name, e.edate, e.end_date, e.city, e.venue, e.organiser, e.focus, (SELECT COUNT(*) FROM ' . T('leads') . ' l WHERE l.expo_id = e.id) AS n_rows, (SELECT COUNT(*) FROM ' . T('expo_assign') . ' a WHERE a.expo_id = e.id) AS n_people FROM ' . T('expos') . ' e ORDER BY e.edate, e.id');
  // same core name with dates within a week, or same dates (±3 days) with most words in common ("ISEE 2026 …" / "International Sourcing Expositions … (ISEE) 2026")
  $same = function ($a, $b) { $dd = $a['edate'] && $b['edate'] ? abs(strtotime($a['edate']) - strtotime($b['edate'])) / 86400 : null;
    if (xp_key($a['name']) === xp_key($b['name'])) return $dd === null || $dd <= 7;
    $c = fn($x) => trim(preg_replace('/\b(new|greater|navi)\b|\(.*?\)|ncr/u', '', mb_strtolower((string) $x['city'])));
    if ($c($a) !== '' && $c($b) !== '' && $c($a) !== $c($b)) return false;   // different cities = different shows
    return $dd !== null && $dd <= 3 && xp_alike($a['name'], $b['name'], 0.7); };
  $skip = (array) setting('xp_not_dupes', []); $used = []; $groups = [];
  foreach ($rows as $i => $a) { if (isset($used[$i])) continue; $g = [$a];
    foreach ($rows as $j => $b) if ($j > $i && !isset($used[$j]) && $same($a, $b) && !in_array(min($a['id'], $b['id']) . '-' . max($a['id'], $b['id']), $skip, true)) { $g[] = $b; $used[$j] = 1; }
    if (count($g) > 1) $groups[] = $g; }
  out(['groups' => $groups]);

case 'xp_not_dupes':   // admin said these are different expos — don't suggest them again
  need_admin(); $ids = array_map('intval', (array) ($in['ids'] ?? [])); $sk = (array) setting('xp_not_dupes', []);
  foreach ($ids as $a) foreach ($ids as $b) if ($a < $b) $sk[] = "$a-$b"; set_setting('xp_not_dupes', array_values(array_unique($sk))); out(['ok' => true]);

case 'xp_list':
  need_admin();
  $w = []; $p = []; $when = $in['when'] ?? 'upcoming'; $t = today();
  if ($when === 'upcoming') { $w[] = '(COALESCE(end_date, edate) >= ? OR edate IS NULL)'; $p[] = $t; }
  elseif ($when === 'past') { $w[] = 'COALESCE(end_date, edate) < ?'; $p[] = $t; }
  if ($q = s($in['q'] ?? null, 100)) { $w[] = '(name LIKE ? OR city LIKE ? OR venue LIKE ? OR industry LIKE ? OR organiser LIKE ?)'; array_push($p, "%$q%", "%$q%", "%$q%", "%$q%", "%$q%"); }
  if (!empty($in['india'])) { $w[] = "(country IS NULL OR country = '' OR LOWER(country) = 'india')"; }
  $rows = all('SELECT * FROM ' . T('expos') . ($w ? ' WHERE ' . implode(' AND ', $w) : '') . ' ORDER BY ' . ($when === 'past' ? 'edate DESC' : 'CASE WHEN edate IS NULL THEN 1 ELSE 0 END, edate') . ', name LIMIT 1000', $p);
  $ids = array_map('intval', array_column($rows, 'id')); $cnt = []; $asg = []; $fl = [];
  if ($ids) { $in_ = implode(',', $ids);
    foreach (all('SELECT expo_id, COUNT(*) AS n FROM ' . T('leads') . " WHERE expo_id IN ($in_) GROUP BY expo_id") as $r) $cnt[$r['expo_id']] = (int) $r['n'];
    foreach (all('SELECT a.expo_id, a.done_at, u.name FROM ' . T('expo_assign') . ' a JOIN ' . T('users') . " u ON u.id = a.user_id WHERE a.expo_id IN ($in_) ORDER BY u.name") as $r) $asg[$r['expo_id']][] = ['name' => $r['name'], 'done' => $r['done_at'] ? 1 : 0];
    foreach (all('SELECT entity_id, COUNT(*) AS n FROM ' . T('files') . " WHERE entity = 'expo' AND entity_id IN ($in_) GROUP BY entity_id") as $r) $fl[$r['entity_id']] = (int) $r['n'];
    foreach (all('SELECT expo_id, COUNT(*) AS n FROM ' . T('expo_links') . " WHERE expo_id IN ($in_) GROUP BY expo_id") as $r) $fl[$r['expo_id']] = ($fl[$r['expo_id']] ?? 0) + (int) $r['n'];
  }
  foreach ($rows as &$r) $r += ['exhibitors' => $cnt[$r['id']] ?? 0, 'people' => $asg[$r['id']] ?? [], 'lists' => $fl[$r['id']] ?? 0]; unset($r);
  out(['expos' => $rows, 'counts' => ['upcoming' => (int) val('SELECT COUNT(*) FROM ' . T('expos') . ' WHERE COALESCE(end_date, edate) >= ? OR edate IS NULL', [$t]), 'all' => (int) val('SELECT COUNT(*) FROM ' . T('expos'))]]);

case 'xp_get':
  $e = xp_row($in['id'] ?? 0); xp_can($e);
  if (!$ADMIN) q('UPDATE ' . T('expo_assign') . ' SET seen_at = ? WHERE expo_id = ? AND user_id = ? AND seen_at IS NULL', [now(), $e['id'], $MID]);
  $um = users_map();
  $files = all('SELECT id, orig_name, size, mime, uploaded_by, created_at FROM ' . T('files') . " WHERE entity = 'expo' AND entity_id = ? ORDER BY id", [$e['id']]);
  foreach ($files as &$f) $f['by'] = $um[$f['uploaded_by']] ?? '—'; unset($f);
  $links = all('SELECT * FROM ' . T('expo_links') . ' WHERE expo_id = ? ORDER BY id', [$e['id']]);
  foreach ($links as &$l) $l['by'] = $um[$l['added_by']] ?? '—'; unset($l);
  $rows = all('SELECT l.id, l.company, l.person, l.phone, l.email, l.notes, l.heat, l.user_id, l.created_at FROM ' . T('leads') . ' l WHERE l.expo_id = ? ORDER BY l.id', [$e['id']]);
  foreach ($rows as &$r) $r['by'] = $um[$r['user_id']] ?? '—'; unset($r);
  $e['created_by_name'] = $um[$e['created_by']] ?? '—';
  $orders = all('SELECT p.id, p.status, c.company FROM ' . T('projects') . ' p JOIN ' . T('clients') . ' c ON c.id = p.client_id WHERE LOWER(p.expo) = LOWER(?)' . ($ADMIN ? '' : ' AND p.owner_id = ' . (int) $MID) . ' ORDER BY p.id DESC LIMIT 200', [$e['name']]);
  out(['expo' => $e, 'people' => xp_people($e['id']), 'files' => $files, 'links' => $links, 'rows' => $rows, 'orders' => $orders, 'mine' => $ADMIN ? null : one('SELECT * FROM ' . T('expo_assign') . ' WHERE expo_id = ? AND user_id = ?', [$e['id'], $MID])]);

case 'xp_update':
  need_admin(); $e = xp_row($in['id'] ?? 0); $f = (array) ($in['fields'] ?? []);
  $d = []; foreach (['name' => 200, 'venue' => 200, 'city' => 80, 'country' => 60, 'halls' => 200, 'organiser' => 200, 'industry' => 250, 'description' => 2000] as $k => $n) if (array_key_exists($k, $f)) $d[$k] = s($f[$k], $n);
  foreach (['edate', 'end_date'] as $k) if (array_key_exists($k, $f)) $d[$k] = d($f[$k]);
  foreach (['website', 'list_url'] as $k) if (array_key_exists($k, $f)) $d[$k] = xp_url($f[$k]);
  if (array_key_exists('focus', $f)) { $d['focus'] = in_array($f['focus'], ['go', 'skip'], true) ? $f['focus'] : null; $d['focus_by'] = $MID; }   // 🎯 attempting / ⛔ not attempting / undecided
  if (array_key_exists('name', $d) && !$d['name']) fail('Expo name cannot be empty.');
  if ($d) upd('expos', $e['id'], $d + ['updated_at' => now()]);
  out(['ok' => true]);

case 'xp_del':
  need_admin(); $e = xp_row($in['id'] ?? 0);
  if ($n = (int) val('SELECT COUNT(*) FROM ' . T('leads') . ' WHERE expo_id = ?', [$e['id']])) fail("This expo has $n exhibitor entries. Remove them first (Expo data log) or keep the expo.");
  tx(); q('DELETE FROM ' . T('expo_assign') . ' WHERE expo_id = ?', [$e['id']]); q('DELETE FROM ' . T('expo_links') . ' WHERE expo_id = ?', [$e['id']]);
  q('DELETE FROM ' . T('files') . " WHERE entity = 'expo' AND entity_id = ?", [$e['id']]); q('DELETE FROM ' . T('expos') . ' WHERE id = ?', [$e['id']]); db()->commit();
  out(['ok' => true]);

case 'xp_assign':   // set who works on this expo; people already on it keep their progress
  need_admin(); $e = xp_row($in['id'] ?? 0);
  $ids = array_values(array_unique(array_filter(array_map('intval', (array) ($in['user_ids'] ?? [])))));
  $valid = array_map('intval', array_column(all('SELECT id FROM ' . T('users') . ' WHERE active = 1'), 'id'));
  foreach ($ids as $u) if (!in_array($u, $valid, true)) fail('One of the people picked is not an active user.');
  $note = s($in['note'] ?? null, 2000); $due = d($in['due'] ?? null);
  tx();
  $have = array_map('intval', array_column(all('SELECT user_id FROM ' . T('expo_assign') . ' WHERE expo_id = ?', [$e['id']]), 'user_id'));
  foreach (array_diff($have, $ids) as $u) q('DELETE FROM ' . T('expo_assign') . ' WHERE expo_id = ? AND user_id = ?', [$e['id'], $u]);
  foreach ($ids as $u) {
    if (in_array($u, $have, true)) q('UPDATE ' . T('expo_assign') . ' SET note = ?, due = ? WHERE expo_id = ? AND user_id = ?', [$note, $due, $e['id'], $u]);
    else ins('expo_assign', ['expo_id' => $e['id'], 'user_id' => $u, 'note' => $note, 'due' => $due, 'assigned_by' => $MID, 'assigned_at' => now()]);
  }
  db()->commit();
  out(['ok' => true, 'people' => xp_people($e['id'])]);

case 'xp_done':   // the person assigned marks their work on the expo done (or not done)
  $e = xp_row($in['id'] ?? 0); $uid = $ADMIN && !empty($in['user_id']) ? (int) $in['user_id'] : $MID;
  if (!xp_assigned($e['id'], $uid)) fail('This expo is not assigned to you.', 403);
  q('UPDATE ' . T('expo_assign') . ' SET done_at = ?, done_note = ? WHERE expo_id = ? AND user_id = ?', [!empty($in['done']) ? now() : null, s($in['note'] ?? null, 2000), $e['id'], $uid]);
  if (!$ADMIN) touch_activity();
  out(['ok' => true]);

case 'xp_mine':
  $rows = all('SELECT e.*, a.note AS a_note, a.due, a.assigned_at, a.seen_at, a.done_at, a.done_note FROM ' . T('expo_assign') . ' a JOIN ' . T('expos') . ' e ON e.id = a.expo_id WHERE a.user_id = ? ORDER BY CASE WHEN a.done_at IS NULL THEN 0 ELSE 1 END, CASE WHEN e.edate IS NULL THEN 1 ELSE 0 END, e.edate', [$MID]);
  $ids = array_map('intval', array_column($rows, 'id')); $cnt = [];
  if ($ids) foreach (all('SELECT expo_id, COUNT(*) AS n FROM ' . T('leads') . ' WHERE expo_id IN (' . implode(',', $ids) . ') GROUP BY expo_id') as $r) $cnt[$r['expo_id']] = (int) $r['n'];
  foreach ($rows as &$r) $r['exhibitors'] = $cnt[$r['id']] ?? 0; unset($r);
  out(['expos' => $rows]);

// ---------- exhibitor lists ----------
case 'xp_link_add':
  $e = xp_row($in['id'] ?? 0); xp_can($e);
  $url = xp_url($in['url'] ?? '') ?? fail('Enter the web link of the exhibitor list.');
  $id = ins('expo_links', ['expo_id' => $e['id'], 'url' => $url, 'label' => s($in['label'] ?? null, 200), 'added_by' => $MID, 'created_at' => now()]);
  out(['id' => $id]);

case 'xp_link_del':
  $l = one('SELECT * FROM ' . T('expo_links') . ' WHERE id = ?', [(int) ($in['id'] ?? 0)]) ?? fail('Not found.', 404);
  if (!$ADMIN && (int) $l['added_by'] !== $MID) fail('Only admin or the person who added it can remove this link.', 403);
  q('DELETE FROM ' . T('expo_links') . ' WHERE id = ?', [$l['id']]); out(['ok' => true]);

case 'xp_src':   // an exhibitor-list file or link → what the browser should send to the AI
  $e = xp_row($in['expo_id'] ?? 0); xp_can($e);
  if (!empty($in['file_id'])) {
    $f = one('SELECT * FROM ' . T('files') . " WHERE id = ? AND entity = 'expo' AND entity_id = ?", [(int) $in['file_id'], $e['id']]) ?? fail('File not found.', 404);
    $path = __DIR__ . '/../uploads/' . $f['stored_name']; if (!is_file($path)) fail('File missing on server.');
    $ext = strtolower(pathinfo($f['orig_name'], PATHINFO_EXTENSION));
    if ($ext === 'pdf') out(['kind' => 'pdf', 'file_id' => (int) $f['id']]);
    if (in_array($ext, ['jpg', 'jpeg', 'png', 'webp', 'heic', 'gif'], true)) out(['kind' => 'image', 'file_id' => (int) $f['id']]);
    if (in_array($ext, ['xlsx', 'xlsm', 'csv', 'txt'], true)) $text = $ext === 'txt' ? (string) file_get_contents($path) : xp_sheet_text($path, $f['orig_name']);
    elseif ($ext === 'docx') $text = xp_docx_text($path);
    elseif (in_array($ext, ['doc', 'xls'], true)) fail('This is an old Office file (.' . $ext . '). Open it and save as .' . ($ext === 'doc' ? 'docx' : 'xlsx') . ' or PDF, then upload that.');
    else fail('The AI cannot read this kind of file. Upload a PDF, Excel, Word or photo.');
  } else {
    $l = one('SELECT * FROM ' . T('expo_links') . ' WHERE id = ? AND expo_id = ?', [(int) ($in['link_id'] ?? 0), $e['id']]) ?? fail('Link not found.', 404);
    $r = xp_fetch($l['url']);
    $ext = strtolower(pathinfo(parse_url($r['url'], PHP_URL_PATH) ?? '', PATHINFO_EXTENSION));
    $isPdf = str_contains($r['type'], 'pdf') || str_starts_with($r['body'], '%PDF');
    $isSheet = str_contains($r['type'], 'spreadsheet') || in_array($ext, ['xlsx', 'csv'], true);
    $isDoc = str_contains($r['type'], 'wordprocessing') || $ext === 'docx';
    if ($isPdf || $isSheet || $isDoc) {   // a file behind the link: keep a copy with the expo, then read it like an upload
      $x = $isPdf ? 'pdf' : ($isDoc ? 'docx' : ($ext === 'csv' ? 'csv' : 'xlsx'));
      $dir = __DIR__ . '/../uploads/' . date('Y/m'); if (!is_dir($dir)) mkdir($dir, 0755, true);
      $stored = date('Y/m/') . bin2hex(random_bytes(12)) . '.' . $x; file_put_contents(__DIR__ . '/../uploads/' . $stored, $r['body']);
      $nm = mb_substr(basename(parse_url($r['url'], PHP_URL_PATH) ?: 'exhibitor-list') ?: 'exhibitor-list', 0, 200); if (!preg_match('/\.' . $x . '$/i', $nm)) $nm .= '.' . $x;
      $fid = ins('files', ['entity' => 'expo', 'entity_id' => $e['id'], 'orig_name' => $nm, 'stored_name' => $stored, 'mime' => $isPdf ? 'application/pdf' : 'application/octet-stream',
        'size' => strlen($r['body']), 'orig_size' => strlen($r['body']), 'shrunk' => 1, 'uploaded_by' => $MID, 'created_at' => now()]);
      if ($isPdf) out(['kind' => 'pdf', 'file_id' => $fid, 'saved' => $nm]);
      $text = $isDoc ? xp_docx_text(__DIR__ . '/../uploads/' . $stored) : xp_sheet_text(__DIR__ . '/../uploads/' . $stored, $nm);
    } else {
      $text = xp_html_text($r['body'], $r['url']);
      if (mb_strlen($text) < 2500 && ($md = xp_reader($r['url'])) !== null && mb_strlen($md) > mb_strlen($text) + 300) $text = $md;
      if (mb_strlen($text) < 300) fail('The page loaded but had almost no text (the site builds the list in the browser, or it needs a login). Open it, select all (Ctrl+A), copy and use “Paste list text”.');
    }
  }
  $text = trim((string) $text); if ($text === '') fail('No text found in this file. If it is a scanned list, upload it as a PDF or photo instead.');
  $parts = xp_chunks($text, 28000);
  out(['kind' => 'text', 'parts' => array_slice($parts, 0, 40), 'more' => max(0, count($parts) - 40)]);

case 'xp_rows':   // one part of an exhibitor list (text, page photos, or an uploaded photo) → exhibitor rows
  $e = xp_row($in['expo_id'] ?? 0); xp_can($e);
  $label = s($in['label'] ?? null, 60) ?: 'a part';
  $prompt = sprintf(XP_ROWS_PROMPT, $label, $e['name']);
  if (!empty($in['file_id'])) {   // a photo uploaded to this expo
    $f = one('SELECT * FROM ' . T('files') . " WHERE id = ? AND entity = 'expo' AND entity_id = ?", [(int) $in['file_id'], $e['id']]) ?? fail('File not found.', 404);
    $imgs = card_images(__DIR__ . '/../uploads/' . $f['stored_name']) ?: fail('Could not open this photo.');
    $content = array_map(fn($b) => ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/jpeg', 'data' => $b]], $imgs);
    $content[] = ['type' => 'text', 'text' => $prompt . "\nThe first image is the whole photo; any others are zoomed-in parts of the same photo — list each company once."];
  } elseif (!empty($in['images'])) {   // scanned PDF pages rendered by the browser
    $content = [];
    foreach (array_slice((array) $in['images'], 0, 4) as $b) { $b = preg_replace('~^data:image/\w+;base64,~', '', (string) $b); if (strlen($b) > 6 * 1048576 || !base64_decode($b, true)) fail('A page image is too large or damaged.'); $content[] = ['type' => 'image', 'source' => ['type' => 'base64', 'media_type' => 'image/jpeg', 'data' => $b]]; }
    $content[] = ['type' => 'text', 'text' => $prompt];
  } else {
    $text = s($in['text'] ?? null, 40000) ?? fail('Nothing to read.');
    $content = [['type' => 'text', 'text' => $prompt . "\n\n----- LIST -----\n" . $text]];
  }
  out(['rows' => xp_rows_parse(xp_ai($content, 16000))]);

case 'xp_rows_add':   // checked rows → exhibitor entries of this expo (same company already there is skipped)
  $e = xp_row($in['expo_id'] ?? 0); xp_can($e);
  $dept = $me['department'] ?? 'Admin'; $added = 0; $skipped = 0; $seen = [];
  tx();
  foreach (array_slice((array) ($in['rows'] ?? []), 0, 3000) as $r) { $r = (array) $r;
    $co = s($r['company'] ?? null, 200); if (!$co) continue; $k = mb_strtolower($co);
    if (isset($seen[$k]) || val('SELECT COUNT(*) FROM ' . T('leads') . ' WHERE expo_id = ? AND LOWER(company) = LOWER(?)', [$e['id'], $co])) { $skipped++; continue; }
    $em = strtolower(s($r['email'] ?? null, 160) ?? ''); if ($em && !filter_var($em, FILTER_VALIDATE_EMAIL)) $em = '';
    $notes = implode(' · ', array_filter([($r['stall'] ?? '') !== '' ? 'Hall/stall: ' . $r['stall'] : '', ($r['place'] ?? '') !== '' ? $r['place'] : '',
      ($r['website'] ?? '') !== '' ? 'Web: ' . $r['website'] : '', ($r['products'] ?? '') !== '' ? 'Products: ' . $r['products'] : '']));
    ins('leads', ['expo_id' => $e['id'], 'user_id' => $MID, 'dept' => $dept, 'company' => $co, 'person' => s($r['person'] ?? null, 120), 'phone' => s($r['phone'] ?? null, 60),
      'email' => $em ?: null, 'notes' => s($notes, 4000), 'created_at' => now()]);
    $seen[$k] = 1; $added++;
  }
  db()->commit();
  if ($added) touch_activity();
  out(['added' => $added, 'skipped' => $skipped]);

default: fail('Unknown action.');
}
