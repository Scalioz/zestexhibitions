<?php
// Stall cost estimator: admin keeps a rate card (rate per unit + usual wastage); sales, production and admin build estimates.
// Dimensions can be typed in ft / in / m / cm / mm — everything is converted to the unit the rate is set in.
if (!defined('ZEST_API')) exit;

const EST_UNITS = ['sqft' => ['per sq ft', 'area'], 'sqm' => ['per sq m', 'area'], 'rft' => ['per running ft', 'length'], 'rm' => ['per running m', 'length'], 'nos' => ['per piece', 'count'], 'lot' => ['lump sum', 'count']];
const EST_LEN = ['ft' => 0.3048, 'in' => 0.0254, 'm' => 1.0, 'cm' => 0.01, 'mm' => 0.001];   // to metres

function est_can() { global $ADMIN, $MODS; return $ADMIN || array_intersect(['records', 'ops'], $MODS); }
function est_need() { if (!est_can()) fail('Only sales, production and admin use the cost estimator.', 403); }
function est_cfg() { return array_replace(['margin' => 15, 'markup' => 25], (array) setting('est_cfg', [])); }
function est_m($v, $u) { return max(0, (float) $v) * (EST_LEN[$u] ?? 1); }
// quantity of one line in the rate's own unit
function est_qty($l, $unit) {
  $n = max(0, (float) ($l['count'] ?? 1));
  $basis = EST_UNITS[$unit][1] ?? 'count';
  if ($basis === 'area') { $a = est_m($l['l'] ?? 0, $l['lu'] ?? 'ft') * est_m($l['h'] ?? 0, $l['hu'] ?? 'ft'); return ($unit === 'sqft' ? $a / 0.09290304 : $a) * $n; }
  if ($basis === 'length') { $m = est_m($l['l'] ?? 0, $l['lu'] ?? 'ft'); return ($unit === 'rft' ? $m / 0.3048 : $m) * $n; }
  return $n;
}
// recompute an estimate on the server (never trust the browser's sums)
function est_calc($lines, $margin, $markup = 0) {
  $out = []; $sub = 0; $wst = 0;
  foreach ($lines as $l) {
    $unit = isset(EST_UNITS[$l['unit'] ?? '']) ? $l['unit'] : 'nos';
    $rate = round(max(0, (float) ($l['rate'] ?? 0)), 2); $w = min(100, max(0, (float) ($l['wastage'] ?? 0)));
    $q = round(est_qty($l, $unit), 3); $base = round($q * $rate, 2); $wa = round($base * $w / 100, 2);
    $out[] = ['item_id' => (int) ($l['item_id'] ?? 0) ?: null, 'name' => mb_substr(trim((string) ($l['name'] ?? '')), 0, 150) ?: 'Item', 'unit' => $unit, 'rate' => $rate, 'wastage' => $w,
      'l' => (float) ($l['l'] ?? 0), 'lu' => isset(EST_LEN[$l['lu'] ?? '']) ? $l['lu'] : 'ft', 'h' => (float) ($l['h'] ?? 0), 'hu' => isset(EST_LEN[$l['hu'] ?? '']) ? $l['hu'] : 'ft',
      'count' => (float) ($l['count'] ?? 1), 'note' => mb_substr(trim((string) ($l['note'] ?? '')), 0, 200), 'qty' => $q, 'amount' => $base, 'wastage_amt' => $wa];
    $sub += $base; $wst += $wa;
  }
  $margin = min(100, max(0, (float) $margin)); $ma = round(($sub + $wst) * $margin / 100, 2);
  $tot = round($sub + $wst + $ma, 2); $markup = min(500, max(0, (float) $markup)); $mk = round($tot * $markup / 100, 2);
  foreach ($out as &$l) $l['client_amt'] = round(($l['amount'] + $l['wastage_amt']) * (1 + $margin / 100) * (1 + $markup / 100), 2); unset($l);
  return ['lines' => $out, 'subtotal' => round($sub, 2), 'wastage_amt' => round($wst, 2), 'margin_pct' => $margin, 'margin_amt' => $ma, 'total' => $tot, 'markup_pct' => $markup, 'markup_amt' => $mk, 'client_total' => round($tot + $mk, 2)];
}
function est_row($id) {
  global $ADMIN, $MID, $MODS;
  $e = one('SELECT * FROM ' . T('estimates') . ' WHERE id = ?', [(int) $id]) ?? fail('Estimate not found.', 404);
  // sales see their own estimates and those for their clients; production and admin see all
  if (!$ADMIN && !in_array('ops', $MODS, true) && (int) $e['created_by'] !== $MID && !($e['client_id'] && (int) val('SELECT owner_id FROM ' . T('clients') . ' WHERE id = ?', [$e['client_id']]) === $MID)) fail('This estimate belongs to someone else.', 403);
  return $e;
}

