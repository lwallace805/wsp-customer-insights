// ─── Wharton partner view (external) ──────────────────────────────────────────
//
// The one dataset behind /wharton. Scope was set in the Aug 11 1-1, widened in
// the Aug 25 1-1 after Wharton asked for a goal, a forecast and cohort
// comparisons — and is still deliberately narrow:
//   • enrollments ONLY — no leads, spend, CVR, consults or pipeline
//   • Wharton ONLY — no Columbia/CBS figures anywhere in the payload
//   • the goal shown defaults to FLAT to the prior cohort's own final, read
//     live from the pacing sheet, with an optional per-cohort round-number
//     override, or per-program goals cleared to share (PARTNER_PROGRAM_GOALS:
//     Winter 2027 = 926, Dec 21 2026) — NEVER the internal budget / plan trajectory (the
//     "Forecast Enrollments" column, whose endpoint is a bigger number).
//     The only pace baseline is the prior cohort's own curve.
//
// Those exclusions are enforced HERE, in the shape of the payload, rather than
// by a component choosing not to render a field. Anything absent from
// WhartonPartnerData cannot leak onto the partner page by a later UI edit.
//
// Source: the active Wharton cohort doc's deadline pacing table, read through
// the same readDeadlineTable() every internal surface uses — so this page and
// /pulse, /weekly and /cohort-performance cannot disagree about the number, the
// split, or which day the data runs through. The prior cohort's curve comes
// from the AN Summary sheet through getClosedWhartonCurve() — the same source
// the internal cohort comparison reads.
//
// Between cohorts: when the cohort now open for enrollment has no tracker
// wired yet (the days or weeks after a close, before the new doc exists), the
// page HOLDS on the cohort that just closed — its final figures, marked closed,
// with the open cohort named — rather than going blank on the partner (Oct 21
// 2026 ask). It never reaches further back than one cohort. A held cohort's
// headline is the RECONCILED final from the tracker's Summary tab (corporate
// included — 957 for Fall 2026, per Luke on Oct 21), not the doc's daily-keyed
// day-0 total (944), which is never reconciled after close. The running total
// and program split still come from the doc and are footnoted as such.

import {
  readDeadlineTable,
  getClosedWhartonCohorts,
  readProgramMixByCohort,
  readPriorCohortProgramCurves,
  readTrackerCohortFinals,
  type CohortProgramMix,
} from '@/lib/sheets';
import { COHORT_SHEETS, type CohortSheet } from '@/lib/cohortSheets';
import { getHistory } from '@/lib/history/reader';
import type { HistCohort, HistProgram } from '@/lib/history/types';
import {
  getActiveCohort,
  getPreviousCohort,
  getCohortBefore,
  nowET,
  dateOf,
  daysUntilCutover,
  type CohortWindow,
} from '@/lib/cohortCalendar';

export interface WhartonProgramRow {
  /** Program code as the cohort doc states it (PE, RE, FP&A, AVI, RDI). Rows
   *  keep the doc's column order — see the note where they're built. */
  program: string;
  enrolls: number;
  /** Cumulative enrollments per day, through the last keyed day. */
  series: Array<{ date: string; total: number }>;
  /** The SAME program in the prior cohort, re-dated onto this cohort's calendar
   *  by days-to-close — so selecting a program compares like with like instead
   *  of putting one program against the whole prior cohort. Null when the prior
   *  cohort's data tab can't be read, doesn't carry this program, or isn't on
   *  the cohort's own basis (its day-0 total more than 5% from the final).
   *
   *  Read from the prior cohort's own data tab, whose totals are on the cohort
   *  doc's Grand Total basis. That is a different basis from the cohort-level
   *  prior curve (AN Summary) and from the cross-cohort stack (tracker, B2C),
   *  which is why it is only ever drawn against this same program — never
   *  summed, and never shown as a cohort total. */
  priorSeries: Array<{ date: string; total: number }> | null;
  /** This program's forecast: its own goal when the cohort has program goals,
   *  otherwise its share of the cohort goal (see PRIOR_PROGRAM_FINALS), paced
   *  along the prior cohort's cohort-level curve. Null when
   *  there is no goal, no prior curve, or no prior program split that names
   *  exactly this cohort's programs — then no program has one, so the page
   *  never shows forecasts that don't add up to the goal. */
  forecast: WhartonProgramForecast | null;
  /** This program's own goal, when the cohort's goal is set program by program
   *  (PARTNER_PROGRAM_GOALS). Null otherwise, and null for every program unless
   *  the goals name exactly this cohort's programs — so the page never shows
   *  program goals that don't add up to the cohort goal. */
  goal: number | null;
}

