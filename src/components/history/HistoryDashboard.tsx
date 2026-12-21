'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from 'recharts';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { AXIS_PROPS, DataAsOf, SectionCard } from '@/components/performance/shared';
import {
  CHANNEL_GROUPS, CHANNEL_LABEL, CYCLE_EVENTS, METRICS, METRIC_ORDER, PROGRAMS, PROGRAM_LABEL,
  PROGRAM_SCHOOL, SCHOOL_LABEL,
  channelMetricOf, codeShort, metricOf, sumChannels, sumFigures,
  type Block, type ChannelGroup, type Figures, type HistCohort, type HistProgram, type HistSchool,
  type HistoryData, type HistoryResult, type MetricKey, type SheetDiff,
} from '@/lib/history/types';

// ─── Palette ─────────────────────────────────────────────────────────────────
// The dataviz reference categorical order, dark steps, validated against this
// page's #161b22 card surface (adjacent CVD ΔE ≥ 10.1, normal-vision ≥ 21.1,
// all ≥ 3:1). Colour follows the entity: PE is always slot 1, whatever the
// filter leaves on screen.
const SLOT = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const PROGRAM_COLOR: Record<HistProgram, string> = {
  pe: SLOT[0], re: SLOT[1], fpa: SLOT[2], avi: SLOT[3], rdi: SLOT[4], ai: SLOT[5],
};
const CHANNEL_COLOR = Object.fromEntries(CHANNEL_GROUPS.map((g, i) => [g, SLOT[i]])) as Record<ChannelGroup, string>;
const SCHOOL_COLOR: Record<HistSchool, string> = { wharton: SLOT[0], columbia: SLOT[1] };
const NEUTRAL = '#8b949e';
const SURFACE = '#161b22';
const TEXT = '#c9d1d9';

// ─── Scope ───────────────────────────────────────────────────────────────────

type SchoolScope = 'all' | HistSchool;
type ProgramScope = 'all' | HistProgram;
type Split = 'none' | 'program' | 'channel' | 'school';

/** One x-axis position: a single cohort, or (All schools) every cohort in the
 *  same cycle — Columbia Summer 2025 shares C2'25 with Wharton Spring 2025. */
interface Col {
  id: string;
  label: string;
  order: number;
  title: string;
  cohorts: HistCohort[];
}

interface Series {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
  values: Array<number | null>;
}

function columnsFor(cohorts: HistCohort[], school: SchoolScope): Col[] {
  if (school !== 'all') {
    return cohorts.filter(c => c.school === school).map(c => ({
      id: c.key, label: `${c.short}${c.inProgress ? '*' : ''}`, order: c.order,
      title: `${SCHOOL_LABEL[c.school]} ${c.term}`, cohorts: [c],
    }));
  }
  const byOrder = new Map<number, HistCohort[]>();
  for (const c of cohorts) {
    const list = byOrder.get(c.order) ?? [];
    list.push(c);
    byOrder.set(c.order, list);
  }
  return [...byOrder.entries()].sort((a, b) => a[0] - b[0]).map(([order, cs]) => {
    const sorted = [...cs].sort((a, b) => (a.school === 'wharton' ? -1 : 1) - (b.school === 'wharton' ? -1 : 1));
    return {
      id: `cycle-${order}`, label: `${codeShort(order)}${cs.some(c => c.inProgress) ? '*' : ''}`, order,
      title: sorted.map(c => `${SCHOOL_LABEL[c.school]} ${c.term}`).join(' + '),
      cohorts: sorted,
    };
  });
}

function blockOf(c: HistCohort, program: ProgramScope): Block | null {
  return program === 'all' ? c.total : c.programs[program] ?? null;
}

function blockFor(col: Col, program: ProgramScope): Block | null {
  const parts = col.cohorts.map(c => blockOf(c, program)).filter((b): b is Block => b !== null);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  return { figures: sumFigures(parts.map(p => p.figures)), channels: sumChannels(parts.map(p => p.channels)) };
}

function sumOrNull(values: Array<number | null>): number | null {
  if (values.length === 0 || values.some(v => v === null)) return null;
  return (values as number[]).reduce((a, b) => a + b, 0);
}

function totalSeries(cols: Col[], program: ProgramScope, metric: MetricKey, label = 'Total'): Series {
  return {
    key: 'total', label, color: NEUTRAL, dashed: true,
    values: cols.map(c => {
      const b = blockFor(c, program);
      return b ? metricOf(b.figures, metric) : null;
    }),
  };
}

