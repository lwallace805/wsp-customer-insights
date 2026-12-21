// Historical Performance (/history) — reads every closed cohort from the
// "Professional Certificates Channel Performance" tracker
// (COHORT_TRACKER_DOC_ID, 16Me7guESIVYQsIUsVk2y9bWYYtMu9RbBm8X-dWtpZFk).
//
// Two layers, both read live:
//   1. The "Summary" tab — one column per cohort term, Wharton then CBS. The
//      reconciled enrollment totals (B2B split out) and lead counts come from
//      here; it is what the team reports. Columns are found by their term
//      header, and each run of term columns is assigned to the school whose
//      header ("Wharton", "CBS") sits over it — the CBS header is not above the
//      first CBS column, so the match is "inside or just before the run".
//   2. Each "<School> <Term> Cohort" tab (older Wharton tabs drop the prefix:
//      "Spring 2024 Cohort"). An "Overall Performance" block plus one block per
//      program, each a channel table with a total row. Spend, channel mix,
//      paid-ads figures and every per-program number come from here.
//
// The cohort tabs come in two layouts:
//   V1 (Spring 2023 → Spring 2026): channel in column A ("Ads - Google / FB /
//      LI / Other", "Emails to WSP Leads and Customers", …), closed by "Grand
//      Total" (B2B incl.) and "Grand Total Excl. B2B" — sometimes labelled
//      "Grand Total Ex. B2B", "Grand Total Excluding B2B", or just a second
//      "Grand Total " — and on Fall 2025 a "Grand Total Excl. Bots + B2B".
//   V2 (Fall 2026 on): Paid/Non-Paid tier → Channel → Sub-Channel in A/B/C,
//      closed by "Total (No B2B)" and "Total All" (CBS: a single "Total" with
//      an "Enterprise | B2B" row above it).
// Block titles carry stale terms ("PE Fall 2024 Marketing Performance" inside
// the Spring 2024 tab), so only the program word in a title is trusted.
//
// Nothing here corrects the sheet. Where the dashboard's own arithmetic does
// not reproduce a Summary-tab cell, the difference is reported (`diffs`) with
// its likely cause rather than silently picking one.

import { google } from 'googleapis';
import { unstable_cache } from 'next/cache';
import { COHORT_TRACKER_DOC_ID } from '@/lib/sheets';
import { COHORT_WINDOWS, todayET } from '@/lib/cohortCalendar';
import { getServiceAccountEmail } from '@/lib/performance/paidAggregate';
import {
  CHANNEL_GROUPS, PAID_GROUPS, PROGRAMS, PROGRAM_LABEL,
  parseTerm, termShort,
  type Block, type ChannelFigures, type ChannelGroup, type Figures, type HistCohort,
  type HistProgram, type HistSchool, type HistoryData, type HistoryResult, type SheetDiff,
} from './types';