export interface WhartonProgramForecast {
  /** Where the forecast lands at close: the program's own goal when the cohort
   *  has program goals, otherwise its share of `goal`. Either way the
   *  programs' finals sum exactly to `goal`. */
  final: number;
  /** The forecast at the active cohort's keyed day (`prior.daysToClose`) —
   *  the number the program's `enrolls` is read against. Null whenever
   *  `prior.totalAtSamePoint` is null (no prior row within 2 days). */
  atSamePoint: number | null;
  /** The forecast curve, one point per prior-curve date (already re-dated onto
   *  this cohort's calendar), ending at `final` on the close date. */
  series: Array<{ date: string; total: number }>;
}

export interface WhartonPriorCohort {
  /** "Spring 2026" — the prior cohort's academic term name. */
  cohort: string;
  /** The prior cohort's final enrollment — the flat-goal baseline. The
   *  tracker's reconciled "Total Enrollments" (corporate/B2B included) when
   *  the tracker has a column for the term, else the history sheet's day-0
   *  value. Equals `goal` only when the goal is held flat (goalBasis 'flat'). */
  final: number;
  /** Where the prior cohort's day-by-day curve (`series`) ends. The curve is
   *  the history sheet's, which counts individual enrollments only, so it can
   *  end a few off `final` — Fall 2026: 953 against a 957 final on Nov 10 (4
   *  corporate enrollments never keyed by day), and against 951 once the
   *  tracker restated it on Dec 2. */
  curveFinal: number;
  /** Corporate (B2B) enrollments inside `final`; null when `final` is the
   *  history sheet's own value or the tracker has no B2B row. */
  b2b: number | null;
  /** The days-to-close both cohorts are compared at: how many days the active
   *  cohort's last KEYED day (`dataThrough`) is before its extended close.
   *  Computed from the keyed day, not today — the running total is that day's
   *  number, and grading it against today's day count would compare
   *  yesterday's total to a later point on the prior curve. */
  daysToClose: number | null;
  /** The prior cohort's running total when IT had `daysToClose` days left.
   *  Null when no prior row lands within 2 days of that point — withheld
   *  rather than nearest-neighbored into a misaligned comparison. */
  totalAtSamePoint: number | null;
  /** The prior cohort's full curve re-dated onto this cohort's calendar (each
   *  point placed at the date with the same days-to-close), ending at
   *  `curveFinal` on the close date — i.e. the pace that lands on the prior
   *  cohort's result. */
  series: Array<{ date: string; total: number }>;
}

export interface WhartonCohortComparisons {
  /** Days-to-close every row is measured at — the active cohort's keyed day. */
  daysOut: number;
  /** The most recent closed cohorts (up to three), newest first. Finals are
   *  each cohort's OWN closing total — the internal per-cohort goals are
   *  deliberately absent from this shape. */
  rows: Array<{
    /** "Spring 2026" — academic term name, matching the rest of the page. */
    cohort: string;
    /** Running total when that cohort had `daysOut` days left; null when no
     *  row lands within 2 days (withheld, not approximated). */
    totalAtSamePoint: number | null;
    /** Same basis as `WhartonPriorCohort.final`: the tracker's reconciled
     *  total (B2B included) when it has the term, else the history sheet's. */
    final: number;
  }>;
  /** True when every row's `final` is the tracker's reconciled total, so the
   *  page can say the finals include corporate enrollments. False when any
   *  row fell back to the history sheet's individual-only figure. */
  finalsReconciled: boolean;
}

export interface WhartonProgramMix {
  /** Chronological, oldest first; the active cohort is last when present. */
  cohorts: Array<{
    cohort: string;
    /** Enrollments per program. Wharton programs only — see COLUMBIA_PROGRAMS. */
    byProgram: Record<string, number>;
    /** Sum of `byProgram`. For closed cohorts this is a B2C figure and can sit
     *  a few under the cohort final shown elsewhere on the page; the UI says so
     *  rather than letting the two read as the same measure. */
    total: number;
    /** True for the cohort still enrolling — a running total, not a final. */
    inProgress: boolean;
  }>;
  /** Program labels in stacking order, largest across the whole set first. */
  programs: string[];
}