function buildSeries(cols: Col[], program: ProgramScope, metric: MetricKey, split: Split): Series[] {
  if (split === 'none') {
    return [{ ...totalSeries(cols, program, metric, METRICS[metric].label), key: 'value', color: SLOT[0], dashed: false }];
  }
  if (split === 'program') {
    const progs = PROGRAMS.filter(p => cols.some(c => c.cohorts.some(h => h.programs[p])));
    const out: Series[] = progs.map(p => ({
      key: p, label: PROGRAM_LABEL[p], color: PROGRAM_COLOR[p],
      values: cols.map(c => {
        const b = blockFor(c, p);
        return b ? metricOf(b.figures, metric) : null;
      }),
    }));
    // Program spend is program-attributed; brand search sits outside it, so it
    // gets its own segment and the stack still adds up to the cohort total.
    if (metric === 'spend') {
      out.push({
        key: 'brand', label: 'Brand / unattributed', color: NEUTRAL,
        values: cols.map(c => sumOrNull(c.cohorts.map(h => h.unattributedSpend))),
      });
    }
    return out;
  }
  if (split === 'channel') {
    return CHANNEL_GROUPS.map(g => ({
      key: g, label: CHANNEL_LABEL[g], color: CHANNEL_COLOR[g],
      values: cols.map(c => {
        const ch = blockFor(c, program)?.channels[g];
        return ch ? channelMetricOf(ch, metric) : null;
      }),
    })).filter(s => s.values.some(v => v !== null));
  }
  return (['wharton', 'columbia'] as HistSchool[]).map(sc => ({
    key: sc, label: SCHOOL_LABEL[sc], color: SCHOOL_COLOR[sc],
    values: cols.map(c => {
      const h = c.cohorts.find(x => x.school === sc);
      const b = h ? blockOf(h, program) : null;
      return b ? metricOf(b.figures, metric) : null;
    }),
  })).filter(s => s.values.some(v => v !== null));
}

// ─── Formatting ──────────────────────────────────────────────────────────────

const intFmt = (v: number) => Math.round(v).toLocaleString();
const moneyFmt = METRICS.spend.format;

function axisFormatter(metric: MetricKey, share: boolean): (v: number) => string {
  if (share) return v => `${Math.round(v)}%`;
  switch (metric) {
    case 'cvr': case 'paidShare': return v => `${Math.round(v * 1000) / 10}%`;
    case 'spend': return v => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1000)}K`);
    case 'cpl': case 'cpe': return v => `$${Math.round(v).toLocaleString()}`;
    case 'roas': case 'ppcRoas': return v => `${v}x`;
    default: return v => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}K` : String(v));
  }
}

/** Change from `base` to `cur`: percentage points for rates, % otherwise. */
function delta(metric: MetricKey, cur: number | null, base: number | null) {
  if (cur === null || base === null || base === 0) return null;
  const pts = metric === 'cvr' || metric === 'paidShare';
  const d = pts ? (cur - base) * 100 : ((cur - base) / Math.abs(base)) * 100;
  const better = METRICS[metric].better;
  const good = better === null || Math.abs(d) < 0.05 ? null : (better === 'up') === d > 0;
  const text = `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d).toFixed(1)}${pts ? ' pts' : '%'}`;
  return { d, text, good };
}

/** Matrix change cells. In share mode the cells are already percentages of
 *  the cohort, so the change is in points and carries no good/bad tone. */
function matrixDelta(metric: MetricKey, sharePts: boolean, cur: number | null, base: number | null) {
  if (!sharePts) return delta(metric, cur, base);
  if (cur === null || base === null) return null;
  const d = cur - base;
  return { d, text: `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d).toFixed(1)} pts`, good: null as boolean | null };
}

function DeltaBadge({ metric, cur, base, vs }: {
  metric: MetricKey; cur: number | null; base: number | null; vs: string;
}) {
  const r = delta(metric, cur, base);
  if (!r) return <p className="text-[11px] text-gray-600">vs {vs}: —</p>;
  const tone = r.good === null ? 'text-gray-400' : r.good ? 'text-emerald-400' : 'text-red-400';
  const arrow = r.d > 0.05 ? '▲' : r.d < -0.05 ? '▼' : '■';
  return (
    <p className="text-[11px] text-gray-500">
      vs {vs}: <span className={`${tone} font-medium`}>{arrow} {r.text}</span>
    </p>
  );
}

// ─── Small controls ──────────────────────────────────────────────────────────

