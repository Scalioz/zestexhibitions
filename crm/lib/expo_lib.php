<?php
// Expo calendar helpers (also used by the weekly page check in tools/att-cron.php). The AI reads expo web pages into the expo list, and exhibitor lists (PDF / Excel / Word / photo / web link)
// into exhibitor rows; admin assigns each expo to people in the team. Included from api.php for actions starting with xp_.
if (!defined('ZEST_API') && PHP_SAPI !== 'cli') exit;
require_once __DIR__ . '/cards.php';   // the AI key and model are the ones set for business-card reading

// ---------- helpers ----------
function xp_row($id) { $e = one('SELECT * FROM ' . T('expos') . ' WHERE id = ?', [(int) $id]); if (!$e) fail('Expo not found.', 404); return $e; }
function xp_assigned($eid, $uid) { return (bool) val('SELECT COUNT(*) FROM ' . T('expo_assign') . ' WHERE expo_id = ? AND user_id = ?', [(int) $eid, (int) $uid]); }
function xp_can($e) { global $ADMIN, $MID; if (!$ADMIN && !xp_assigned($e['id'], $MID)) fail('This expo is not assigned to you.', 403); }
function xp_date($v) { $v = trim((string) $v); return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) && strtotime($v) ? $v : null; }
function xp_url($v) { $v = trim((string) $v); if ($v === '') return null; if (!preg_match('#^https?://#i', $v)) $v = 'https://' . $v; return filter_var($v, FILTER_VALIDATE_URL) ? mb_substr($v, 0, 500) : null; }

// One call to the AI. $content = message content blocks. Returns the reply text.
function xp_ai($content, $maxTokens = 8000) {
  $ai = cards_ai();
  if ($ai['key'] === '') fail('Reading pages needs the AI key. Add it in Settings → Business card reading (the same key is used here).');
  if (!function_exists('curl_init')) fail('This server cannot connect out (PHP curl is missing).');
  @set_time_limit(300);
  $ch = curl_init($ai['url']);
  curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => json_encode(['model' => $ai['model'], 'max_tokens' => $maxTokens, 'messages' => [['role' => 'user', 'content' => $content]]]),
    CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 250, CURLOPT_CONNECTTIMEOUT => 20,
    CURLOPT_HTTPHEADER => ['content-type: application/json', 'x-api-key: ' . $ai['key'], 'anthropic-version: 2023-06-01']]);
  $res = curl_exec($ch); $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); $cerr = curl_error($ch); curl_close($ch);
  if ($res === false) fail('Could not reach the AI service (' . $cerr . ').');
  $j = json_decode($res, true);
  if ($code !== 200) fail('AI service said: ' . ($j['error']['message'] ?? ('error ' . $code)));
  $t = ''; foreach ((array) ($j['content'] ?? []) as $b) if (($b['type'] ?? '') === 'text') $t .= $b['text'];
  return $t;
}

// Fetch a public web page. Blocks addresses inside the server's own network. Returns ['type' => mime, 'body' => bytes, 'url' => final url]
function xp_fetch($url) {
  if (!function_exists('curl_init')) fail('This server cannot connect out (PHP curl is missing).');
  for ($hop = 0; $hop < 5; $hop++) {
    $u = parse_url($url); $host = $u['host'] ?? '';
    if (!in_array(strtolower($u['scheme'] ?? ''), ['http', 'https'], true) || $host === '') fail('This link does not look right: ' . $url);
    $ip = filter_var($host, FILTER_VALIDATE_IP) ? $host : gethostbyname($host);
    if (empty(cfg()['test_local_fetch']) && !filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) fail('Could not open ' . $host . ' — the site could not be found.');
    $port = (int) ($u['port'] ?? (strtolower($u['scheme']) === 'https' ? 443 : 80));
    $ch = curl_init($url); $body = ''; $big = false;
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => false, CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => 40, CURLOPT_CONNECTTIMEOUT => 15, CURLOPT_ENCODING => '',
      CURLOPT_RESOLVE => ["$host:$port:$ip"], CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
      CURLOPT_HTTPHEADER => ['User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', 'Accept: text/html,application/xhtml+xml,application/pdf,*/*;q=0.8', 'Accept-Language: en-IN,en;q=0.9'],
      CURLOPT_WRITEFUNCTION => function ($c, $d) use (&$body, &$big) { $body .= $d; if (strlen($body) > 25 * 1048576) { $big = true; return 0; } return strlen($d); }]);
    curl_exec($ch); $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); $type = strtolower((string) curl_getinfo($ch, CURLINFO_CONTENT_TYPE)); $loc = curl_getinfo($ch, CURLINFO_REDIRECT_URL); $err = curl_error($ch); curl_close($ch);
    if ($big) fail('This file is too large to read (over 25 MB).');
    if ($code >= 300 && $code < 400 && $loc) { $url = $loc; continue; }
    if ($code === 0) fail('Could not open the page (' . ($err ?: 'no answer') . '). Copy the page text and use “Paste page text” instead.');
    if ($code >= 400) fail("The site refused to share this page (error $code). Open it in your browser, copy the text (Ctrl+A, Ctrl+C) and use “Paste page text”.");
    return ['type' => $type, 'body' => $body, 'url' => $url];
  }
  fail('The link kept redirecting. Open it in your browser and paste the page text instead.');
}