export interface WhartonPartnerData {
  ok: true;
  /** "Fall 2026" — the academic term name, which is what Wharton calls it. */
  cohort: string;
  /** Enrollment opened / final deadline / extended close, YYYY-MM-DD. */
  opened: string;
  deadline: string;
  extendedClose: string;
  /** Early enrollment deadline (the EEB date), YYYY-MM-DD. Requested by Wharton
   *  on the Sep 1 markup. Often already past for an active cohort, so the UI
   *  marks it done rather than listing it among upcoming dates. */
  earlyDeadline: string;
  /** Days from today (ET) to the extended close — the countdown the cohort doc
   *  itself runs on. Zero once enrollment has closed. */
  daysRemaining: number;
  /** True when the cohort shown has already closed. That is only ever the case
   *  while the page is holding on the previous cohort because the next one's
   *  tracker isn't connected yet — the live cohort is never marked closed, even
   *  on its last day. Figures are then read as of the close date, which is the
   *  same day-0 basis the history sheet records a cohort's final on. */
  closed: boolean;
  /** The cohort now open for enrollment whose tracker isn't connected yet, so
   *  the page is still showing the one before it. Null while the shown cohort
   *  is the live one. Only the term name and open date — nothing from a doc. */
  nextCohort: { cohort: string; opened: string } | null;
  /** Cumulative enrollments for the cohort as of `dataThrough` — or, for a
   *  closed cohort with a `reconciled` entry, that reconciled final. */
  total: number;
  /** Set only for a closed cohort whose reconciled final exists on the cohort
   *  tracker's Summary tab. `total` is then that figure, corporate (B2B)
   *  enrollments included; the doc's daily-keyed day-0 total is kept here so
   *  the UI can say the running total and program split stop at it. Null while
   *  live, or when the tracker has no column for the term yet (then `total` is
   *  the keyed figure and nothing on the page claims otherwise). */
  reconciled: { total: number; b2b: number | null; keyedTotal: number } | null;
  programs: WhartonProgramRow[];
  /** Cohort-level running total, one point per day. */
  series: Array<{ date: string; total: number }>;
  /** Last day the cohort doc has genuinely been keyed through — NOT today. The
   *  table pre-fills zeroes into days nobody has entered yet, so labelling this
   *  as today would present yesterday's number as today's. */
  dataThrough: string | null;
  /** False when the per-program columns don't reconcile to the cohort total; the
   *  page then shows the total alone rather than a split that doesn't add up. */
  breakdownReconciles: boolean;
  /** The cohort's enrollment goal — the sum of PARTNER_PROGRAM_GOALS when the
   *  cohort has them, else a per-cohort override when one is set
   *  (PARTNER_GOAL_OVERRIDES), otherwise the prior cohort's final total (the
   *  goal is held flat cohort-over-cohort, per the Aug 25 1-1), read live from
   *  the pacing sheet. Null when neither exists; the page then shows
   *  enrollments without a goal rather than substituting a number. */
  goal: number | null;
  /** How `goal` was set, so the page can word it truthfully:
   *  'flat'    — the prior cohort's final, held flat (the default);
   *  'set'     — a deliberately chosen cohort number (PARTNER_GOAL_OVERRIDES);
   *  'program' — the sum of per-program goals (PARTNER_PROGRAM_GOALS), which
   *              ride on `programs[].goal`.
   *  Null when there is no goal. */
  goalBasis: 'flat' | 'set' | 'program' | null;
  prior: WhartonPriorCohort | null;
  /** Table of recent closed cohorts at the same days-to-close. Null when the
   *  history sheet can't be read or the active cohort has no keyed day yet. */
  comparisons: WhartonCohortComparisons | null;
  /** Per-program enrollments across cohorts, for the Programs' Performance
   *  stack. Null when the tracker tab can't be read or nothing reconciled. */
  programMix: WhartonProgramMix | null;
  generatedAt: string;
}

export interface WhartonPartnerUnavailable {
  ok: false;
  /** Shown verbatim to an external reader, so it says what to do, not what broke. */
  reason: string;
}

export type WhartonPartnerResult = WhartonPartnerData | WhartonPartnerUnavailable;

// Date math on YYYY-MM-DD strings in UTC, so a day count can't shift across the
// server-local/ET boundary the way `new Date(ymd)` arithmetic can.
const DAY_MS = 86400000;
const utcOf = (ymd: string) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10));
const ymdAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The sheet's short label ("Spring '26") → the academic term name the rest of
 *  the page uses ("Spring 2026"). Cohorts older than the calendar's transcribed
 *  range still format correctly this way. */
