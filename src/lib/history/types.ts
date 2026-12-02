// Historical Performance (/history) — shared types and metric math.
//
// Client-safe: no I/O here. The reader (./reader.ts) fills these from the
// "Professional Certificates Channel Performance" tracker; the page derives
// every ratio from the additive figures below, so a ratio can be recomputed
// for any slice (a program, a channel group, both schools summed) instead of
// averaging ratios — which is how the tracker's own cells disagree with each
// other in places (see `SheetDiff`).

export type HistSchool = 'wharton' | 'columbia';
export type HistProgram = 'pe' | 're' | 'fpa' | 'avi' | 'rdi' | 'ai';

/** Channel groups that exist under BOTH attribution layouts the tracker has
 *  used: V1 (Spring 2023 → Spring 2026, "Ads - Google / FB / LI / Other" …)
 *  and V2 (Fall 2026 on, Paid/Non-Paid → Channel → Sub-Channel). Finer V2
 *  channels fold into these; nothing finer is comparable across the switch. */
export type ChannelGroup =
  | 'paid_ads' | 'sponsored' | 'affiliates'
  | 'organic_search' | 'ai_referral' | 'referral' | 'owned' | 'direct_offline';

export interface Figures {
  /** B2C enrollments — B2B (enterprise + B2B cohort) excluded. The base every
   *  tracker ratio uses. */
  enrolls: number | null;
  /** All enrollments, corporate/B2B included. */
  enrollsInclB2B: number | null;
  /** Leads, bot-adjusted wherever the tracker carries an excl.-bots figure
   *  (Wharton Spring/Fall 2025). */
  leads: number | null;
  /** Leads as first reported, bots included. */
  leadsRaw: number | null;
  /** Direct spend. At cohort level this includes brand search; at program
   *  level it is program-attributed only. */
  spend: number | null;
  /** enrolls × the tracker's AOV for that cohort — the numerator of ROAS. */
  revenue: number | null;
  /** "Traditional paid" = paid ads (search/social/other) + sponsored content,
   *  the tracker's long-standing paid definition. Affiliates are NOT in it. */
  paidEnrolls: number | null;
  ppcEnrolls: number | null;
  ppcSpend: number | null;
  ppcRevenue: number | null;
}

export interface ChannelFigures {
  enrolls: number | null;
  leads: number | null;
  /** Only paid groups carry spend; null elsewhere. */
  spend: number | null;
  revenue: number | null;
}

export interface Block {
  figures: Figures;
  channels: Partial<Record<ChannelGroup, ChannelFigures>>;
}

/** A cell on the tracker's Summary tab that the dashboard's own computation
 *  does not reproduce, with the most likely reason. */
export interface SheetDiff {
  metric: 'cvr' | 'cpl' | 'cpe' | 'ppcRoas' | 'roas' | 'paidEnrolls';
  sheet: number;
  dashboard: number;
  reason: string;
}

export interface HistCohort {
  /** "wharton-fall-2026" */
  key: string;
  school: HistSchool;
  /** "Fall 2026" */
  term: string;
  /** "F'26" / "Su'25" */
  short: string;
  /** Cross-school cycle code: Winter = C1, Spring/Summer = C2, Fall = C3. The
   *  tracker's combined block pairs CBS Summer 2025 with Wharton Spring 2025. */
  code: string;
  /** year × 10 + cycle number — chronological sort key. */
  order: number;
  /** Still inside its enrollment window per the cohort calendar — the
   *  tracker column is a to-date figure, not a final. */
  inProgress: boolean;
  /** AOV the tracker's ROAS uses: $4,500 through Winter 2025, $4,660 from C2'25. */
  aov: number;
  /** Per-cohort tab the program/channel detail came from. */
  tab: string | null;
  /** Google Sheets gid of that tab, for deep links. */
  tabGid: number | null;
  layout: 'v1' | 'v2' | null;
  total: Block;
  programs: Partial<Record<HistProgram, Block>>;
  /** Program-attributed spend summed, vs total spend — the gap is brand /
   *  unattributed spend. */
  unattributedSpend: number | null;
  diffs: SheetDiff[];
  /** Reconciliation failures or notes specific to this cohort. */
  notes: string[];
}

export interface HistoryData {
  fetchedAt: string;
  sheetId: string;
  /** gid of the tracker's "Summary" tab. */
  summaryGid: number | null;
  cohorts: HistCohort[];
  warnings: string[];
}

export type HistoryResult =
  | { ok: true; data: HistoryData }
  | { ok: false; needsAccess: boolean; error: string; serviceAccount: string | null; sheetId: string };

// ─── Display metadata ────────────────────────────────────────────────────────

export const PROGRAMS: HistProgram[] = ['pe', 're', 'fpa', 'avi', 'rdi', 'ai'];