function getAuth() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY is not set');
  return new google.auth.GoogleAuth({
    credentials: JSON.parse(raw),
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
}

const text = (c: unknown) => String(c ?? '').replace(/\s+/g, ' ').trim();
const lower = (c: unknown) => text(c).toLowerCase();

/** Number from a formatted cell: "$1,052,448.43", "9.5%", "3.37x", "1,167".
 *  Blank, "-", "NM" and "#DIV/0!"-style errors are null. */
function num(c: unknown): number | null {
  const s = text(c);
  if (!s || s === '-' || s.startsWith('#') || /^nm$/i.test(s)) return null;
  const neg = /^\(.*\)$/.test(s) || s.startsWith('-');
  const n = parseFloat(s.replace(/[$,%x()\s-]/gi, ''));
  if (isNaN(n)) return null;
  return neg ? -n : n;
}

/** How precise a formatted cell is — "9.5%" → 1, "$39" → 0, "3.37x" → 2. */
const decimalsOf = (c: unknown) => text(c).match(/\.(\d+)/)?.[1].length ?? 0;

/** The tracker's ROAS revenue per enrollment: "AOV Increased from $4,500 to
 *  $4,660 starting in C2'25". */
const aovFor = (order: number) => (order >= 20252 ? 4660 : 4500);

// ─── Summary tab ─────────────────────────────────────────────────────────────

interface SummaryCol {
  school: HistSchool;
  term: string;
  col: number;
  total: number | null;
  b2b: number | null;
  excl: number | null;
  paid: number | null;
  organic: number | null;
  leads: number | null;
  leadsExBots: number | null;
  /** Raw cells kept for the precision-aware diff. */
  cells: Partial<Record<'cvr' | 'cpl' | 'cpe' | 'ppcRoas' | 'roas', string>>;
}

function parseSummary(rows: string[][], warnings: string[]): SummaryCol[] {
  const termRowIdx = rows.findIndex(r => (r ?? []).some(c => /^term$/i.test(text(c))));
  if (termRowIdx < 0) throw new Error('Summary tab: no "Term" row');
  const termRow = rows[termRowIdx];
  const labelCol = termRow.findIndex(c => /^term$/i.test(text(c)));

  // Runs of term columns, separated by a blank column. The first non-term,
  // non-blank cell (the "Spring '25 vs. Spring '24" comparisons) ends the scan.
  const runs: Array<{ start: number; end: number; cols: Array<{ col: number; term: string }> }> = [];
  let cur: (typeof runs)[number] | null = null;
  for (let c = labelCol + 1; c < termRow.length; c++) {
    const t = text(termRow[c]);
    if (parseTerm(t)) {
      if (!cur) { cur = { start: c, end: c, cols: [] }; runs.push(cur); }
      cur.end = c;
      cur.cols.push({ col: c, term: t });
    } else if (t === '') {
      cur = null;
    } else break;
  }
  if (runs.length === 0) throw new Error('Summary tab: no cohort term columns');

  // School headers above the term row.
  const headers: Array<{ col: number; school: HistSchool }> = [];
  for (const r of rows.slice(0, termRowIdx)) {
    (r ?? []).forEach((c, col) => {
      const t = lower(c);
      if (t === 'wharton') headers.push({ col, school: 'wharton' });
      else if (t === 'cbs' || t === 'cbsee' || t === 'columbia') headers.push({ col, school: 'columbia' });
    });
  }

  const label = (r: string[] | undefined) => lower(r?.[labelCol]).replace(/\*+$/, '').trim();
  const body = rows.slice(termRowIdx + 1);
  const rowFor = (re: RegExp) => body.find(r => re.test(label(r)));
  const R = {
    paid: rowFor(/^traditional paid channels/),
    organic: rowFor(/^organic\/direct\/owned channels$/),
    total: rowFor(/^total enrollments$/),
    b2b: rowFor(/^b2b enrollments$/),
    excl: rowFor(/^total enrollments excl\.? b2b$/),
    leads: rowFor(/^total leads$/),
    leadsExBots: rowFor(/^total leads excl\.? bots$/),
    cvr: rowFor(/^lead per conversion$/),
    cpl: rowFor(/^cost per lead$/),
    cpe: rowFor(/^cost per enrollment$/),
    ppcRoas: rowFor(/^ppc roas$/),
    roas: rowFor(/^blended roas$/),
  };
  if (!R.total || !R.excl) throw new Error('Summary tab: enrollment rows not found');

  const out: SummaryCol[] = [];
  runs.forEach((run, i) => {
    const after = i === 0 ? -1 : runs[i - 1].end;
    const school = headers.find(h => h.col > after && h.col <= run.end)?.school;
    if (!school) {
      warnings.push(`Summary tab: no school header over ${run.cols.map(c => c.term).join(', ')} — skipped.`);
      return;
    }
    for (const { col, term } of run.cols) {
      const total = num(R.total?.[col]);
      const b2b = num(R.b2b?.[col]);
      const excl = num(R.excl?.[col]);
      if (total === null && excl === null) continue;
      if (total !== null && b2b !== null && excl !== null && total - b2b !== excl) {
        warnings.push(`Summary tab, ${school} ${term}: total ${total} − B2B ${b2b} ≠ excl.-B2B ${excl}.`);
      }
      const cells: SummaryCol['cells'] = {};
      for (const k of ['cvr', 'cpl', 'cpe', 'ppcRoas', 'roas'] as const) {
        const v = text(R[k]?.[col]);
        if (v) cells[k] = v;
      }
      out.push({
        school, term, col, total, b2b, excl,
        paid: num(R.paid?.[col]),
        organic: num(R.organic?.[col]),
        leads: num(R.leads?.[col]),
        leadsExBots: num(R.leadsExBots?.[col]),
        cells,
      });
    }
  });
  return out;
}

// ─── Cohort tabs ─────────────────────────────────────────────────────────────

type RowKind =
  | 'channel' | 'totalAll' | 'totalExB2B' | 'totalExBots' | 'grandTotal'
  | 'b2b' | 'skip' | 'unknown';

interface RawRow {
  kind: RowKind;
  group: ChannelGroup | null;
  label: string;
  enrolls: number | null;
  leads: number | null;
  spend: number | null;
}

interface ParsedBlock {
  title: string;
  kind: 'summary' | 'overall' | HistProgram | null;
  layout: 'v1' | 'v2';
  rows: RawRow[];
}

function blockKindOf(title: string): ParsedBlock['kind'] {
  const t = title.toLowerCase();
  if (/^summary/.test(t)) return 'summary';
  if (/^overall/.test(t)) return 'overall';
  if (/^(pe|private equity)\b/.test(t)) return 'pe';
  if (/^(re|real estate)\b/.test(t)) return 're';
  if (/^fp\s*&?\s*a\b/.test(t)) return 'fpa';
  if (/^(avi\b|applied value|buy[\s-]?side|hedge fund)/.test(t)) return 'avi';
  if (/^(rdi\b|rd\b|restructuring)/.test(t)) return 'rdi';
  if (/^(ai\b|artificial intelligence)/.test(t)) return 'ai';
  return null;
}

/** A channel-table header: "Enrolls" and "Leads" columns within A–O. */
function headerCols(row: string[] | undefined) {
  const h = (row ?? []).slice(0, 15).map(lower);
  const enrolls = h.indexOf('enrolls');
  const leads = h.indexOf('leads');
  if (enrolls < 0 || leads < 0) return null;
  return { enrolls, leads, spend: h.findIndex(x => x.startsWith('direct spend')) };
}

const isBlank = (row: string[] | undefined) => (row ?? []).slice(0, 12).every(c => text(c) === '');

function v1Group(label: string): { kind: RowKind; group: ChannelGroup | null } {
  if (!label || label.startsWith('*')) return { kind: 'skip', group: null };
  if (/^grand total/.test(label)) {
    if (/bots/.test(label)) return { kind: 'totalExBots', group: null };
    if (/excl|excluding|\bex\.?\s*b2b/.test(label)) return { kind: 'totalExB2B', group: null };
    return { kind: 'grandTotal', group: null };
  }
  const ch = (group: ChannelGroup) => ({ kind: 'channel' as const, group });
  if (/^ads\b/.test(label)) return ch('paid_ads');
  if (/^sponsored content/.test(label)) return ch('sponsored');
  if (/^paid affiliates?/.test(label)) return ch('affiliates');
  if (/^organic search/.test(label)) return ch('organic_search');
  if (/^ai referral/.test(label)) return ch('ai_referral');
  if (/^referrals?$/.test(label)) return ch('referral');
  if (/^(emails? to wsp|wsp social|wsp website)/.test(label)) return ch('owned');
  if (/^(offline|direct)/.test(label)) return ch('direct_offline');
  if (/^wsp b2b/.test(label)) return { kind: 'b2b', group: null };
  if (/^(b2b (cohort|enterprise)|traditional paid|organic\/direct)/.test(label)) return { kind: 'skip', group: null };
  return { kind: 'unknown', group: null };
}

const V2_CHANNELS: Record<string, ChannelGroup> = {
  'paid search': 'paid_ads', 'paid social': 'paid_ads', 'paid other': 'paid_ads',
  'paid affiliate': 'affiliates', 'paid affiliates': 'affiliates',
  'sponsored content': 'sponsored',
  'organic search': 'organic_search',
  'ai referral': 'ai_referral',
  referral: 'referral', referrals: 'referral',
  direct: 'direct_offline', offline: 'direct_offline', enrollment: 'direct_offline',
  'organic social': 'owned', lifecycle: 'owned', 'wall street prep': 'owned',
};

function v2Group(row: string[]): { kind: RowKind; group: ChannelGroup | null; label: string } {
  const tier = lower(row[0]);
  const ch = lower(row[1]);
  const sub = lower(row[2]);
  if (/^total \(no b2b\)/.test(sub)) return { kind: 'totalExB2B', group: null, label: sub };
  if (sub === 'total all' || sub === 'total') return { kind: 'totalAll', group: null, label: sub };
  if (tier === 'paid' || tier === 'non-paid') return { kind: 'skip', group: null, label: tier };
  if (tier === 'b2b' || ch === 'b2b') return { kind: 'b2b', group: null, label: 'b2b' };
  if (ch === '' || ch === '-' || ch === 'cohort' || ch === 'enterprise') return { kind: 'skip', group: null, label: ch };
  const group = V2_CHANNELS[ch];
  return group ? { kind: 'channel', group, label: ch } : { kind: 'unknown', group: null, label: ch };
}

function parseCohortTab(rows: string[][]): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  for (let i = 0; i < rows.length; i++) {
    const cols = headerCols(rows[i]);
    if (!cols) continue;
    let title = '';
    for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
      const t = text(rows[k]?.[0]);
      if (t) { title = t; break; }
    }
    const layout: 'v1' | 'v2' = /paid\s*\/\s*non-?paid/i.test(text(rows[i][0])) ? 'v2' : 'v1';
    const body: RawRow[] = [];
    let j = i + 1;
    for (; j < rows.length; j++) {
      const r = rows[j] ?? [];
      if (isBlank(r) || headerCols(r)) break;
      const cls = layout === 'v2'
        ? v2Group(r)
        : { ...v1Group(lower(r[0]).replace(/\*+$/, '').trim()), label: lower(r[0]) };
      body.push({
        kind: cls.kind,
        group: cls.group,
        label: cls.label,
        enrolls: num(r[cols.enrolls]),
        leads: num(r[cols.leads]),
        spend: cols.spend >= 0 ? num(r[cols.spend]) : null,
      });
    }
    // A V1 block's first plain "Grand Total" includes B2B; a second plain one
    // (the Spring 2024 FP&A block's "Grand Total ") is the excl.-B2B row.
    let plain = 0;
    for (const row of body) {
      if (row.kind !== 'grandTotal') continue;
      row.kind = plain++ === 0 ? 'totalAll' : 'totalExB2B';
    }
    blocks.push({ title, kind: blockKindOf(title), layout, rows: body });
    i = j - 1;
  }
  return blocks;
}