const termName = (label: string) => label.replace(/^(\w+)\s*'(\d{2})$/, '$1 20$2');

/** Per-cohort goal overrides, keyed by the calendar's cohort key. The default
 *  goal is the prior cohort's final held flat; an entry here replaces it with a
 *  deliberately chosen round number — still never the internal plan. Fall '26
 *  was set to 1,000 on Aug 28 2026, in line with Spring '26's 997 final. */
const PARTNER_GOAL_OVERRIDES: Record<string, number> = {
  'w-fall-26': 1000,
};

/** Per-program enrollment goals shown to the partner, keyed by the cohort being
 *  shown. When an entry exists the cohort goal is their SUM, each program's
 *  forecast lands on its own goal, and the flat-to-prior default is not used.
 *
 *  Winter 2027 (Dec 21 2026, Luke; cleared to show Wharton): 926 — the cohort
 *  doc's "Overall Goals - Data" tab, "Winter 2027 Goal" (B2) with its Past
 *  Cohort Model "Goal Enrollments" split, the same goal set the internal pages
 *  read (COHORT_SHEETS goalsTab) and the deadline table's daily plan totals.
 *  NOT the 924 split on the renamed "Overall Goals & Forecast Details" tab, nor
 *  the 1,053 its footnote mentions. Pinned, not read live, so a doc edit can't
 *  silently change what the partner sees — re-pin if the doc's goal changes.
 *  Only the goals: CVR, lead and spend plans stay internal, and pacing stays on
 *  the prior cohort's curve rather than the doc's "Forecast Enrollments". */
const PARTNER_PROGRAM_GOALS: Record<string, Record<string, number>> = {
  // The doc's cells are fractions (231.5 / 250.02 / 250.02 / 92.6 / 101.86 =
  // 926) displayed rounded — 232/250/250/93/102, which sums to 927. Pinned
  // here as the largest-remainder rounding that keeps the doc's 926 total, so
  // PE reads 231 where the sheet displays 232.
  'w-winter-27': { PE: 231, RE: 250, 'FP&A': 250, AVI: 93, RDI: 102 },
};

/** The cohort's program goals, or null unless they name exactly `programs`. */
function programGoalsFor(cohortKey: string, programs: string[]): Map<string, number> | null {
  const goals = PARTNER_PROGRAM_GOALS[cohortKey];
  if (!goals) return null;
  const keys = Object.keys(goals);
  if (keys.length !== programs.length || !programs.every(p => p in goals)) return null;
  return new Map(programs.map(p => [p, goals[p]]));
}

/** The PRIOR cohort's final enrollments by program, keyed by the calendar key
 *  of the cohort being forecast. Used only for a cohort WITHOUT per-program
 *  goals of its own in PARTNER_PROGRAM_GOALS — with them, each forecast lands on its
 *  program's goal instead, so the table can't name two targets for one
 *  program. Only the mix matters: each program's forecast is its share of
 *  these finals applied to the page's cohort goal, so the five program
 *  forecasts always add up to the goal whatever basis that goal is on.
 *
 *  Why not the prior cohort's own per-program daily curves: the only place
 *  they exist is the cohort doc's "<Term> Data" tab, and Fall 2026's is on a
 *  broken basis (Dec 8 2026: PE 964 / RE 209 / FP&A 192 / AVI 56 / RDI 53 —
 *  PE ~4x its real final, the rest ~70%). So every program is paced along the
 *  cohort-level prior curve instead, and the page says so.
 *
 *  Pinned rather than read live because a forecast shown to the partner
 *  shouldn't move when the tracker is restated after close (it has been,
 *  twice, for Fall 2026). Winter 2027 ← Fall 2026, read Dec 8 2026 from the
 *  Channel Performance tracker 16Me7… "Wharton Fall 2026 Cohort" tab,
 *  enrollments incl. B2B (total 951). */
const PRIOR_PROGRAM_FINALS: Record<string, Record<string, number>> = {
  'w-winter-27': { PE: 234, RE: 288, 'FP&A': 263, AVI: 80, RDI: 86 },
};

/** Splits `total` across programs in proportion to `weights`, as whole
 *  enrollments that sum exactly to `total` (largest remainder). */
function apportion(total: number, weights: Map<string, number>): Map<string, number> {
  const sum = [...weights.values()].reduce((s, v) => s + v, 0);
  const raw = [...weights].map(([k, w]) => ({ k, exact: (total * w) / sum }));
  const out = new Map(raw.map(r => [r.k, Math.floor(r.exact)]));
  let left = total - [...out.values()].reduce((s, v) => s + v, 0);
  for (const r of [...raw].sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (left-- <= 0) break;
    out.set(r.k, out.get(r.k)! + 1);
  }
  return out;
}

/** Per-program forecasts for the shown cohort, or null unless the pinned prior
 *  split names exactly the programs the doc carries. A partial split is
 *  withheld whole — forecasts for four programs out of five would not add up
 *  to the goal shown above them. */
function programForecasts(
  cohortKey: string,
  programs: string[],
  goal: number | null,
  prior: WhartonPriorCohort | null,
  /** Program goals summing to `goal`: each forecast then lands on its own. */
  programGoals: Map<string, number> | null,
): Map<string, WhartonProgramForecast> | null {
  if (goal === null || goal <= 0 || !prior || prior.curveFinal <= 0 || prior.series.length < 2) return null;
  let weights = programGoals;
  if (!weights) {
    const split = PRIOR_PROGRAM_FINALS[cohortKey];
    if (!split) return null;
    const keys = Object.keys(split);
    if (keys.length !== programs.length || !programs.every(p => p in split)) return null;
    weights = new Map(programs.map(p => [p, split[p]]));
  }

  // With program goals that sum to `goal` this returns them unchanged.
  const finals = apportion(goal, weights);
  const out = new Map<string, WhartonProgramForecast>();
  for (const p of programs) {
    const final = finals.get(p)!;
    // The prior curve as a fraction of where IT ends, applied to this
    // program's final — the same pace that takes the cohort line to the goal.
    // Divided by `curveFinal`, not `final`: the curve is the history sheet's
    // and can end a few off the tracker's reconciled final (Fall 2026's ends at
    // 953), so dividing by `final` would land each forecast off its own close.
    const at = (priorTotal: number) => Math.round((final * priorTotal) / prior.curveFinal);
    out.set(p, {
      final,
      atSamePoint: prior.totalAtSamePoint !== null ? at(prior.totalAtSamePoint) : null,
      series: prior.series.map(pt => ({ date: pt.date, total: at(pt.total) })),
    });
  }
  return out;
}

/** Cumulative value at `day`, accepting a row up to 2 days away (exact first).
 *  Beyond that the value belongs to a visibly different point in the countdown,
 *  so null is returned and the caller withholds the comparison. */
function atDayNear(byDay: Map<number, number>, day: number): number | null {
  for (const delta of [0, 1, -1, 2, -2]) {
    const v = byDay.get(day + delta);
    if (v !== undefined) return v;
  }
  return null;
}

/** Columbia's certificate ("AI") shares the tracker tab with Wharton's programs.
 *  It is filtered out HERE rather than in the UI, so no Columbia figure exists
 *  anywhere in the payload — the same rule the rest of this file follows. */
const COLUMBIA_PROGRAMS = new Set(['AI']);

/** The history reader's program keys → the program codes the rest of the page
 *  (and the "Program ROAS Analysis" tab, via its aliases) uses. Columbia's AI is
 *  deliberately absent, so it can't enter the payload this way either. */
const HIST_PROGRAM_CODES: Partial<Record<HistProgram, string>> = {
  pe: 'PE', re: 'RE', fpa: 'FP&A', avi: 'AVI', rdi: 'RDI',
};

/** Closed Wharton cohorts the "Program ROAS Analysis" tab hasn't got a column
 *  for yet, from the same tracker's per-cohort tab ("Wharton <Term> Cohort", as
 *  /history reads it). That tab lags a rotation: on Dec 21 2026 it still ended
 *  at C2 '26, so Fall 2026 was missing from the stack.
 *
 *  Only cohorts NEWER than the tab's last column are filled, so a column the
 *  tab does carry is never rewritten. Counts are the per-cohort tab's B2C
 *  enrollments (corporate excluded) — the ROAS tab's basis; the two agree
 *  exactly on every cohort both carry (Fall 2025 – Spring 2026, checked Dec 21
 *  2026). `sheetTotal` is that tab's own excl.-B2B total, so buildProgramMix
 *  drops the cohort if its programs stop adding up to it. */
function fillMixFromCohortTabs(
  mix: CohortProgramMix[] | null,
  history: HistCohort[] | null,
  activeCohort: string,
): CohortProgramMix[] | null {
  if (!history) return mix;
  const newest = mix && mix.length > 0 ? Math.max(...mix.map(c => c.order)) : -Infinity;
  const extra: CohortProgramMix[] = [];
  for (const h of history) {
    if (h.school !== 'wharton' || h.inProgress || h.term === activeCohort || h.order <= newest) continue;
    const byProgram: Record<string, number> = {};
    for (const [key, block] of Object.entries(h.programs) as Array<[HistProgram, HistCohort['total']]>) {
      const code = HIST_PROGRAM_CODES[key];
      const n = block?.figures.enrolls;
      if (code && typeof n === 'number') byProgram[code] = n;
    }
    if (Object.keys(byProgram).length === 0) continue;
    extra.push({ cohort: h.term, order: h.order, byProgram, sheetTotal: h.total.figures.enrolls ?? null });
  }
  if (extra.length === 0) return mix;
  return [...(mix ?? []), ...extra].sort((a, b) => a.order - b.order);
}

function buildProgramMix(
  mix: CohortProgramMix[] | null,
  activeCohort: string,
  activePrograms: Array<{ program: string; total: number | null }>,
  /** The shown cohort has closed, so its column is a final, not a running total. */
  activeClosed: boolean,
): WhartonProgramMix | null {
  if (!mix || mix.length === 0) return null;

  const cohorts: WhartonProgramMix['cohorts'] = [];
  for (const c of mix) {
    // Structural check before anything is trusted: the rows read must still add
    // up to the sheet's own total for that column. A mismatch means a row or
    // column moved, and the honest response is to drop that cohort rather than
    // publish a stack that has quietly lost a program.
    const readTotal = Object.values(c.byProgram).reduce((s, v) => s + v, 0);
    if (c.sheetTotal !== null && readTotal !== c.sheetTotal) continue;

    const byProgram: Record<string, number> = {};
    for (const [program, n] of Object.entries(c.byProgram)) {
      if (COLUMBIA_PROGRAMS.has(program) || n === 0) continue;
      byProgram[program] = n;
    }
    if (Object.keys(byProgram).length === 0) continue;
    cohorts.push({
      cohort: c.cohort,
      byProgram,
      total: Object.values(byProgram).reduce((s, v) => s + v, 0),
      inProgress: false,
    });
  }

  // The live cohort isn't in the tracker until it closes, so its split comes
  // from the same deadline table the rest of the page reads. Flagged so the UI
  // can say why the column is short instead of letting it read as a collapse.
  const activeByProgram: Record<string, number> = {};
  for (const p of activePrograms) {
    if (p.total === null || p.total === 0 || COLUMBIA_PROGRAMS.has(p.program)) continue;
    activeByProgram[p.program] = p.total;
  }
  if (Object.keys(activeByProgram).length > 0 && !cohorts.some(c => c.cohort === activeCohort)) {
    cohorts.push({
      cohort: activeCohort,
      byProgram: activeByProgram,
      total: Object.values(activeByProgram).reduce((s, v) => s + v, 0),
      inProgress: !activeClosed,
    });
  }

  if (cohorts.length === 0) return null;

  // Stacking order is by total across the whole set, so a program keeps its
  // band position from column to column instead of reshuffling per cohort.
  const totals = new Map<string, number>();
  for (const c of cohorts) {
    for (const [p, n] of Object.entries(c.byProgram)) totals.set(p, (totals.get(p) ?? 0) + n);
  }
  const programs = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p);

  return { cohorts, programs };
}