function Pills<T extends string>({ options, value, onChange, label }: {
  options: Array<{ value: T; label: string; disabled?: boolean; hint?: string }>;
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-[11px] uppercase tracking-wider text-gray-500 w-16 shrink-0">{label}</span>
      <div className="inline-flex flex-wrap rounded-lg border border-white/10 bg-[#161b22] p-0.5">
        {options.map(o => (
          <button
            key={o.value}
            type="button"
            disabled={o.disabled}
            title={o.hint}
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={`px-3 py-1 rounded-md text-[12px] transition-colors ${
              value === o.value
                ? 'bg-white/10 text-white font-medium'
                : o.disabled
                  ? 'text-gray-600 cursor-not-allowed'
                  : 'text-gray-400 hover:text-white'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Chart ───────────────────────────────────────────────────────────────────

interface TipEntry { dataKey?: string | number; value?: number | null; color?: string; name?: string }

function HistTooltip({ active, payload, rowTitle, fmt, share }: {
  active?: boolean;
  payload?: TipEntry[];
  rowTitle?: string;
  fmt: (v: number) => string;
  share: boolean;
}) {
  if (!active || !payload?.length) return null;
  const row = (payload[0] as unknown as { payload?: Record<string, number | string | null> }).payload ?? {};
  const entries = payload.filter(p => p.value !== null && p.value !== undefined);
  return (
    <div className="bg-[#1c2330] border border-white/20 rounded-lg p-3 text-xs max-w-[280px]">
      <p className="text-gray-300 font-semibold mb-2">{rowTitle ?? String(row.title ?? '')}</p>
      {[...entries].reverse().map(e => {
        const raw = row[`${String(e.dataKey)}__raw`];
        return (
          <div key={String(e.dataKey)} className="flex items-center gap-2 mb-1">
            <span className="inline-block w-2 h-2 rounded-sm shrink-0" style={{ backgroundColor: e.color }} />
            <span className="text-gray-400">{e.name}</span>
            <span className="ml-auto pl-3 text-white font-medium tabular-nums">
              {share ? `${(e.value as number).toFixed(1)}%` : fmt(e.value as number)}
              {share && typeof raw === 'number' ? <span className="text-gray-500 font-normal"> · {intFmt(raw)}</span> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function SeriesChart({ cols, series, metric, share = false, height = 280, extraLine }: {
  cols: Col[];
  series: Series[];
  metric: MetricKey;
  /** Additive metrics only: each column as 100%. */
  share?: boolean;
  height?: number;
  /** Ratio charts: a dashed reference line (the total across the split). */
  extraLine?: Series;
}) {
  const def = METRICS[metric];
  const stacked = def.additive && series.length > 1;
  const data = cols.map((c, i) => {
    const row: Record<string, string | number | null> = { label: c.label, title: c.title };
    const colSum = series.reduce((a, s) => a + (s.values[i] ?? 0), 0);
    for (const s of series) {
      const v = s.values[i];
      row[`${s.key}__raw`] = v;
      row[s.key] = v === null ? null : share && colSum > 0 ? (v / colSum) * 100 : v;
    }
    if (extraLine) row[extraLine.key] = extraLine.values[i];
    return row;
  });
  const fmt = def.format;
  const tick = axisFormatter(metric, share);
  const legend = series.length + (extraLine ? 1 : 0) > 1;
  const order = [...series, ...(extraLine ? [extraLine] : [])].map(s => s.key);
  const legendProps = {
    wrapperStyle: { fontSize: 11, paddingTop: 6 },
    itemSorter: (item: { dataKey?: unknown }) => order.indexOf(String(item.dataKey)),
    formatter: (value: string) => <span style={{ color: TEXT }}>{value}</span>,
  };
  const tooltip = <Tooltip cursor={{ fill: '#ffffff08', stroke: '#ffffff30' }} content={<HistTooltip fmt={fmt} share={share} />} />;

  if (def.additive) {
    return (
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} margin={{ top: 8, right: 8, left: 4, bottom: 0 }} barCategoryGap="22%">
          <CartesianGrid vertical={false} stroke="#ffffff12" />
          <XAxis dataKey="label" {...AXIS_PROPS} tickLine={false} />
          <YAxis {...AXIS_PROPS} tickFormatter={tick} width={56} domain={share ? [0, 100] : undefined} tickLine={false} axisLine={false} />
          {tooltip}
          {legend && <Legend {...legendProps} />}
          {series.map(s => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId={stacked ? 'a' : undefined}
              fill={s.color}
              stroke={stacked ? SURFACE : undefined}
              strokeWidth={stacked ? 1 : 0}
              radius={stacked ? 0 : [4, 4, 0, 0]}
              maxBarSize={56}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="#ffffff12" />
        <XAxis dataKey="label" {...AXIS_PROPS} tickLine={false} />
        <YAxis {...AXIS_PROPS} tickFormatter={tick} width={56} tickLine={false} axisLine={false} />
        <Tooltip cursor={{ stroke: '#ffffff40' }} content={<HistTooltip fmt={fmt} share={false} />} />
        {legend && <Legend {...legendProps} />}
        {[...series, ...(extraLine ? [extraLine] : [])].map(s => (
          <Line
            key={s.key}
            type="linear"
            dataKey={s.key}
            name={s.label}
            stroke={s.color}
            strokeWidth={2}
            strokeDasharray={s.dashed ? '5 4' : undefined}
            dot={{ r: 4, strokeWidth: 2, stroke: SURFACE, fill: s.color }}
            activeDot={{ r: 5, strokeWidth: 2, stroke: SURFACE }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

// ─── Matrix (heatmap table) ──────────────────────────────────────────────────

function Matrix({ cols, series, metric, share, total }: {
  cols: Col[]; series: Series[]; metric: MetricKey; share: boolean; total: Series | null;
}) {
  const def = METRICS[metric];
  const last = cols.length - 1;
  const yoyIdx = cols.findIndex(c => c.order === cols[last]?.order - 10);
  const colSums = cols.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const view = (s: Series): Array<number | null> =>
    share ? s.values.map((v, i) => (v === null || colSums[i] === 0 ? null : (v / colSums[i]) * 100)) : s.values;
  const fmt = (v: number) => (share ? `${v.toFixed(1)}%` : def.format(v));
  const rows = [...series, ...(total ? [total] : [])];

  return (
    <div className="overflow-x-auto -mx-5 px-5">
      <table className="w-full text-xs border-separate border-spacing-0 min-w-[720px]">
        <thead>
          <tr className="text-gray-500">
            <th className="text-left font-medium py-2 pr-3 sticky left-0 bg-[#161b22] z-10">{share ? `${def.label} — % of cohort` : def.label}</th>
            {cols.map(c => (
              <th key={c.id} className="text-right font-medium py-2 px-2 whitespace-nowrap" title={c.title}>{c.label}</th>
            ))}
            <th className="text-right font-medium py-2 px-2 whitespace-nowrap border-l border-white/10">Δ vs {cols[last - 1]?.label ?? '—'}</th>
            <th className="text-right font-medium py-2 pl-2 whitespace-nowrap">Δ YoY</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(s => {
            const vals = s.key === 'total' ? s.values : view(s);
            const present = vals.filter((v): v is number => v !== null);
            const lo = Math.min(...present);
            const hi = Math.max(...present);
            const isTotal = s.key === 'total';
            const cur = vals[last] ?? null;
            const d1 = matrixDelta(metric, share && !isTotal, cur, vals[last - 1] ?? null);
            const d2 = matrixDelta(metric, share && !isTotal, cur, yoyIdx >= 0 ? vals[yoyIdx] ?? null : null);
            return (
              <tr key={s.key} className={isTotal ? 'text-white font-semibold' : 'text-gray-200'}>
                <td className={`py-1.5 pr-3 whitespace-nowrap sticky left-0 bg-[#161b22] z-10 ${isTotal ? 'border-t border-white/15' : ''}`}>
                  <span className="inline-flex items-center gap-2">
                    {!isTotal && <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: s.color }} />}
                    {s.key === 'total' && share ? `${def.label} (total)` : s.label}
                  </span>
                </td>
                {vals.map((v, i) => {
                  const t = v === null || hi === lo || isTotal ? 0 : (v - lo) / (hi - lo);
                  return (
                    <td
                      key={cols[i].id}
                      className={`py-1.5 px-2 text-right tabular-nums whitespace-nowrap ${isTotal ? 'border-t border-white/15' : ''}`}
                      style={!isTotal && v !== null ? { backgroundColor: `rgba(51,140,237,${(0.06 + 0.34 * t).toFixed(3)})` } : undefined}
                      title={`${cols[i].title} · ${s.label}`}
                    >
                      {v === null ? <span className="text-gray-600">—</span> : isTotal && share ? def.format(v) : fmt(v)}
                    </td>
                  );
                })}
                {[d1, d2].map((d, k) => {
                  const tone = !d || d.good === null ? 'text-gray-400' : d.good ? 'text-emerald-400' : 'text-red-400';
                  return (
                    <td key={k} className={`py-1.5 px-2 text-right tabular-nums whitespace-nowrap ${tone} ${k === 0 ? 'border-l border-white/10' : ''} ${isTotal ? 'border-t border-white/15' : ''}`}>
                      {d ? d.text : '—'}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-[11px] text-gray-500 mt-2">
        Shading runs light → dark within each row (that row&apos;s lowest → highest), so it compares a row with itself across cohorts, not rows with each other.
        {yoyIdx < 0 && ' No same-term cohort a year earlier, so Δ YoY is blank.'}
      </p>
    </div>
  );
}

// ─── Sheet-style summary table ───────────────────────────────────────────────

interface TableRow {
  label: string;
  get: (f: Figures) => number | null;
  fmt: (v: number) => string;
  diff?: SheetDiff['metric'];
  metric?: MetricKey;
  group?: string;
}

const TABLE_ROWS: TableRow[] = [
  { group: 'Enrollments', label: 'Enrollments (B2C)', get: f => f.enrolls, fmt: intFmt, metric: 'enrolls' },
  { label: 'B2B enrollments', get: f => (f.enrollsInclB2B !== null && f.enrolls !== null ? f.enrollsInclB2B - f.enrolls : null), fmt: intFmt },
  { label: 'Total incl. B2B', get: f => f.enrollsInclB2B, fmt: intFmt },
  { label: 'Paid enrollments (ads + sponsored)', get: f => f.paidEnrolls, fmt: intFmt, diff: 'paidEnrolls' },
  { label: 'Paid share', get: f => metricOf(f, 'paidShare'), fmt: METRICS.paidShare.format, metric: 'paidShare' },
  { group: 'Leads & conversion', label: 'Leads (excl. bots)', get: f => f.leads, fmt: intFmt, metric: 'leads' },
  { label: 'Leads incl. bots', get: f => f.leadsRaw, fmt: intFmt },
  { label: 'Lead CVR', get: f => metricOf(f, 'cvr'), fmt: METRICS.cvr.format, diff: 'cvr', metric: 'cvr' },
  { group: 'Spend & efficiency', label: 'Spend', get: f => f.spend, fmt: moneyFmt, metric: 'spend' },
  { label: 'Paid-ads spend', get: f => f.ppcSpend, fmt: moneyFmt },
  { label: 'Cost per lead', get: f => metricOf(f, 'cpl'), fmt: METRICS.cpl.format, diff: 'cpl', metric: 'cpl' },
  { label: 'Cost per enrollment', get: f => metricOf(f, 'cpe'), fmt: METRICS.cpe.format, diff: 'cpe', metric: 'cpe' },
  { label: 'PPC ROAS', get: f => metricOf(f, 'ppcRoas'), fmt: METRICS.ppcRoas.format, diff: 'ppcRoas', metric: 'ppcRoas' },
  { label: 'Blended ROAS', get: f => metricOf(f, 'roas'), fmt: METRICS.roas.format, diff: 'roas', metric: 'roas' },
];

function SummaryTable({ cols, program, sheetId, showDiffs }: {
  cols: Col[]; program: ProgramScope; sheetId: string; showDiffs: boolean;
}) {
  const blocks = cols.map(c => blockFor(c, program));
  const last = cols.length - 1;
  const yoyIdx = cols.findIndex(c => c.order === cols[last]?.order - 10);
  // Hide the "incl. bots" row when it never differs from the bot-adjusted one.
  const rows = TABLE_ROWS.filter(r =>
    r.label !== 'Leads incl. bots' || blocks.some(b => b && b.figures.leadsRaw !== b.figures.leads));

  return (
    <div className="overflow-x-auto -mx-5 px-5">
      {/* Fixed layout so the Events row's wrapped text can't widen one cohort's
          column over its neighbours. */}
      <table
        className="w-full table-fixed text-xs border-separate border-spacing-0"
        style={{ minWidth: 210 + cols.length * 70 + 166 }}
      >
        <colgroup>
          <col style={{ width: 210 }} />
          {cols.map(c => <col key={c.id} />)}
          <col style={{ width: 86 }} />
          <col style={{ width: 80 }} />
        </colgroup>
        <thead>
          <tr className="text-gray-500">
            <th className="text-left font-medium py-2 pr-3 sticky left-0 bg-[#161b22] z-10">Metric</th>
            {cols.map(c => {
              const single = c.cohorts.length === 1 ? c.cohorts[0] : null;
              const href = single?.tabGid != null
                ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${single.tabGid}` : null;
              return (
                <th key={c.id} className="text-right font-medium py-2 px-2 whitespace-nowrap" title={c.title}>
                  {href
                    ? <a href={href} target="_blank" rel="noopener noreferrer" className="hover:text-white underline decoration-dotted underline-offset-2">{c.label}</a>
                    : c.label}
                </th>
              );
            })}
            <th className="text-right font-medium py-2 px-2 whitespace-nowrap border-l border-white/10">Δ vs {cols[last - 1]?.label ?? '—'}</th>
            <th className="text-right font-medium py-2 pl-2 whitespace-nowrap">Δ YoY</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => {
            const vals = blocks.map(b => (b ? r.get(b.figures) : null));
            const d1 = r.metric ? delta(r.metric, vals[last] ?? null, vals[last - 1] ?? null) : null;
            const d2 = r.metric && yoyIdx >= 0 ? delta(r.metric, vals[last] ?? null, vals[yoyIdx] ?? null) : null;
            return [
              r.group ? (
                <tr key={`${r.label}-group`}>
                  <td colSpan={cols.length + 3} className="pt-4 pb-1 text-[11px] uppercase tracking-wider text-gray-500 sticky left-0 bg-[#161b22]">{r.group}</td>
                </tr>
              ) : null,
              <tr key={r.label} className="text-gray-200 hover:bg-white/[0.03]">
                <td className="py-1.5 pr-3 whitespace-nowrap sticky left-0 bg-[#161b22] z-10 text-gray-300">{r.label}</td>
                {vals.map((v, i) => {
                  const diff = showDiffs && r.diff ? cols[i].cohorts[0].diffs.find(d => d.metric === r.diff) : undefined;
                  return (
                    <td key={cols[i].id} className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">
                      {v === null ? <span className="text-gray-600">—</span> : r.fmt(v)}
                      {diff && (
                        <span
                          className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-amber-400 align-middle cursor-help"
                          title={`Summary tab shows ${r.fmt(diff.sheet)}. ${diff.reason}`}
                          aria-label={`Summary tab shows ${r.fmt(diff.sheet)}`}
                        />
                      )}
                    </td>
                  );
                })}
                {[d1, d2].map((d, k) => {
                  const tone = !d || d.good === null ? 'text-gray-400' : d.good ? 'text-emerald-400' : 'text-red-400';
                  return (
                    <td key={k} className={`py-1.5 px-2 text-right tabular-nums whitespace-nowrap ${tone} ${k === 0 ? 'border-l border-white/10' : ''}`}>
                      {d ? d.text : '—'}
                    </td>
                  );
                })}
              </tr>,
            ];
          })}
          <tr>
            <td className="pt-4 pr-3 align-top text-[11px] uppercase tracking-wider text-gray-500 sticky left-0 bg-[#161b22]">Events</td>
            {cols.map(c => (
              <td key={c.id} className="pt-4 px-2 align-top text-right text-[10px] leading-snug text-gray-500 break-words">
                {CYCLE_EVENTS[c.order] ?? ''}
              </td>
            ))}
            <td colSpan={2} />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

const SCHOOL_OPTS: Array<{ value: SchoolScope; label: string }> = [
  { value: 'all', label: 'All schools' },
  { value: 'wharton', label: 'Wharton' },
  { value: 'columbia', label: 'Columbia' },
];

const KPI_METRICS: MetricKey[] = ['enrolls', 'leads', 'cvr', 'spend', 'cpe', 'roas'];

export default function HistoryDashboard() {
  // Each request has an id; "loading" is simply "the latest result isn't for
  // the latest request". `fresh` bypasses the server's hourly cache.
  const [req, setReq] = useState({ id: 0, fresh: false });
  const [fetched, setFetched] = useState<{ id: number; res: HistoryResult } | null>(null);
  const [school, setSchool] = useState<SchoolScope>('all');
  const [program, setProgram] = useState<ProgramScope>('all');
  const [metric, setMetric] = useState<MetricKey>('enrolls');
  const [split, setSplit] = useState<Split>('program');
  const [share, setShare] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/history${req.fresh ? '?fresh=1' : ''}`, { cache: 'no-store' })
      .then(r => r.json())
      .then((j: HistoryResult) => { if (!cancelled) setFetched({ id: req.id, res: j }); })
      .catch((e: unknown) => {
        if (!cancelled) {
          setFetched({ id: req.id, res: { ok: false, needsAccess: false, error: String(e), serviceAccount: null, sheetId: '' } });
        }
      });
    return () => { cancelled = true; };
  }, [req]);
  const res = fetched?.res ?? null;
  const loading = fetched?.id !== req.id;
  const load = useCallback((fresh: boolean) => setReq(r => ({ id: r.id + 1, fresh })), []);

  const data: HistoryData | null = res?.ok ? res.data : null;

  // A program belongs to one school; picking it narrows the school with it.
  const programOpts = useMemo(() => {
    const avail = PROGRAMS.filter(p =>
      (school === 'all' || PROGRAM_SCHOOL[p] === school) &&
      (data?.cohorts.some(c => c.programs[p]) ?? true));
    return [
      { value: 'all' as ProgramScope, label: 'All programs' },
      ...avail.map(p => ({ value: p as ProgramScope, label: PROGRAM_LABEL[p] })),
    ];
  }, [school, data]);
  const effProgram: ProgramScope =
    program !== 'all' && school !== 'all' && PROGRAM_SCHOOL[program] !== school ? 'all' : program;

  const splitValid = (s: Split) =>
    s === 'none' ||
    (s === 'program' && effProgram === 'all') ||
    (s === 'channel' && metric !== 'paidShare' && metric !== 'ppcRoas') ||
    (s === 'school' && school === 'all' && effProgram === 'all');
  const effSplit: Split = splitValid(split) ? split : effProgram === 'all' && splitValid('program') ? 'program' : 'none';
  const effShare = share && METRICS[metric].additive && effSplit !== 'none';

  const cols = useMemo(() => {
    if (!data) return [];
    return columnsFor(data.cohorts, school).filter(c => blockFor(c, effProgram) !== null);
  }, [data, school, effProgram]);

  const explorer = useMemo(() => buildSeries(cols, effProgram, metric, effSplit), [cols, effProgram, metric, effSplit]);
  const explorerTotal = effSplit === 'none' ? null : totalSeries(cols, effProgram, metric);

  // At-a-glance panels.
  const glance = useMemo(() => {
    const bySchool = school === 'all' && effProgram === 'all';
    const ratioSplit: Split = bySchool ? 'school' : 'none';
    return {
      enrolls: buildSeries(cols, effProgram, 'enrolls', effProgram === 'all' ? 'program' : 'channel'),
      mix: buildSeries(cols, effProgram, 'enrolls', 'channel'),
      leads: buildSeries(cols, effProgram, 'leads', bySchool ? 'school' : 'none'),
      cvr: buildSeries(cols, effProgram, 'cvr', ratioSplit),
      cpe: buildSeries(cols, effProgram, 'cpe', ratioSplit),
      roas: [
        { ...totalSeries(cols, effProgram, 'roas', 'Blended ROAS'), key: 'roas', color: SLOT[0], dashed: false },
        { ...totalSeries(cols, effProgram, 'ppcRoas', 'PPC ROAS'), key: 'ppcRoas', color: SLOT[1], dashed: false },
      ],
    };
  }, [cols, effProgram, school]);

  if (loading && !res) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-72 bg-white/5 rounded animate-pulse" />
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-28 bg-white/5 rounded-xl animate-pulse" />)}
        </div>
        <div className="h-80 bg-white/5 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (!res?.ok) {
    const r = res as Extract<HistoryResult, { ok: false }> | null;
    return (
      <div className="max-w-2xl bg-[#161b22] border border-amber-500/30 rounded-xl p-6">
        <div className="flex items-center gap-2 text-amber-400 font-semibold mb-2">
          <AlertTriangle className="w-4 h-4" /> Historical data unavailable
        </div>
        {r?.needsAccess ? (
          <p className="text-sm text-gray-300">
            The service account can&apos;t open the Channel Performance tracker. Share it with{' '}
            <code className="text-amber-300">{r.serviceAccount ?? 'the dashboard service account'}</code> (Viewer) and reload.
          </p>
        ) : (
          <p className="text-sm text-gray-300">{r?.error ?? 'Unknown error.'}</p>
        )}
      </div>
    );
  }

  const d = data!;
  const trackerUrl = `https://docs.google.com/spreadsheets/d/${d.sheetId}/edit${d.summaryGid != null ? `#gid=${d.summaryGid}` : ''}`;
  const last = cols[cols.length - 1];
  const prev = cols[cols.length - 2];
  const yoy = last ? cols.find(c => c.order === last.order - 10) : undefined;
  const lastB = last ? blockFor(last, effProgram) : null;
  const prevB = prev ? blockFor(prev, effProgram) : null;
  const yoyB = yoy ? blockFor(yoy, effProgram) : null;
  const scopeLabel = `${school === 'all' ? 'Wharton + Columbia' : SCHOOL_LABEL[school]}${effProgram === 'all' ? '' : ` · ${PROGRAM_LABEL[effProgram]}`}`;
  const allDiffs = d.cohorts.flatMap(c => c.diffs.map(x => ({ c, x })));
  const allNotes = [...d.warnings, ...d.cohorts.flatMap(c => c.notes.map(n => `${SCHOOL_LABEL[c.school]} ${c.short}: ${n}`))];
  const fetchedLabel = new Date(d.fetchedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const def = METRICS[metric];
  const range = cols.length ? `${cols[0].label} → ${last.label}` : '';

  const splitOpts: Array<{ value: Split; label: string; disabled?: boolean; hint?: string }> = [
    { value: 'none', label: 'Total' },
    { value: 'program', label: 'Program', disabled: !splitValid('program'), hint: effProgram !== 'all' ? 'Pick "All programs" to split by program' : undefined },
    { value: 'channel', label: 'Channel', disabled: !splitValid('channel'), hint: !splitValid('channel') ? `${def.label} has no per-channel meaning` : undefined },
    { value: 'school', label: 'School', disabled: !splitValid('school'), hint: !splitValid('school') ? 'Needs All schools + All programs' : undefined },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-white">Historical Performance</h1>
          <p className="text-sm text-gray-400 mt-0.5 max-w-3xl">
            Every closed cohort — Wharton from Spring 2023, Columbia from Summer 2025 — by program and channel,
            read live from the Channel Performance tracker.
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <DataAsOf asOf={fetchedLabel} live />
          <button
            type="button"
            onClick={() => load(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <a href={trackerUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white">
            Tracker <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-2">
        <Pills label="School" options={SCHOOL_OPTS} value={school} onChange={v => { setSchool(v); }} />
        <Pills label="Program" options={programOpts} value={effProgram} onChange={v => {
          setProgram(v);
          if (v !== 'all' && school !== 'all' && PROGRAM_SCHOOL[v] !== school) setSchool(PROGRAM_SCHOOL[v]);
        }} />
      </div>

      {cols.length === 0 ? (
        <p className="text-sm text-gray-400">No cohorts in this scope.</p>
      ) : (
        <>
          {/* KPI tiles */}
          <div>
            <p className="text-xs text-gray-500 mb-2">
              {last.cohorts.some(c => c.inProgress) ? 'Latest cohort (still enrolling — to-date, not final)' : 'Latest closed cohort'} · <span className="text-gray-300">{last.title}</span>
              {effProgram !== 'all' && <> · {PROGRAM_LABEL[effProgram]}</>}
            </p>
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
              {KPI_METRICS.map(k => {
                const v = lastB ? metricOf(lastB.figures, k) : null;
                return (
                  <div key={k} className="bg-[#161b22] border border-white/10 rounded-xl p-4">
                    <p className="text-[11px] text-gray-500 uppercase tracking-wider mb-1.5">{METRICS[k].label}</p>
                    <p className="text-2xl font-bold text-white tabular-nums mb-1">{v === null ? '—' : METRICS[k].format(v)}</p>
                    {prev && <DeltaBadge metric={k} cur={v} base={prevB ? metricOf(prevB.figures, k) : null} vs={prev.label} />}
                    {yoy
                      ? <DeltaBadge metric={k} cur={v} base={yoyB ? metricOf(yoyB.figures, k) : null} vs={`${yoy.label} (YoY)`} />
                      : <p className="text-[11px] text-gray-600">YoY: —</p>}
                  </div>
                );
              })}
            </div>
          </div>

          {/* At a glance */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            <SectionCard
              title={effProgram === 'all' ? 'Enrollments by program' : 'Enrollments by channel'}
              subtitle={`B2C, ${scopeLabel} · ${range}`}
            >
              <SeriesChart cols={cols} series={glance.enrolls} metric="enrolls" height={240} />
            </SectionCard>
            <SectionCard title="Enrollment mix by channel" subtitle="Share of B2C enrollments · F'26 on the V2 attribution model">
              <SeriesChart cols={cols} series={glance.mix} metric="enrolls" share height={240} />
            </SectionCard>
            <SectionCard title="Leads" subtitle="Bot leads removed where the tracker has the count (Wharton S'25, F'25)">
              <SeriesChart cols={cols} series={glance.leads} metric="leads" height={240} />
            </SectionCard>
            <SectionCard title="Lead → enrollment CVR" subtitle="B2C enrollments ÷ leads (bot-adjusted)">
              <SeriesChart cols={cols} series={glance.cvr} metric="cvr" height={240} />
            </SectionCard>
            <SectionCard title="Cost per enrollment" subtitle={effProgram === 'all' ? 'All direct spend incl. brand ÷ B2C enrollments' : 'Program-attributed spend ÷ B2C enrollments (brand excluded)'}>
              <SeriesChart cols={cols} series={glance.cpe} metric="cpe" height={240} />
            </SectionCard>
            <SectionCard title="Blended vs. PPC ROAS" subtitle="Gross, on the tracker's AOV ($4,500 → $4,660 from C2'25)">
              <SeriesChart cols={cols} series={glance.roas} metric="roas" height={240} />
            </SectionCard>
          </div>

          {/* Explorer */}
          <SectionCard
            title="Explore any metric"
            subtitle={`${scopeLabel} · ${def.definition}`}
          >
            <div className="flex flex-col gap-2 mb-4">
              <Pills
                label="Metric"
                options={METRIC_ORDER.map(k => ({ value: k, label: METRICS[k].label }))}
                value={metric}
                onChange={setMetric}
              />
              <div className="flex items-center gap-4 flex-wrap">
                <Pills label="Split by" options={splitOpts} value={effSplit} onChange={setSplit} />
                {def.additive && effSplit !== 'none' && (
                  <label className="inline-flex items-center gap-2 text-xs text-gray-400 cursor-pointer select-none">
                    <input type="checkbox" checked={share} onChange={e => setShare(e.target.checked)} className="accent-blue-500" />
                    Show as % of cohort
                  </label>
                )}
              </div>
            </div>
            <SeriesChart
              cols={cols}
              series={explorer}
              metric={metric}
              share={effShare}
              height={320}
              extraLine={!def.additive && explorerTotal ? explorerTotal : undefined}
            />
            {effSplit === 'channel' && (metric === 'spend' || metric === 'cpl' || metric === 'cpe' || metric === 'roas') && (
              <p className="text-[11px] text-gray-500 mt-2">Only paid channels carry spend, so spend-based metrics show paid ads, sponsored content and affiliates.</p>
            )}
            {effSplit === 'program' && metric === 'spend' && (
              <p className="text-[11px] text-gray-500 mt-2">Program blocks carry program-attributed spend only; brand search and other unallocated spend is the grey segment, so the stack equals the cohort total.</p>
            )}
            <div className="mt-5">
              <Matrix cols={cols} series={explorer} metric={metric} share={effShare} total={explorerTotal} />
            </div>
          </SectionCard>

          {/* Sheet-style table */}
          <SectionCard
            title={`Cohort summary — ${scopeLabel}`}
            subtitle={school !== 'all' && effProgram === 'all'
              ? 'The tracker\'s Summary tab, recomputed on one basis. An amber dot marks a cell where the Summary tab shows a different number — hover it for the sheet\'s value and why. Column headers open that cohort\'s tab.'
              : school === 'all'
                ? 'Both schools summed per cycle (Columbia Summer 2025 sits in C2\'25 with Wharton Spring 2025). Ratios are recomputed from the summed counts.'
                : 'Program blocks from each cohort tab. Spend is program-attributed (brand search excluded).'}
          >
            <SummaryTable cols={cols} program={effProgram} sheetId={d.sheetId} showDiffs={school !== 'all' && effProgram === 'all'} />
          </SectionCard>

          {/* Reconciliation & definitions */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <SectionCard
              title={`Where this differs from the Summary tab (${allDiffs.length})`}
              subtitle="Every ratio here is recomputed from counts on one basis; these are the tracker cells that use another."
            >
              {allDiffs.length === 0 ? (
                <p className="text-xs text-gray-400">Every Summary-tab cell reproduces.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-gray-500 text-left">
                        <th className="font-medium py-1.5 pr-2">Cohort</th>
                        <th className="font-medium py-1.5 pr-2">Metric</th>
                        <th className="font-medium py-1.5 pr-2 text-right">Sheet</th>
                        <th className="font-medium py-1.5 pr-2 text-right">Here</th>
                        <th className="font-medium py-1.5">Why</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allDiffs.map(({ c, x }, i) => {
                        const f = x.metric === 'paidEnrolls' ? intFmt : METRICS[x.metric].format;
                        const name = x.metric === 'paidEnrolls' ? 'Paid enrollments' : METRICS[x.metric].label;
                        return (
                          <tr key={i} className="text-gray-300 border-t border-white/5 align-top">
                            <td className="py-1.5 pr-2 whitespace-nowrap">{SCHOOL_LABEL[c.school]} {c.short}</td>
                            <td className="py-1.5 pr-2 whitespace-nowrap">{name}</td>
                            <td className="py-1.5 pr-2 text-right tabular-nums">{f(x.sheet)}</td>
                            <td className="py-1.5 pr-2 text-right tabular-nums text-white">{f(x.dashboard)}</td>
                            <td className="py-1.5 text-gray-400">{x.reason}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {allNotes.length > 0 && (
                <details className="mt-4">
                  <summary className="text-xs text-gray-400 cursor-pointer hover:text-white">Data checks ({allNotes.length})</summary>
                  <ul className="mt-2 space-y-1 text-[11px] text-gray-400 list-disc pl-4">
                    {allNotes.map((n, i) => <li key={i}>{n}</li>)}
                  </ul>
                </details>
              )}
            </SectionCard>

            <SectionCard title="Definitions" subtitle="How each number is built">
              <dl className="space-y-2 text-xs">
                {METRIC_ORDER.map(k => (
                  <div key={k}>
                    <dt className="text-gray-200 font-medium inline">{METRICS[k].label}. </dt>
                    <dd className="text-gray-400 inline">{METRICS[k].definition}</dd>
                  </div>
                ))}
                <div className="pt-2 border-t border-white/10 text-gray-400 space-y-2">
                  <p><span className="text-gray-200 font-medium">Sources.</span> Enrollments, B2B and leads: the tracker&apos;s Summary tab. Spend, channels and every program figure: each cohort&apos;s own tab (&quot;Wharton Fall 2026 Cohort&quot;, …). Program enrollments are checked against the cohort total every load.</p>
                  <p><span className="text-gray-200 font-medium">Channels.</span> Fall 2026 is on the V2 attribution model (Paid/Non-Paid → Channel → Sub-Channel); earlier cohorts on V1. Both are folded into the eight groups shown, which are the finest cut that exists under both. Owned covers email, lifecycle, WSP site/leads/purchasers and organic social; direct/offline includes the enrollment team.</p>
                  <p><span className="text-gray-200 font-medium">Single-program cohorts.</span> Wharton Spring 2023 – Winter 2024 were PE only, and each Columbia cohort is the AI certificate, so those cohorts&apos; totals are their program figures.</p>
                </div>
              </dl>
            </SectionCard>
          </div>
        </>
      )}
    </div>
  );
}
