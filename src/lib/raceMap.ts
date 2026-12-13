import { LAP, POIS } from '../config';
import type { UiCopy } from '../i18n/ui';
import { clockS, fmtP, fmtT, kmL, sgn } from './format';
import { gradeOf, paceOf, type Plan } from './model';
import { splitMarks, terrOf } from './marks';

export type RaceSample = { km: number; t: number; pace: number };

export type RaceSegment = {
  fromKm: number;
  toKm: number;
  cum: string;
  name: string;
  range: string;
  pace: string;
  clock: string;
  grade: string;
  terrain: string;
};

export type RaceStation = { km: number; name: string };

/** Tall og tekster fra den anbefalte løpeplanen, klare til å tegnes i 3D-kartet. */
export type RacePayload = {
  full: boolean;
  laps: 1 | 2;
  distanceKm: number;
  targetSec: number;
  start: string;
  lead: string;
  stops: string;
  stationsTitle: string;
  segmentsTitle: string;
  stations: RaceStation[];
  segments: RaceSegment[];
  samples: RaceSample[];
  nextDrink: string;
  noMore: string;
  remain: string;
  round: string;
  waiting: string;
  hereLabel: string;
};

function stationName(km: number): string {
  let best = '';
  let gap = 0.3;
  for (const poi of POIS) {
    if (!poi.t.includes('drink') || poi.km == null) continue;
    const shown = poi.showKm ?? poi.km;
    const candidates = poi.fullOnly ? [shown] : [shown, shown + LAP];
    for (const candidate of candidates) {
      const d = Math.abs(candidate - km);
      if (d < gap) {
        gap = d;
        best = poi.n;
      }
    }
  }
  return best || `${kmL(km)} km`;
}

export function buildRacePayload(plan: Plan, drinksOn: boolean, ui: UiCopy): RacePayload {
  const full = plan.input.full;
  const marks = splitMarks(full, ui.marks);
  const spans: { a: number; b: number; name: string }[] = [];
  for (let i = 1; i < marks.length; i++) spans.push({ a: marks[i - 1].km, b: marks[i].km, name: marks[i].name });

  const segments: RaceSegment[] = spans.map((span) => {
    const g = plan.agg(span.a, span.b);
    const grade = gradeOf(g);
    const pace = g.len ? (g.t + g.stops) / g.len : 0;
    const cum = plan.tAt(span.b);
    return {
      fromKm: span.a,
      toKm: span.b,
      cum: fmtT(cum),
      name: span.name,
      range: ui.splits.kmRange.replace('{a}', kmL(span.a)).replace('{b}', kmL(span.b)),
      pace: fmtP(pace),
      clock: clockS(plan.input.start, cum),
      grade: sgn(grade),
      terrain: ui.terrain[terrOf(span.a, span.b, grade)],
    };
  });

  const samples: RaceSample[] = [];
  for (let k = 0; k <= plan.D + 1e-9; k += 0.2) {
    const km = Math.min(plan.D, k);
    const g = plan.agg(Math.max(0, km - 0.1), Math.min(plan.D, km + 0.1));
    samples.push({ km, t: plan.tAt(km), pace: paceOf(g) || plan.p0 });
    if (km >= plan.D - 1e-6) break;
  }

  const copy = ui.raceMap;
  const dist = full ? ui.distance.full : ui.distance.half;
  return {
    full,
    laps: full ? 2 : 1,
    distanceKm: plan.D,
    targetSec: plan.input.T,
    start: plan.input.start,
    lead: copy.lead
      .replace('{dist}', dist)
      .replace('{time}', fmtT(plan.input.T))
      .replace('{start}', plan.input.start)
      .replace('{km}', kmL(plan.D)),
    stops: drinksOn
      ? copy.stopsOn.replace('{sec}', String(plan.input.stopSec))
      : copy.stopsOff,
    stationsTitle: copy.stations,
    segmentsTitle: copy.segments,
    stations: plan.stations.map((km) => ({ km, name: stationName(km) })),
    segments,
    samples,
    nextDrink: copy.nextDrink,
    noMore: copy.noMore,
    remain: copy.remain,
    round: copy.round,
    waiting: copy.waiting,
    hereLabel: copy.hereLabel,
  };
}