/** Which cohort the page shows. The cohort open for enrollment, whenever its
 *  tracker is wired; otherwise the one that just closed, if THAT is wired,
 *  flagged `closed` so the UI can say so. Never any further back — a page two
 *  cohorts stale would look current in a way a reader couldn't tell from the
 *  figures, and that is worse than the "not connected" message. */
interface ShownCohort {
  win: CohortWindow;
  wiring: CohortSheet;
  sheetId: string;
  closed: boolean;
  next: CohortWindow | null;
}

function resolveShownCohort(asOf: Date): ShownCohort | { unavailable: string } {
  const wired = (w: CohortWindow | null) => {
    const wiring = w ? COHORT_SHEETS[w.key] : undefined;
    const sheetId = wiring?.sheetId();
    return w && wiring && sheetId ? { win: w, wiring, sheetId } : null;
  };

  const live = getActiveCohort('wharton', asOf);
  const liveWired = wired(live);
  if (liveWired) return { ...liveWired, closed: false, next: null };

  const lastWired = wired(getPreviousCohort('wharton', asOf));
  if (lastWired) return { ...lastWired, closed: true, next: live };

  return {
    unavailable: live
      ? `The ${live.termLabel} cohort tracker isn't connected yet. Your Wall Street Prep contact has been able to see this too.`
      : 'No Wharton cohort is currently open for enrollment.',
  };
}