// Pages that build their content in the browser (the list comes from a data feed after the page opens) arrive almost empty.
// For those, ask a page-reading service to open the page like a browser and return the text. Returns text or null.
function xp_reader($url) {
  if (!function_exists('curl_init')) return null;
  $ch = curl_init('https://r.jina.ai/' . $url);
  curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 70, CURLOPT_CONNECTTIMEOUT => 15, CURLOPT_FOLLOWLOCATION => true,
    CURLOPT_HTTPHEADER => ['Accept: text/plain', 'X-Timeout: 40', 'X-Retain-Images: none', 'User-Agent: ZestCRM/1.0']]);
  $b = curl_exec($ch); $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE); curl_close($ch);
  if ($code !== 200 || !is_string($b) || mb_strlen(trim($b)) < 300) return null;
  return mb_substr($b, 0, 400000);
}
// Web page → readable text. Links are kept as "text [url]" so the AI can find exhibitor-list and expo-website links.
function xp_html_text($html, $base) {
  if (!mb_check_encoding($html, 'UTF-8')) $html = mb_convert_encoding($html, 'UTF-8', 'ISO-8859-1');
  $ld = ''; if (preg_match_all('~<script[^>]+application/ld\+json[^>]*>(.*?)</script>~is', $html, $m)) $ld = implode("\n", array_map(fn($x) => mb_substr(trim($x), 0, 20000), $m[1]));
  $title = preg_match('~<title[^>]*>(.*?)</title>~is', $html, $m) ? trim(html_entity_decode(strip_tags($m[1]), ENT_QUOTES | ENT_HTML5, 'UTF-8')) : '';
  $html = preg_replace('~<(script|style|noscript|svg|template|iframe|canvas)\b.*?</\1>~is', ' ', $html);
  $html = preg_replace('~<!--.*?-->~s', ' ', $html);
  $abs = function ($h) use ($base) {
    $h = html_entity_decode(trim($h), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    if ($h === '' || $h[0] === '#' || preg_match('~^(javascript|mailto|tel|data):~i', $h)) return '';
    if (preg_match('~^https?://~i', $h)) return $h;
    $b = parse_url($base); $root = ($b['scheme'] ?? 'https') . '://' . ($b['host'] ?? '') . (isset($b['port']) ? ':' . $b['port'] : '');
    if (str_starts_with($h, '//')) return ($b['scheme'] ?? 'https') . ':' . $h;
    if ($h[0] === '/') return $root . $h;
    $dir = preg_replace('~/[^/]*$~', '/', $b['path'] ?? '/'); return $root . $dir . $h;
  };
  $html = preg_replace_callback('~<a\b[^>]*href\s*=\s*["\']([^"\']*)["\'][^>]*>(.*?)</a>~is', function ($m) use ($abs) {
    $t = trim(preg_replace('/\s+/', ' ', strip_tags($m[2]))); $u = $abs($m[1]);
    return ' ' . $t . ($u && $t !== '' && mb_strlen($u) < 300 ? " [$u]" : '') . ' ';
  }, $html);
  $html = preg_replace('~<(br|/p|/div|/li|/tr|/h[1-6]|/section|/article|/table|/ul|/ol|/header|/footer)\b[^>]*>~i', "\n", $html);
  $html = preg_replace('~<(td|th)\b[^>]*>~i', " \t ", $html);
  $t = html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
  $t = preg_replace("/[ \t\x{00A0}]+/u", ' ', $t); $t = preg_replace("/ *\n[ \n]*/", "\n", $t);
  return trim(($title ? "PAGE TITLE: $title\n" : '') . ($ld ? "STRUCTURED DATA:\n$ld\n" : '') . "PAGE TEXT:\n" . trim($t));
}
// Links on the same website that may lead to more exhibitions (events page, calendar, next page of a list, single show pages)
function xp_site_links($html, $base) {
  $bh = preg_replace('/^www\./', '', strtolower((string) parse_url($base, PHP_URL_HOST))); $root = implode('.', array_slice(explode('.', $bh), -2));
  if (preg_match('/\.(co|com|org|net|gov|ac)\.[a-z]{2}$/', $bh)) $root = implode('.', array_slice(explode('.', $bh), -3));
  $out = [];
  if (!preg_match_all('~<a\b[^>]*href\s*=\s*["\']([^"\']+)["\'][^>]*>(.*?)</a>~is', $html, $m, PREG_SET_ORDER)) return [];
  foreach ($m as $a) {
    $h = html_entity_decode(trim($a[1]), ENT_QUOTES | ENT_HTML5, 'UTF-8'); if ($h === '' || $h[0] === '#' || preg_match('~^(javascript|mailto|tel|data):~i', $h)) continue;
    if (!preg_match('~^https?://~i', $h)) { $b = parse_url($base); $r = ($b['scheme'] ?? 'https') . '://' . ($b['host'] ?? '') . (isset($b['port']) ? ':' . $b['port'] : ''); $h = str_starts_with($h, '//') ? ($b['scheme'] ?? 'https') . ':' . $h : ($h[0] === '/' ? $r . $h : $r . preg_replace('~/[^/]*$~', '/', $b['path'] ?? '/') . $h); }
    $h = preg_replace('~#.*$~', '', $h); $host = preg_replace('/^www\./', '', strtolower((string) parse_url($h, PHP_URL_HOST)));
    if ($host === '' || ($host !== $root && !str_ends_with($host, '.' . $root))) continue;
    $t = trim(preg_replace('/\s+/', ' ', html_entity_decode(strip_tags($a[2]), ENT_QUOTES | ENT_HTML5, 'UTF-8'))); $path = strtolower((string) parse_url($h, PHP_URL_PATH) . '?' . (string) parse_url($h, PHP_URL_QUERY));
    if (preg_match('~(login|signin|register|registration|contact|career|privacy|terms|cookie|gallery|photo|video|news|blog|press|media|download|sitemap|tender|feedback|faq|book-?(a)?-?stand|visitor-?reg|\.(pdf|jpe?g|png|zip|docx?|xlsx?))~', $path)) continue;
    if (!preg_match('~(event|exhibit|expo|fair|calendar|upcoming|show|trade|edition|schedule|programme|program|forthcoming|next|page[=/-]?\d|^\d+$)~i', $t . ' ' . $path)) continue;
    if (preg_match('~(conference|summit|symposium|seminar|webinar|award|past|archive|previous|post-?show)~i', $t . ' ' . $path)) continue;
    $out[$h] = ['url' => mb_substr($h, 0, 500), 'title' => mb_substr($t, 0, 100)];
    if (count($out) >= 30) break;
  }
  unset($out[$base]);
  return array_values($out);
}
function xp_chunks($text, $size) {
  $out = []; $cur = '';
  foreach (preg_split("/\n/", $text) as $line) {
    if (mb_strlen($line) > $size) { foreach (mb_str_split($line, $size) as $p) { if ($cur !== '') $out[] = $cur; $cur = $p; } continue; }
    if (mb_strlen($cur) + mb_strlen($line) + 1 > $size && $cur !== '') { $out[] = $cur; $cur = implode("\n", array_slice(explode("\n", $cur), -6)); }   // repeat the last few lines so an item on the edge is not cut
    $cur .= ($cur === '' ? '' : "\n") . $line;
  }
  if (trim($cur) !== '') $out[] = $cur;
  return $out;
}
function xp_json($text) { $a = strpos($text, '{'); $z = strrpos($text, '}'); return $a !== false && $z !== false ? json_decode(substr($text, $a, $z - $a + 1), true) : null; }
function xp_docx_text($path) {
  if (!class_exists('ZipArchive')) fail('This server cannot open Word files. Save it as PDF and upload that.');
  $z = new ZipArchive(); if ($z->open($path) !== true) fail('Could not open this Word file. Save it as PDF and upload that.');
  $xml = (string) $z->getFromName('word/document.xml'); $z->close();
  $xml = preg_replace(['~</w:p>~', '~<w:tab/>~', '~<w:br/>~', '~</w:tc>~'], ["\n", "\t", "\n", "\t"], $xml);
  return trim(html_entity_decode(strip_tags($xml), ENT_QUOTES | ENT_XML1, 'UTF-8'));
}
function xp_sheet_text($path, $name) {
  require_once __DIR__ . '/sheet.php';
  try { $d = sheet_read($path, $name); } catch (Exception $e) { fail($e->getMessage()); }
  $rows = [];
  foreach ((array) $d['rows'] as $r) { $cells = (array) ($r['c'] ?? $r); $line = implode("\t", array_map(fn($c) => trim(preg_replace('/\s+/', ' ', is_array($c) ? '' : (string) $c)), $cells)); if (trim($line) !== '') $rows[] = $line; }
  return implode("\n", $rows);
}

const XP_EXPO_PROMPT = 'Below is text taken from a web page about trade exhibitions (expos / trade fairs / shows). Today is %s. Page address: %s.' . "\n"
  . 'List EVERY exhibition the page describes (one page can be a single expo, or a calendar listing many).' . "\n"
  . 'IMPORTANT: many shows run several editions in different cities on different dates (e.g. ACETECH Mumbai, ACETECH Delhi, ACETECH Bengaluru, ACETECH Hyderabad). '
  . 'List EACH city edition as its own entry with its own dates and venue, and put the city in the name (e.g. "ACETECH Mumbai 2026"). Look at the whole text, including menus, "upcoming shows" lists, tickers, banners and footers. Include future editions; skip editions that are clearly over.' . "\n"
  . 'For each give:' . "\n"
  . '- name: the official exhibition name with the city (for multi-city shows) and the year or edition if shown' . "\n"
  . '- venue: the exhibition centre / venue name' . "\n"
  . '- city, country' . "\n"
  . '- start_date, end_date: YYYY-MM-DD. Work out the year from the page and today\'s date. If the exact day is not given leave it ""' . "\n"
  . '- halls: hall numbers or names if the page mentions them (e.g. "Hall 1-5, 7")' . "\n"
  . '- organiser' . "\n"
  . '- industry: the sectors / products shown, in a few words' . "\n"
  . '- website: the official website of that exhibition, if a link is given' . "\n"
  . '- exhibitor_list_url: a link to its exhibitor list / exhibitor directory / floor plan, if the page has one' . "\n"
  . '- description: one or two short sentences, from the page' . "\n"
  . '- conference: if a conference / summit / seminar runs alongside this exhibition, its name and dates in a few words; otherwise ""' . "\n"
  . 'ONLY list exhibitions where companies take stalls / booths to show products (expo, exhibition, trade fair, trade show, mela). Do NOT list stand-alone conferences, summits, symposiums, seminars, webinars, workshops, award nights, meetings or B2B meet-ups — even if the page lists them as events. If a conference is attached to an exhibition, list the exhibition and put the conference in "conference".' . "\n"
  . 'Use only what the text says. Never invent details; use "" when something is not on the page.' . "\n"
  . 'Also list in "other_pages" up to 12 links from this text (they appear as [https://...] after link words) that are likely to list MORE exhibitions or give their full details: the events / exhibitions / trade-fair calendar page, "upcoming events", the next page of an events list, or the page of a single exhibition or city edition whose dates and venue are not given here. Do not include conference-only, news, gallery, contact or registration pages. Leave it empty if there are none.' . "\n"
  . 'Reply with JSON only: {"expos":[{"name":"","venue":"","city":"","country":"","start_date":"","end_date":"","halls":"","organiser":"","industry":"","website":"","exhibitor_list_url":"","description":"","conference":""}],"other_pages":[{"url":"","title":""}]}';

const XP_ROWS_PROMPT = 'This is %s of the exhibitor list for the exhibition "%s". Pick out EVERY exhibitor company in it.' . "\n"
  . 'Reply with one line per exhibitor and nothing else — no header, no numbering, no notes. Separate the columns with a TAB character:' . "\n"
  . 'company<TAB>contact person<TAB>phone<TAB>email<TAB>hall / stall no.<TAB>city / country<TAB>website<TAB>products' . "\n"
  . 'Leave a column empty when it is not given. Copy names, numbers and emails exactly; never invent anything. Each company once. If there are no exhibitors in this part, reply NONE.';

function xp_rows_parse($text) {
  $out = []; $seen = [];
  foreach (preg_split("/\r?\n/", $text) as $line) {
    if (trim($line) === '' || strtoupper(trim($line)) === 'NONE') continue;
    $c = strpos($line, "\t") !== false ? explode("\t", $line) : (substr_count($line, '|') >= 2 ? explode('|', trim($line, " |")) : null);
    if (!$c) continue;
    $c = array_map(fn($x) => trim(preg_replace('/\s+/', ' ', $x), " \"'*"), $c);
    $co = mb_substr($c[0] ?? '', 0, 200); if ($co === '' || preg_match('/^(company|exhibitor|name)s?$/i', $co)) continue;
    $k = mb_strtolower($co); if (isset($seen[$k])) continue; $seen[$k] = 1;
    $em = strtolower($c[3] ?? ''); if ($em && !filter_var($em, FILTER_VALIDATE_EMAIL)) { preg_match('/[\w.+-]+@[\w-]+\.[\w.-]+/', $em, $mm); $em = $mm[0] ?? ''; }
    $out[] = ['company' => $co, 'person' => mb_substr($c[1] ?? '', 0, 120), 'phone' => mb_substr($c[2] ?? '', 0, 60), 'email' => $em, 'stall' => mb_substr($c[4] ?? '', 0, 80),
      'place' => mb_substr($c[5] ?? '', 0, 120), 'website' => mb_substr($c[6] ?? '', 0, 200), 'products' => mb_substr($c[7] ?? '', 0, 300)];
  }
  return $out;
}
// Fills empty details of an expo already in the list; returns [id, 'new' | 'updated' | 'same']
// the "core" of an expo name, so "HPCI India 2027" = "HPCI India" = "hpci-india" and "LogiMAT India 2027" = "Logimat India"
function xp_key($name) {
  $n = mb_strtolower(trim((string) $name));
  $n = preg_replace('/\b(19|20)\d{2}\b|\b\d{1,2}(st|nd|rd|th)\b/u', ' ', $n);                  // years, "12th"
  $n = preg_replace('/[^\p{L}\p{N}]+/u', ' ', $n);
  $k = trim(preg_replace('/\b(the|india|indian|international|intl|expo|exhibition|exhibitions|fair|trade|show|edition)\b/u', ' ', $n));
  $k = preg_replace('/\s+/', ' ', $k);
  return $k !== '' ? $k : preg_replace('/\s+/', ' ', trim($n));
}
// meaningful words of an expo name: "ISEE 2026 - International Sourcing Exposition for Elevators & Escalators (Third Edition)" → isee sourcing exposition elevator escalator
function xp_words($name) {
  $n = mb_strtolower((string) $name);
  $n = preg_replace('/\b(19|20)\d{2}\b|\b\d{1,2}(st|nd|rd|th)\b/u', ' ', $n);
  $n = preg_replace('/[^\p{L}\p{N}]+/u', ' ', $n);
  $stop = ['the', 'of', 'for', 'and', 'in', 'on', 'at', 'a', 'an', 'to', 'india', 'indian', 'international', 'intl', 'expo', 'exhibition', 'exhibitions', 'fair', 'trade', 'show', 'edition',
    'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'annual', 'e', 'b2b', 'event', 'events', 'new', 'delhi', 'mumbai', 'bengaluru', 'bangalore', 'chennai', 'hyderabad'];
  $w = []; foreach (preg_split('/\s+/', trim($n)) as $t) { if ($t === '' || in_array($t, $stop, true) || mb_strlen($t) < 2) continue; $t = preg_replace('/(ies)$/u', 'y', $t); $t = preg_replace('/(?<=[a-z]{3})s$/u', '', $t); $w[$t] = 1; }
  return array_keys($w);
}
// two names for the same expo? share most of their meaningful words (≥ $thr of the shorter name)
function xp_alike($a, $b, $thr = 0.75) { $x = xp_words($a); $y = xp_words($b); if (count($x) < 2 || count($y) < 2) return false; return count(array_intersect($x, $y)) / min(count($x), count($y)) >= $thr; }
// is this expo already in the calendar? same core name and dates within a week (or one has no date)
function xp_find($name, $start = null, $days = 7) {
  $k = xp_key($name); if ($k === '') return null;
  static $all = null; if ($all === null || !empty($GLOBALS['XP_FIND_FRESH'])) { $all = all('SELECT id, name, edate, end_date, city FROM ' . T('expos')); $GLOBALS['XP_FIND_FRESH'] = 0; }
  $best = null; $bd = PHP_INT_MAX;
  foreach ($all as $e) {
    $dd = !$start || !$e['edate'] ? 999 : abs(strtotime($e['edate']) - strtotime($start)) / 86400;
    if (xp_key($e['name']) === $k) { if ($dd !== 999 && $dd > $days) continue; }
    elseif (!($dd <= 2 && xp_alike($name, $e['name'], 0.8))) continue;   // very different wording, but same dates and nearly the same words
    if ($dd < $bd) { $best = $e; $bd = $dd; }
  }
  return $best;
}
function xp_upsert($x) {
  global $MID;
  $d = ['name' => s($x['name'] ?? null, 200), 'venue' => s($x['venue'] ?? null, 200), 'city' => s($x['city'] ?? null, 80), 'country' => s($x['country'] ?? null, 60),
    'edate' => xp_date($x['start_date'] ?? ''), 'end_date' => xp_date($x['end_date'] ?? ''), 'halls' => s($x['halls'] ?? null, 200), 'organiser' => s($x['organiser'] ?? null, 200),
    'industry' => s($x['industry'] ?? null, 250), 'website' => xp_url($x['website'] ?? ''), 'list_url' => xp_url($x['exhibitor_list_url'] ?? ''), 'description' => s($x['description'] ?? null, 2000),
    'source_url' => xp_url($x['source_url'] ?? '')];
  if (!$d['name']) return [0, 'skip'];
  if ($d['end_date'] && $d['edate'] && $d['end_date'] < $d['edate']) $d['end_date'] = null;
  $f = xp_find($d['name'], $d['edate']); $ex = $f ? one('SELECT * FROM ' . T('expos') . ' WHERE id = ?', [$f['id']]) : null;
  if ($ex) {
    $fill = []; foreach ($d as $k => $v) if ($k !== 'name' && $v !== null && (string) ($ex[$k] ?? '') === '') $fill[$k] = $v;
    if ($fill) { upd('expos', $ex['id'], $fill + ['updated_at' => now()]); return [(int) $ex['id'], 'updated']; }
    return [(int) $ex['id'], 'same'];
  }
  $GLOBALS['XP_FIND_FRESH'] = 1;
  return [ins('expos', array_filter($d, fn($v) => $v !== null) + ['name' => $d['name'], 'created_by' => $MID, 'created_at' => now()]), 'new'];
}
function xp_people($eid) {
  return all('SELECT a.*, u.name, u.department FROM ' . T('expo_assign') . ' a JOIN ' . T('users') . ' u ON u.id = a.user_id WHERE a.expo_id = ? ORDER BY u.name', [(int) $eid]);
}