export const PROGRAM_LABEL: Record<HistProgram, string> = {
  pe: 'PE', re: 'RE', fpa: 'FP&A', avi: 'AVI', rdi: 'RDI', ai: 'AI (Columbia)',
};

export const PROGRAM_SCHOOL: Record<HistProgram, HistSchool> = {
  pe: 'wharton', re: 'wharton', fpa: 'wharton', avi: 'wharton', rdi: 'wharton', ai: 'columbia',
};

export const CHANNEL_GROUPS: ChannelGroup[] = [
  'paid_ads', 'sponsored', 'affiliates',
  'organic_search', 'ai_referral', 'referral', 'owned', 'direct_offline',
];

export const CHANNEL_LABEL: Record<ChannelGroup, string> = {
  paid_ads: 'Paid ads (search + social)',
  sponsored: 'Sponsored content',
  affiliates: 'Affiliates',
  organic_search: 'Organic search',
  ai_referral: 'AI referral',
  referral: 'Referral',
  owned: 'Email & WSP owned',
  direct_offline: 'Direct / offline / unknown',
};

export const PAID_GROUPS: ChannelGroup[] = ['paid_ads', 'sponsored', 'affiliates'];

export const SCHOOL_LABEL: Record<HistSchool, string> = { wharton: 'Wharton', columbia: 'Columbia' };

// ─── Metrics ─────────────────────────────────────────────────────────────────

export type MetricKey =
  | 'enrolls' | 'leads' | 'cvr' | 'spend' | 'cpl' | 'cpe' | 'roas' | 'ppcRoas' | 'paidShare';

export interface MetricDef {
  key: MetricKey;
  label: string;
  /** Additive metrics stack; ratios draw as lines. */
  additive: boolean;
  /** Which direction is good, for the change badges. null = neutral. */
  better: 'up' | 'down' | null;
  format: (v: number) => string;
  /** Short definition shown under the chart. */
  definition: string;
}

const money = (v: number) =>
  Math.abs(v) >= 1_000_000 ? `$${(v / 1_000_000).toFixed(2)}M`
    : Math.abs(v) >= 10_000 ? `$${Math.round(v / 1_000)}K`
      : `$${Math.round(v).toLocaleString()}`;

export const METRICS: Record<MetricKey, MetricDef> = {
  enrolls: {
    key: 'enrolls', label: 'Enrollments', additive: true, better: 'up',
    format: v => Math.round(v).toLocaleString(),
    definition: 'B2C enrollments during the cohort marketing cycle, net of refunds (B2B excluded).',
  },
  leads: {
    key: 'leads', label: 'Leads', additive: true, better: 'up',
    format: v => Math.round(v).toLocaleString(),
    definition: 'Leads in the cohort window, bot leads removed where the tracker has the excl.-bots count (Wharton S\'25, F\'25).',
  },
  cvr: {
    key: 'cvr', label: 'Lead CVR', additive: false, better: 'up',
    format: v => `${(v * 100).toFixed(1)}%`,
    definition: 'Enrollments ÷ leads (bot-adjusted).',
  },
  spend: {
    key: 'spend', label: 'Spend', additive: true, better: null,
    format: money,
    definition: 'Direct spend. Cohort totals include brand search; program figures are program-attributed only.',
  },
  cpl: {
    key: 'cpl', label: 'Cost per lead', additive: false, better: 'down',
    format: v => `$${v.toFixed(0)}`,
    definition: 'Spend ÷ leads (bot-adjusted).',
  },
  cpe: {
    key: 'cpe', label: 'Cost per enrollment', additive: false, better: 'down',
    format: v => `$${Math.round(v).toLocaleString()}`,
    definition: 'Spend ÷ B2C enrollments.',
  },
  roas: {
    key: 'roas', label: 'Blended ROAS', additive: false, better: 'up',
    format: v => `${v.toFixed(1)}x`,
    definition: 'Enrollments × AOV ÷ spend. AOV is the tracker\'s: $4,500 through Winter 2025, $4,660 from Spring 2025 (C2\'25).',
  },
  ppcRoas: {
    key: 'ppcRoas', label: 'PPC ROAS', additive: false, better: 'up',
    format: v => `${v.toFixed(1)}x`,
    definition: 'Paid-ads enrollments × AOV ÷ paid-ads spend (search + social + paid other; sponsored and affiliates excluded).',
  },
  paidShare: {
    key: 'paidShare', label: 'Paid share', additive: false, better: null,
    format: v => `${(v * 100).toFixed(0)}%`,
    definition: 'Share of B2C enrollments from paid ads + sponsored content (the tracker\'s "Traditional Paid"; affiliates sit outside it).',
  },
};

export const METRIC_ORDER: MetricKey[] =
  ['enrolls', 'leads', 'cvr', 'spend', 'cpl', 'cpe', 'roas', 'ppcRoas', 'paidShare'];

const div = (a: number | null, b: number | null) =>
  a === null || b === null || b === 0 ? null : a / b;