/** The cohort that just closed, as the page holds on it when the live cohort's
 *  doc isn't wired: flagged closed, with `live` named as the cohort whose
 *  tracker isn't connected. Null when the closed cohort isn't wired either. */
function resolveHeldCohort(asOf: Date, live: CohortWindow): ShownCohort | null {
  const w = getPreviousCohort('wharton', asOf);
  const wiring = w ? COHORT_SHEETS[w.key] : undefined;
  const sheetId = wiring?.sheetId();
  return w && wiring && sheetId ? { win: w, wiring, sheetId, closed: true, next: live } : null;
}

export async function getWhartonPartnerData(asOf: Date = nowET()): Promise<WhartonPartnerResult> {
  const shown = resolveShownCohort(asOf);
  if ('unavailable' in shown) return { ok: false, reason: shown.unavailable };
  const result = await buildPartnerData(shown, asOf);
  if (result.ok || shown.closed) return result;
  // The live cohort is wired but its doc couldn't be read — not shared with the
  // service account yet, a renamed tab, an outage. Hold on the cohort that just
  // closed exactly as if the new doc weren't wired, rather than blanking the
  // partner's page; the closed banner then names the cohort whose tracker is
  // missing, which is the true state. Internal surfaces still fail loudly.
  const held = resolveHeldCohort(asOf, shown.win);
  return held ? buildPartnerData(held, asOf) : result;
}