switch ($A) {

case 'est_meta':   // rate card + the clients / orders this person may attach an estimate to
  est_need();
  $all = $ADMIN || in_array('ops', $MODS, true);
  $cl = all('SELECT id, company FROM ' . T('clients') . ($all ? '' : ' WHERE owner_id = ' . $MID) . ' ORDER BY company');
  $ids = array_column($cl, 'id') ?: [0];
  $orders = all('SELECT id, client_id, expo, area_sqm, start_date FROM ' . T('projects') . ' WHERE client_id IN (' . implode(',', array_map('intval', $ids)) . ') ORDER BY start_date DESC, id DESC');
  out(['items' => all('SELECT * FROM ' . T('est_items') . ($ADMIN && !empty($in['all']) ? '' : ' WHERE active = 1') . ' ORDER BY sort, id'), 'units' => array_map(fn($u) => $u[0], EST_UNITS),
    'basis' => array_map(fn($u) => $u[1], EST_UNITS), 'cfg' => est_cfg(), 'clients' => $cl, 'orders' => $orders, 'can_rates' => $ADMIN]);

case 'est_list':
  est_need();
  $w = ''; $p = [];
  if (!$ADMIN && !in_array('ops', $MODS, true)) { $w = ' WHERE e.created_by = ? OR c.owner_id = ?'; $p = [$MID, $MID]; }
  $rows = all('SELECT e.id, e.title, e.client_id, e.project_id, e.area_sqm, e.total, e.margin_pct, e.markup_pct, e.client_total, e.created_by, e.created_at, e.updated_at, c.company, p.expo FROM ' . T('estimates') . ' e LEFT JOIN ' . T('clients') . ' c ON c.id = e.client_id LEFT JOIN ' . T('projects') . ' p ON p.id = e.project_id' . $w . ' ORDER BY COALESCE(e.updated_at, e.created_at) DESC LIMIT 500', $p);
  $um = users_map(); foreach ($rows as &$r) $r['by'] = $um[$r['created_by']] ?? ''; unset($r);
  out(['rows' => $rows]);

case 'est_get':
  est_need(); $e = est_row($in['id'] ?? 0); $e['lines'] = json_decode($e['lines_json'] ?: '[]', true); unset($e['lines_json']);
  $um = users_map(); $e['by'] = $um[$e['created_by']] ?? ''; $e['upd_by'] = $um[$e['updated_by']] ?? '';
  out(['estimate' => $e]);

case 'est_save':
  est_need();
  $title = s($in['title'] ?? null, 200) ?? fail('Give the estimate a name, e.g. the expo or client.');
  $lines = array_values(array_filter((array) ($in['lines'] ?? []), fn($l) => is_array($l) && trim((string) ($l['name'] ?? '')) !== ''));
  if (!$lines) fail('Add at least one item.');
  $cid = (int) ($in['client_id'] ?? 0) ?: null; $pid = (int) ($in['project_id'] ?? 0) ?: null;
  if ($cid && !$ADMIN && !in_array('ops', $MODS, true) && (int) val('SELECT owner_id FROM ' . T('clients') . ' WHERE id = ?', [$cid]) !== $MID) fail('Pick one of your own clients.');
  if ($pid && (int) val('SELECT client_id FROM ' . T('projects') . ' WHERE id = ?', [$pid]) !== (int) $cid) $pid = null;
  $c = est_calc($lines, $in['margin_pct'] ?? est_cfg()['margin'], $in['markup_pct'] ?? est_cfg()['markup']);
  $row = ['title' => $title, 'client_id' => $cid, 'project_id' => $pid, 'area_sqm' => is_numeric($in['area_sqm'] ?? '') ? round((float) $in['area_sqm'], 2) : null, 'lines_json' => json_encode($c['lines']),
    'margin_pct' => $c['margin_pct'], 'subtotal' => $c['subtotal'], 'wastage_amt' => $c['wastage_amt'], 'margin_amt' => $c['margin_amt'], 'total' => $c['total'], 'markup_pct' => $c['markup_pct'], 'markup_amt' => $c['markup_amt'], 'client_total' => $c['client_total'], 'notes' => s($in['notes'] ?? null, 2000), 'updated_by' => $MID, 'updated_at' => now()];
  if (!empty($in['id'])) { est_row($in['id']); upd('estimates', (int) $in['id'], $row); $id = (int) $in['id']; }
  else $id = ins('estimates', $row + ['created_by' => $MID, 'created_at' => now()]);
  out(['id' => $id] + $c);

case 'est_del':
  est_need(); $e = est_row($in['id'] ?? 0);
  if (!$ADMIN && (int) $e['created_by'] !== $MID) fail('Only the person who made it, or admin, can delete it.', 403);
  q('DELETE FROM ' . T('estimates') . ' WHERE id = ?', [$e['id']]); out(['ok' => true]);

case 'est_rates_save':   // admin: the whole rate card + default vendor margin in one go
  need_admin();
  $keep = [];
  foreach ((array) ($in['items'] ?? []) as $i => $r) {
    $name = s($r['name'] ?? null, 150); if (!$name) continue;
    $row = ['category' => s($r['category'] ?? null, 60), 'name' => $name, 'unit' => isset(EST_UNITS[$r['unit'] ?? '']) ? $r['unit'] : 'nos', 'rate' => round(max(0, (float) ($r['rate'] ?? 0)), 2),
      'wastage' => min(100, max(0, (float) ($r['wastage'] ?? 0))), 'note' => s($r['note'] ?? null, 300), 'active' => !empty($r['active']) ? 1 : 0, 'sort' => $i + 1];
    $old = !empty($r['id']) ? one('SELECT * FROM ' . T('est_items') . ' WHERE id = ?', [(int) $r['id']]) : null;
    if ($old) { if ((float) $old['rate'] !== $row['rate'] || $old['unit'] !== $row['unit'] || (float) $old['wastage'] !== $row['wastage']) $row['updated_at'] = now(); upd('est_items', $old['id'], $row); $keep[] = (int) $old['id']; }
    else $keep[] = ins('est_items', $row + ['updated_at' => now()]);
  }
  // items removed from the list are only hidden, so old estimates still read fine
  if ($keep) q('UPDATE ' . T('est_items') . ' SET active = 0 WHERE id NOT IN (' . implode(',', array_map('intval', $keep)) . ')');
  if (isset($in['margin'])) set_setting('est_cfg', ['margin' => min(100, max(0, (float) $in['margin'])), 'markup' => min(500, max(0, (float) ($in['markup'] ?? est_cfg()['markup'])))]);
  out(['ok' => true]);
}
fail('Unknown action.', 404);