/** A metric from a cohort/program block. */
export function metricOf(f: Figures, m: MetricKey): number | null {
  switch (m) {
    case 'enrolls': return f.enrolls;
    case 'leads': return f.leads;
    case 'cvr': return div(f.enrolls, f.leads);
    case 'spend': return f.spend;
    case 'cpl': return div(f.spend, f.leads);
    case 'cpe': return div(f.spend, f.enrolls);
    case 'roas': return div(f.revenue, f.spend);
    case 'ppcRoas': return div(f.ppcRevenue, f.ppcSpend);
    case 'paidShare': return div(f.paidEnrolls, f.enrolls);
  }
}

/** A metric from a channel group. Spend-based ratios exist for paid groups
 *  only; "paid share" and PPC ROAS have no channel meaning. */
export function channelMetricOf(c: ChannelFigures, m: MetricKey): number | null {
  switch (m) {
    case 'enrolls': return c.enrolls;
    case 'leads': return c.leads;
    case 'cvr': return div(c.enrolls, c.leads);
    case 'spend': return c.spend;
    case 'cpl': return div(c.spend, c.leads);
    case 'cpe': return div(c.spend, c.enrolls);
    case 'roas': return div(c.revenue, c.spend);
    default: return null;
  }
}

// ─── Summing (both schools, or programs) ─────────────────────────────────────

/** Sum that refuses to undercount: null if any part is missing a value. */
function sumStrict(values: Array<number | null>): number | null {
  if (values.length === 0) return null;
  let s = 0;
  for (const v of values) {
    if (v === null) return null;
    s += v;
  }
  return s;
}

const FIGURE_KEYS: Array<keyof Figures> = [
  'enrolls', 'enrollsInclB2B', 'leads', 'leadsRaw', 'spend', 'revenue',
  'paidEnrolls', 'ppcEnrolls', 'ppcSpend', 'ppcRevenue',
];

export function sumFigures(parts: Figures[]): Figures {
  const out = {} as Figures;
  for (const k of FIGURE_KEYS) out[k] = sumStrict(parts.map(p => p[k]));
  return out;
}

export function sumChannels(parts: Array<Partial<Record<ChannelGroup, ChannelFigures>>>):
  Partial<Record<ChannelGroup, ChannelFigures>> {
  const out: Partial<Record<ChannelGroup, ChannelFigures>> = {};
  for (const g of CHANNEL_GROUPS) {
    const present = parts.map(p => p[g]).filter((c): c is ChannelFigures => !!c);
    if (present.length === 0) continue;
    // A group missing from one part counts as missing data, not zero.
    if (present.length !== parts.length) {
      out[g] = { enrolls: null, leads: null, spend: null, revenue: null };
      continue;
    }
    out[g] = {
      enrolls: sumStrict(present.map(c => c.enrolls)),
      leads: sumStrict(present.map(c => c.leads)),
      spend: PAID_GROUPS.includes(g) ? sumStrict(present.map(c => c.spend)) : null,
      revenue: PAID_GROUPS.includes(g) ? sumStrict(present.map(c => c.revenue)) : null,
    };
  }
  return out;
}

// ─── Cohort labels ───────────────────────────────────────────────────────────

const SEASON_N: Record<string, number> = { Winter: 1, Spring: 2, Summer: 2, Fall: 3 };
const SEASON_SHORT: Record<string, string> = { Winter: 'W', Spring: 'S', Summer: 'Su', Fall: 'F' };
const CODE_SHORT: Record<number, string> = { 1: 'W', 2: 'S', 3: 'F' };

export function parseTerm(term: string): { season: string; year: number; n: number } | null {
  const m = term.trim().match(/^(Winter|Spring|Summer|Fall)\s+(20\d\d)$/);
  if (!m) return null;
  return { season: m[1], year: Number(m[2]), n: SEASON_N[m[1]] };
}

export function termShort(term: string): string {
  const p = parseTerm(term);
  return p ? `${SEASON_SHORT[p.season]}'${String(p.year).slice(2)}` : term;
}

/** Label for a combined (both-school) cycle: the Wharton-style term short. */
export function codeShort(order: number): string {
  const n = order % 10;
  const yy = String(Math.floor(order / 10)).slice(2);
  return `${CODE_SHORT[n] ?? `C${n}`}'${yy}`;
}

/** Cohort events that affect comparability — the tracker's "Call outs" row
 *  plus launches. Keyed by cycle order (year × 10 + C-number). */
export const CYCLE_EVENTS: Record<number, string> = {
  20232: 'PE certificate launch (single program)',
  20242: 'Expansion to four certificates (PE, RE, FP&A, AVI)',
  20251: 'Riverside investment',
  20252: 'Columbia AI launch; bot leads begin (Wharton)',
  20253: 'Bot lead issue',
  20262: 'RDI launch',
  20263: 'Tracker moves to the V2 attribution model',
};