/** Null-tolerant sum for rows inside one table: a blank cell is a zero, but a
 *  column with no values at all stays null. */
function sumRows(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0 ? null : present.reduce((a, b) => a + b, 0);
}

function toBlock(pb: ParsedBlock, aov: number, where: string, notes: string[]): Block {
  const first = (k: RowKind) => pb.rows.find(r => r.kind === k) ?? null;
  const totalAll = first('totalAll');
  const totalEx = first('totalExB2B');
  const totalExBots = first('totalExBots');
  const b2b = first('b2b');

  const enrollsInclB2B = totalAll?.enrolls ?? null;
  const enrolls = totalEx?.enrolls
    ?? (enrollsInclB2B !== null && b2b?.enrolls != null ? enrollsInclB2B - b2b.enrolls : null);
  const leadsRaw = totalEx?.leads ?? totalAll?.leads ?? null;
  const exBots = totalExBots?.leads ?? null;
  const leads = exBots !== null && leadsRaw !== null && exBots > 0 && exBots <= leadsRaw ? exBots : leadsRaw;
  const spend = totalAll?.spend ?? totalEx?.spend ?? null;

  const channels: Partial<Record<ChannelGroup, ChannelFigures>> = {};
  for (const g of CHANNEL_GROUPS) {
    const rs = pb.rows.filter(r => r.kind === 'channel' && r.group === g);
    if (rs.length === 0) continue;
    const en = sumRows(rs.map(r => r.enrolls));
    const paid = PAID_GROUPS.includes(g);
    channels[g] = {
      enrolls: en,
      leads: sumRows(rs.map(r => r.leads)),
      spend: paid ? sumRows(rs.map(r => r.spend)) ?? 0 : null,
      revenue: paid && en !== null ? en * aov : null,
    };
  }

  for (const r of pb.rows) {
    if (r.kind === 'unknown' && r.enrolls !== null) {
      notes.push(`${where}: unrecognised row "${r.label}" (${r.enrolls} enrollments) left out of the channel mix.`);
    }
  }
  // Lead-generating channels can't convert most of their leads; a channel that
  // does almost always has its enrollment or lead cells swapped with a
  // neighbour (Wharton Spring 2026: AI referral 102 enrollments on 146 leads,
  // organic search 21 on 1,514).
  for (const g of ['organic_search', 'ai_referral', 'referral'] as const) {
    const c = channels[g];
    if (c?.enrolls != null && c.leads && c.enrolls >= 20 && c.enrolls / c.leads > 0.4) {
      notes.push(`${where}: ${g.replace('_', ' ')} shows ${c.enrolls} enrollments on ${c.leads} leads (${Math.round(c.enrolls / c.leads * 100)}% CVR) — cells look swapped in the sheet; shown as stated.`);
    }
  }
  const chSum = sumRows(CHANNEL_GROUPS.map(g => channels[g]?.enrolls ?? null));
  if (enrolls !== null && chSum !== null && Math.abs(chSum - enrolls) > 0) {
    notes.push(`${where}: channel rows sum to ${chSum} enrollments vs the block total ${enrolls}.`);
  }

  const pa = channels.paid_ads;
  const ppcEnrolls = pa?.enrolls ?? null;
  const paidEnrolls = pa || channels.sponsored
    ? (pa?.enrolls ?? 0) + (channels.sponsored?.enrolls ?? 0)
    : null;
  return {
    figures: {
      enrolls, enrollsInclB2B, leads, leadsRaw, spend,
      revenue: enrolls !== null ? enrolls * aov : null,
      paidEnrolls,
      ppcEnrolls,
      ppcSpend: pa?.spend ?? null,
      ppcRevenue: ppcEnrolls !== null ? ppcEnrolls * aov : null,
    },
    channels,
  };
}