async function buildPartnerData(shown: ShownCohort, asOf: Date): Promise<WhartonPartnerResult> {
  const { win, wiring, sheetId, closed, next } = shown;

  // A closed cohort is read as of its close date, not today: that is the day-0
  // row the history sheet records its final on, so the headline here and the
  // same cohort's "final" in the next cohort's comparison table can't disagree.
  const readAt = closed ? dateOf(win.extEnds) : asOf;

  // The closed cohorts' curves ride along with the main read. A missing history
  // is NOT an error for the page — the goal and comparisons are simply withheld
  // — so it must never take the enrollment figures down with it.
  const prevWin = getCohortBefore(win);
  const historySheetId = process.env.GOOGLE_PACING_SHEET_ID;
  const [card, history, cohortMix, priorPrograms, trackerFinals, historyCohorts] = await Promise.all([
    readDeadlineTable(sheetId, wiring.deadlineTab, win.termLabel, readAt),
    historySheetId ? getClosedWhartonCohorts(historySheetId) : Promise.resolve([]),
    readProgramMixByCohort().catch(() => null),
    prevWin
      ? readPriorCohortProgramCurves(sheetId, prevWin.termLabel).catch(() => null)
      : Promise.resolve(null),
    // Reconciled finals: the held cohort's headline, and the basis every
    // earlier cohort's final is shown on (the live cohort is the doc's number).
    readTrackerCohortFinals().catch(() => null),
    // Fills the Programs' Performance stack where the ROAS tab lags. Cached an
    // hour (shared with /history); a miss only leaves that column out.
    getHistory().then(r => (r.ok ? r.data.cohorts : null)).catch(() => null),
  ]);
  if (!card || card.cohortToDate === null) {
    return { ok: false, reason: `${win.termLabel} enrollment data is temporarily unavailable. Please try again shortly.` };
  }

  // The headline for a held cohort is the tracker's reconciled total when the
  // tab has a column for this term. The keyed day-0 total rides along so the
  // UI can label the curve and the split, which are still on that basis.
  const trackerFinal = closed ? trackerFinals?.get(win.termLabel) ?? null : null;
  const reconciled = trackerFinal
    ? { total: trackerFinal.total, b2b: trackerFinal.b2b, keyedTotal: card.cohortToDate }
    : null;
  const total = reconciled?.total ?? card.cohortToDate;

  // Once the shown cohort has closed it may already have its own column in the
  // history sheet. It is the subject of the page, not one of the earlier
  // cohorts it is compared against, so it is dropped from that list here.
  const closedCohorts = history.filter(c => c.label !== win.label);

  // Withhold rather than reshape: if the program columns don't sum to the cohort
  // total, the split is wrong in a way we can't correct here, and a partner
  // reading a wrong-by-a-few breakdown is worse than reading no breakdown.
  const reconciles = card.programsSumToTotal === true;

  // ── Flat goal + cohort comparisons ──
  // Aligned on days-to-close: the AN Summary's day index and the cohort doc's
  // "Day before Deadline" column both count down to the extended close, so "the
  // same point" is the day a closed cohort had as many days left as the active
  // cohort's keyed day has now.
  const closeMs = utcOf(win.extEnds);
  const daysToClose = card.updatedThroughYmd
    ? Math.round((closeMs - utcOf(card.updatedThroughYmd)) / DAY_MS)
    : null;

  // A closed cohort's final is shown on ONE basis everywhere on the page: the
  // tracker's reconciled "Total Enrollments", corporate included — what the
  // held view already headlined (957 for Fall 2026), and the basis the Winter
  // 2027 goal was set on (Nov 10 2026). The history sheet's day-0 value (953)
  // counts individual enrollments only and is the fallback for a term the
  // tracker has no column for. The curves stay the history sheet's: there is
  // no day-by-day B2B series, and they are never rescaled to meet the final.
  const reconciledFinal = (term: string, historyFinal: number) => {
    const t = trackerFinals?.get(term);
    return t ? { final: t.total, b2b: t.b2b } : { final: historyFinal, b2b: null };
  };

  const priorCurve = prevWin ? closedCohorts.find(c => c.label === prevWin.label) ?? null : null;
  let prior: WhartonPriorCohort | null = null;
  if (prevWin && priorCurve) {
    // Days beyond this cohort's own span would re-date to before it opened —
    // dropped, so a longer prior cohort can't draw a tail off the left edge.
    const spanDays = Math.round((closeMs - utcOf(win.opens)) / DAY_MS);
    prior = {
      cohort: prevWin.termLabel,
      ...reconciledFinal(prevWin.termLabel, priorCurve.final),
      curveFinal: priorCurve.final,
      daysToClose,
      totalAtSamePoint: daysToClose !== null ? atDayNear(priorCurve.byDay, daysToClose) : null,
      series: [...priorCurve.byDay.entries()]
        .filter(([day]) => day >= 0 && day <= spanDays)
        .sort(([a], [b]) => b - a)
        .map(([day, total]) => ({ date: ymdAt(closeMs - day * DAY_MS), total })),
    };
  }

  // Each program's prior-cohort curve, re-dated the same way the cohort-level
  // one is: a point at N days-to-close is drawn on the date this cohort has N
  // days left. Same helper shape, so the two curves can never drift onto
  // different day math.
  // The prior cohort's per-program tab has to be on the same footing as the
  // cohort total it is drawn against. Fall 2026's tab in the Winter 2027 doc
  // ends at 686 against the cohort's 953 final (it counts a narrower set of
  // enrollments), so its program curves would sit ~28% under the whole-cohort
  // figures on this page and read as a collapse that never happened. When the
  // tab's own day-0 total is more than 5% from the prior final, every
  // per-program comparison is withheld rather than drawn against the wrong
  // baseline. (Spring 2026's tab ended at 1,002 against 997 — within the band.)
  const priorTabFinal = priorPrograms
    ? [...priorPrograms.finals.values()].reduce((s, v) => s + v, 0)
    : null;
  const priorBasisAgrees =
    priorCurve !== null && priorTabFinal !== null && priorTabFinal > 0 && priorCurve.final > 0
      ? Math.abs(priorTabFinal - priorCurve.final) / priorCurve.final <= 0.05
      : false;

  const priorProgramSeries = new Map<string, Array<{ date: string; total: number }>>();
  if (priorPrograms && priorBasisAgrees) {
    const spanDays = Math.round((closeMs - utcOf(win.opens)) / DAY_MS);
    for (const [program, curve] of priorPrograms.byProgram) {
      const points = [...curve.entries()]
        .filter(([day]) => day >= 0 && day <= spanDays)
        .sort(([a], [b]) => b - a)
        .map(([day, total]) => ({ date: ymdAt(closeMs - day * DAY_MS), total }));
      if (points.length > 1) priorProgramSeries.set(program, points);
    }
  }

  // The last three closed cohorts, newest first — the partner cut of the
  // internal cohort table, carrying each cohort's own final and same-day total
  // but no internal goals.
  const comparisons: WhartonCohortComparisons | null =
    daysToClose !== null && closedCohorts.length > 0
      ? {
          daysOut: daysToClose,
          rows: closedCohorts.slice(-3).reverse().map(c => ({
            cohort: termName(c.label),
            totalAtSamePoint: atDayNear(c.byDay, daysToClose),
            final: reconciledFinal(termName(c.label), c.final).final,
          })),
          finalsReconciled: closedCohorts.slice(-3).every(c => trackerFinals?.has(termName(c.label)) ?? false),
        }
      : null;

  // Program goals need the doc's split to reconcile — they are shown beside it.
  const programGoals = reconciles ? programGoalsFor(win.key, card.programs.map(p => p.program)) : null;
  const programGoalSum = programGoals ? [...programGoals.values()].reduce((s, v) => s + v, 0) : null;
  const goal = programGoalSum ?? PARTNER_GOAL_OVERRIDES[win.key] ?? prior?.final ?? null;
  const goalBasis: WhartonPartnerData['goalBasis'] =
    programGoalSum !== null ? 'program'
      : PARTNER_GOAL_OVERRIDES[win.key] !== undefined ? 'set'
        : goal !== null ? 'flat' : null;
  const forecasts = reconciles
    ? programForecasts(win.key, card.programs.map(p => p.program), goal, prior, programGoals)
    : null;

  return {
    ok: true,
    cohort: win.termLabel,
    opened: win.opens,
    deadline: win.termStart,
    extendedClose: win.extEnds,
    earlyDeadline: win.eeEnds,
    daysRemaining: daysUntilCutover(win, asOf),
    closed,
    nextCohort: next ? { cohort: next.termLabel, opened: next.opens } : null,
    total,
    reconciled,
    // Left in the cohort doc's own column order, NOT sorted by size: the UI
    // colours each program by its position here, and a rank-ordered list would
    // repaint every program the day two of them swap places.
    programs: reconciles
      ? card.programs.map(p => ({
          program: p.program,
          enrolls: p.total ?? 0,
          series: p.series,
          priorSeries: priorProgramSeries.get(p.program) ?? null,
          forecast: forecasts?.get(p.program) ?? null,
          goal: programGoals?.get(p.program) ?? null,
        }))
      : [],
    series: card.series,
    dataThrough: card.updatedThroughYmd,
    breakdownReconciles: reconciles,
    goal,
    goalBasis,
    prior,
    comparisons,
    programMix: buildProgramMix(
      fillMixFromCohortTabs(cohortMix, historyCohorts, win.termLabel),
      win.termLabel, reconciles ? card.programs : [], closed,
    ),
    generatedAt: new Date().toISOString(),
  };
}