function tabFor(school: HistSchool, term: string, tabs: Map<string, string>): string | null {
  const candidates = school === 'columbia'
    ? [`CBS ${term} Cohort`, `Columbia ${term} Cohort`]
    : [`Wharton ${term} Cohort`, `${term} Cohort`];
  for (const c of candidates) {
    const hit = tabs.get(c.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

// ─── Sheet-vs-dashboard differences ──────────────────────────────────────────

function diffsFor(s: SummaryCol, f: Figures, layout: 'v1' | 'v2' | null): SheetDiff[] {
  const out: SheetDiff[] = [];
  const check = (
    metric: SheetDiff['metric'], cell: string | undefined, scale: number,
    mine: number | null, reason: (sheet: number) => string,
  ) => {
    const sv = num(cell);
    if (sv === null || mine === null) return;
    const sheet = sv * scale;
    // Beyond the cell's own display precision AND more than 1% apart — the
    // sheet's 2-decimal ROAS cells wobble by ~0.2% against their own inputs.
    const tol = Math.max(0.5 * Math.pow(10, -decimalsOf(cell)) * scale * 1.05, Math.abs(mine) * 0.01);
    if (Math.abs(sheet - mine) > tol) out.push({ metric, sheet, dashboard: mine, reason: reason(sheet) });
  };
  const botsInLeads = f.leads !== null && f.leadsRaw !== null && f.leads !== f.leadsRaw;
  const v2 = layout === 'v2';

  check('cvr', s.cells.cvr, 0.01,
    f.enrolls !== null && f.leads ? f.enrolls / f.leads : null,
    () => botsInLeads
      ? `Sheet divides by all ${f.leadsRaw?.toLocaleString()} leads; the dashboard uses ${f.leads?.toLocaleString()} excl. bots.`
      : 'Sheet formula uses a different lead or enrollment count.');
  check('cpl', s.cells.cpl, 1,
    f.spend !== null && f.leads ? f.spend / f.leads : null,
    sheet => botsInLeads
      ? `Sheet divides by all ${f.leadsRaw?.toLocaleString()} leads; the dashboard uses ${f.leads?.toLocaleString()} excl. bots.`
      : f.spend ? `Sheet cell implies ≈${Math.round(f.spend / sheet).toLocaleString()} leads.` : 'Different basis.');
  check('cpe', s.cells.cpe, 1,
    f.spend !== null && f.enrolls ? f.spend / f.enrolls : null,
    sheet => f.spend
      ? `Sheet cell implies ≈${Math.round(f.spend / sheet).toLocaleString()} enrollments vs ${f.enrolls?.toLocaleString()} B2C on the same tab.`
      : 'Different basis.');
  check('ppcRoas', s.cells.ppcRoas, 1,
    f.ppcRevenue !== null && f.ppcSpend ? f.ppcRevenue / f.ppcSpend : null,
    () => v2
      ? 'On the V2 tab the sheet\'s PPC ROAS is the whole "Paid" tier (affiliates and sponsored included).'
      : 'Sheet formula uses a different paid basis or AOV.');
  check('roas', s.cells.roas, 1,
    f.revenue !== null && f.spend ? f.revenue / f.spend : null,
    () => 'Sheet formula uses a different enrollment count or AOV.');
  if (s.paid !== null && f.paidEnrolls !== null && s.paid !== f.paidEnrolls) {
    out.push({
      metric: 'paidEnrolls', sheet: s.paid, dashboard: f.paidEnrolls,
      reason: v2
        ? `Sheet's paid row is the V2 "Paid" tier, which also counts affiliates (${s.paid - f.paidEnrolls}).`
        : 'Sheet\'s paid row differs from paid ads + sponsored on the cohort tab.',
    });
  }
  return out;
}

// ─── Assembly ────────────────────────────────────────────────────────────────

async function fetchHistory(): Promise<HistoryData> {
  const spreadsheetId = COHORT_TRACKER_DOC_ID;
  const sheets = google.sheets({ version: 'v4', auth: getAuth() });
  const [meta, summaryRes] = await Promise.all([
    sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties.title,sheets.properties.sheetId' }),
    sheets.spreadsheets.values.get({ spreadsheetId, range: `'Summary'!A1:AZ60` }),
  ]);
  const warnings: string[] = [];
  const summary = parseSummary((summaryRes.data.values ?? []) as string[][], warnings);

  const tabs = new Map(
    (meta.data.sheets ?? []).map(s => {
      const t = s.properties?.title ?? '';
      return [t.trim().toLowerCase(), t] as const;
    }),
  );
  const gids = new Map((meta.data.sheets ?? []).map(s => [s.properties?.title ?? '', s.properties?.sheetId ?? null]));
  const wanted = summary.map(s => ({ s, tab: tabFor(s.school, s.term, tabs) }));
  const toRead = wanted.filter((w): w is { s: SummaryCol; tab: string } => w.tab !== null);
  for (const w of wanted) {
    if (!w.tab) warnings.push(`No cohort tab found for ${w.s.school === 'wharton' ? 'Wharton' : 'CBS'} ${w.s.term} — totals only.`);
  }
  const batch = toRead.length
    ? await sheets.spreadsheets.values.batchGet({
      spreadsheetId,
      ranges: toRead.map(w => `'${w.tab}'!A1:L450`),
    })
    : null;
  const tabRows = new Map<string, string[][]>();
  toRead.forEach((w, i) => tabRows.set(w.tab, (batch?.data.valueRanges?.[i]?.values ?? []) as string[][]));

  const cohorts: HistCohort[] = [];
  for (const { s, tab } of wanted) {
    const p = parseTerm(s.term)!;
    const order = p.year * 10 + p.n;
    const aov = aovFor(order);
    const schoolName = s.school === 'wharton' ? 'Wharton' : 'CBS';
    const notes: string[] = [];
    // The tracker is a closed-cohort record, but nothing stops a column being
    // added early. A cohort still inside its enrollment window is flagged so
    // the page never presents a to-date count as a final.
    const cal = COHORT_WINDOWS.find(w => w.family === s.school && w.termLabel === s.term);
    const inProgress = cal ? todayET() <= cal.extEnds : false;
    if (inProgress) {
      warnings.push(`${schoolName} ${s.term} is still enrolling (closes ${cal!.extEnds}); its tracker column is a to-date figure, marked *.`);
    }

    const blocks = tab ? parseCohortTab(tabRows.get(tab) ?? []) : [];
    const overallPb = blocks.find(b => b.kind === 'overall') ?? null;
    const overall = overallPb ? toBlock(overallPb, aov, `${tab} · Overall`, notes) : null;
    if (tab && !overall) notes.push(`${tab}: no "Overall Performance" block found.`);
    for (const b of blocks) {
      if (b.kind === null) notes.push(`${tab}: block "${b.title}" not recognised as a program — skipped.`);
    }

    // Cohort totals: enrollments and leads from the Summary tab (reconciled),
    // everything that needs the channel table from the cohort tab.
    const ov = overall?.figures;
    const enrolls = s.excl ?? ov?.enrolls ?? null;
    const leadsRaw = s.leads ?? ov?.leadsRaw ?? null;
    const exBots = s.leadsExBots;
    const leads = exBots !== null && leadsRaw !== null && exBots > 0 && exBots <= leadsRaw
      ? exBots
      : ov?.leads !== undefined && ov.leads !== null && ov.leadsRaw === leadsRaw ? ov.leads : leadsRaw;
    const totalFigures: Figures = {
      enrolls,
      enrollsInclB2B: s.total ?? ov?.enrollsInclB2B ?? null,
      leads,
      leadsRaw,
      spend: ov?.spend ?? null,
      revenue: enrolls !== null ? enrolls * aov : null,
      paidEnrolls: ov?.paidEnrolls ?? null,
      ppcEnrolls: ov?.ppcEnrolls ?? null,
      ppcSpend: ov?.ppcSpend ?? null,
      ppcRevenue: ov?.ppcRevenue ?? null,
    };
    if (ov && ov.enrolls !== null && enrolls !== null && ov.enrolls !== enrolls) {
      notes.push(`${tab} reports ${ov.enrolls} B2C enrollments vs ${enrolls} on the Summary tab; the Summary figure is used.`);
    }

    // Programs. Single-certificate cohorts have no program blocks: Wharton's
    // first three cohorts were PE only, and the CBS tabs are the AI program.
    const programs: Partial<Record<HistProgram, Block>> = {};
    const programBlocks = blocks.filter(b => b.kind && b.kind !== 'overall' && b.kind !== 'summary');
    for (const b of programBlocks) {
      const prog = b.kind as HistProgram;
      if (programs[prog]) { notes.push(`${tab}: second "${b.title}" block ignored.`); continue; }
      if ((s.school === 'columbia') !== (prog === 'ai')) {
        notes.push(`${tab}: "${b.title}" is not a ${schoolName} program — skipped.`);
        continue;
      }
      programs[prog] = toBlock(b, aov, `${tab} · ${PROGRAM_LABEL[prog]}`, notes);
    }
    const total: Block = { figures: totalFigures, channels: overall?.channels ?? {} };
    if (Object.keys(programs).length === 0 && overall) {
      programs[s.school === 'columbia' ? 'ai' : 'pe'] = total;
    }

    // Reconciliation: programs should sum to the cohort's B2C total; program
    // spend excludes brand search, so the remainder is reported, not hidden.
    const progList = PROGRAMS.map(k => programs[k]).filter((b): b is Block => !!b);
    const progEnrolls = sumRows(progList.map(b => b.figures.enrolls));
    if (enrolls !== null && progEnrolls !== null && progEnrolls !== enrolls) {
      notes.push(`Programs sum to ${progEnrolls} B2C enrollments vs ${enrolls} for the cohort.`);
    }
    const progSpend = progList.every(b => b.figures.spend !== null)
      ? sumRows(progList.map(b => b.figures.spend)) : null;
    const unattributedSpend = totalFigures.spend !== null && progSpend !== null
      ? Math.round((totalFigures.spend - progSpend) * 100) / 100 : null;

    cohorts.push({
      key: `${s.school}-${s.term.toLowerCase().replace(/\s+/g, '-')}`,
      school: s.school,
      term: s.term,
      short: termShort(s.term),
      code: `C${p.n}'${String(p.year).slice(2)}`,
      order,
      inProgress,
      aov,
      tab,
      tabGid: tab ? gids.get(tab) ?? null : null,
      layout: overallPb?.layout ?? null,
      total,
      programs,
      unattributedSpend,
      diffs: diffsFor(s, totalFigures, overallPb?.layout ?? null),
      notes,
    });
  }

  cohorts.sort((a, b) => a.order - b.order || a.school.localeCompare(b.school));
  return {
    fetchedAt: new Date().toISOString(),
    sheetId: spreadsheetId,
    summaryGid: gids.get('Summary') ?? null,
    cohorts,
    warnings,
  };
}

// The tracker changes when a cohort closes or a number is reconciled — hourly
// is plenty. `fresh` bypasses the cache (the page's refresh link).
const cachedFetch = unstable_cache(fetchHistory, ['history-tracker-v3'], { revalidate: 3600 });

export async function getHistory({ fresh = false } = {}): Promise<HistoryResult> {
  const sheetId = COHORT_TRACKER_DOC_ID;
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_KEY) {
    return { ok: false, needsAccess: false, error: 'GOOGLE_SERVICE_ACCOUNT_KEY is not set', serviceAccount: null, sheetId };
  }
  try {
    return { ok: true, data: fresh ? await fetchHistory() : await cachedFetch() };
  } catch (e) {
    const err = e as { code?: number; response?: { status?: number }; message?: string };
    const code = err.code ?? err.response?.status;
    const needsAccess = code === 403 || code === 404;
    return {
      ok: false,
      needsAccess,
      error: err.message ?? String(e),
      serviceAccount: needsAccess ? getServiceAccountEmail() : null,
      sheetId,
    };
  }
}
