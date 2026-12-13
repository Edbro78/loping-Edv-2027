import { clockS, fmtP, fmtT, nb } from './format';
import type { RacePayload, RaceSample } from './raceMap';

type MapApi = {
  state: { d: number; playing: boolean };
  route: { total: number };
};

type Fly = {
  race: RacePayload | null;
  lap: number;
  lastD: number;
  continuing: boolean;
  activeSeg: number;
};

const flies = new WeakMap<HTMLIFrameElement, Fly>();

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function at(samples: RaceSample[], km: number): RaceSample {
  if (samples.length === 0) return { km, t: 0, pace: 0 };
  if (km <= samples[0].km) return samples[0];
  const last = samples[samples.length - 1];
  if (km >= last.km) return last;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].km <= km) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const f = (km - a.km) / (b.km - a.km || 1);
  return { km, t: a.t + (b.t - a.t) * f, pace: a.pace + (b.pace - a.pace) * f };
}

function setText(el: HTMLElement | null, text: string) {
  if (el && el.textContent !== text) el.textContent = text;
}

function paint(doc: Document, race: RacePayload | null, waiting: string) {
  const title = doc.querySelector('#title');
  if (!title) return;
  let lead = title.querySelector<HTMLElement>('[data-race-lead]');
  let body = title.querySelector<HTMLElement>('[data-race-body]');
  const raceStyle =
    '#title{max-width:460px;max-height:calc(100vh - 150px);overflow:auto;-webkit-overflow-scrolling:touch}' +
    '@media (max-width:700px){#title{max-width:none;max-height:34vh}}' +
    '#title [data-race-lead]{opacity:.95}' +
    '#title [data-race-body]{margin-top:8px;font-size:12px;line-height:1.35}' +
    '#title .race-h{margin:10px 0 4px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;opacity:.7}' +
    '#title .race-row{display:grid;grid-template-columns:58px minmax(0,1fr) auto;gap:8px;padding:5px 8px;margin:0 -8px;border-top:1px solid rgba(255,255,255,.1);border-radius:8px;transition:background .18s ease,box-shadow .18s ease,transform .18s ease}' +
    '#title .race-row.is-here{background:rgba(240,90,26,.28);box-shadow:inset 3px 0 0 #f05a1a,0 0 0 1px rgba(240,90,26,.55);transform:scale(1.01);font-weight:700}' +
    '#title .race-row.is-here .race-now{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:#f05a1a;color:#fff;font-size:10px;font-weight:800;letter-spacing:.04em;vertical-align:middle}' +
    '#title .race-now{display:none}' +
    '#title .race-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '#title .race-meta{opacity:.8;white-space:nowrap}' +
    '#title .race-row.is-here .race-meta{opacity:1}';
  let style = doc.getElementById('bcm-race-style') as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = 'bcm-race-style';
    doc.head.append(style);
  }
  style.textContent = raceStyle;
  if (!lead || !body) {
    title.querySelectorAll('p').forEach((node) => node.remove());
    lead = doc.createElement('p');
    lead.dataset.raceLead = '';
    body = doc.createElement('div');
    body.dataset.raceBody = '';
    title.append(lead, body);
  }
  if (!race) {
    lead.textContent = waiting;
    body.textContent = '';
    return;
  }
  lead.textContent = race.lead;
  const stations = race.stations
    .map((station) => `<div>${esc(nb(station.km, 1))} km · ${esc(station.name)}</div>`)
    .join('');
  const segments = race.segments
    .map(
      (segment, i) =>
        `<div class="race-row" data-seg="${i}" data-from="${segment.fromKm}" data-to="${segment.toKm}"><span>${esc(segment.cum)}</span><span class="race-name">${esc(segment.name)}<span class="race-now">${esc(race.hereLabel)}</span><br><span class="race-meta">${esc(segment.range)} · ${esc(segment.terrain)}</span></span><span>${esc(segment.pace)}/km<br><span class="race-meta">${esc(segment.clock)} · ${esc(segment.grade)} %</span></span></div>`,
    )
    .join('');
  body.innerHTML =
    `<div class="race-h">${esc(race.stationsTitle)}</div><div>${esc(race.stops)}</div>${stations}` +
    `<div class="race-h">${esc(race.segmentsTitle)}</div>${segments}`;
}

function sync(doc: Document, api: MapApi, fly: Fly) {
  const race = fly.race;
  if (!race || race.samples.length === 0) return;
  const total = api.route.total || 1;
  const play = doc.getElementById('play');
  const ended =
    !api.state.playing && api.state.d >= total - 8 && (play?.textContent ?? '').includes('Fly igjen');
  if (race.full && fly.lap < 1 && ended && !fly.continuing) {
    fly.continuing = true;
    fly.lap = 1;
    api.state.d = 0;
    api.state.playing = true;
    if (play) play.textContent = '❚❚ Pause';
  } else {
    fly.continuing = false;
  }
  if (!race.full) fly.lap = 0;

  const km = Math.min(race.distanceKm, ((fly.lap + api.state.d / total) * race.distanceKm) / race.laps);
  const here = at(race.samples, km);
  const kmv = doc.getElementById('kmv');
  const eta = doc.getElementById('eta');
  const next = doc.getElementById('nextst');
  if (kmv) {
    const round = race.full ? `${race.round} ${fly.lap + 1} · ` : '';
    setText(kmv, `${round}${nb(km, 2)} km`);
  }
  if (eta) {
    const left = Math.max(0, race.targetSec - here.t);
    const moving = api.state.playing ? ` · ${fmtT(left)} ${race.remain}` : '';
    setText(eta, `${fmtP(here.pace)}/km · ${fmtT(here.t)} · ${clockS(race.start, here.t)}${moving}`);
  }
  if (next) {
    const upcoming = race.stations.find((station) => station.km > km + 0.03);
    if (!upcoming) setText(next, `🏁 ${race.noMore}`);
    else {
      const gap = upcoming.km - km;
      const away = gap > 0.95 ? `${nb(gap, 1)} km` : `${Math.max(0, Math.round(gap * 1000))} m`;
      setText(next, `💧 ${race.nextDrink}: ${upcoming.name} om ${away}`);
    }
  }

  const rows = [...doc.querySelectorAll<HTMLElement>('#title .race-row[data-from]')];
  let activeIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    const from = Number(rows[i].dataset.from);
    const to = Number(rows[i].dataset.to);
    if (Number.isFinite(from) && Number.isFinite(to) && km + 0.02 >= from && km < to + 0.02) activeIdx = i;
  }
  if (activeIdx < 0 && rows.length && km >= race.distanceKm - 0.05) activeIdx = rows.length - 1;
  rows.forEach((row, i) => row.classList.toggle('is-here', i === activeIdx));
  const ua = doc.defaultView?.navigator.userAgent ?? '';
  // Safari/WebKit: scrollIntoView under WebGL kan gi svart skjerm (alle bredder, inkl. iPad).
  const webkit = /AppleWebKit/i.test(ua) && !/Chrome|CriOS|FxiOS|EdgA|EdgiOS/i.test(ua);
  if (!webkit && activeIdx >= 0 && activeIdx !== fly.activeSeg && api.state.playing) {
    const title = doc.getElementById('title');
    if (title && getComputedStyle(title).display !== 'none') {
      rows[activeIdx].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
  fly.activeSeg = activeIdx;

  fly.lastD = api.state.d;
}

/** Skriver løpeplanen inn i kartets infoboks og i tallene under flyturen. */
export function applyRaceToFrame(frame: HTMLIFrameElement, race: RacePayload | null, waiting = '') {
  const win = frame.contentWindow as (Window & { __api?: MapApi }) | null;
  const doc = frame.contentDocument;
  const api = win?.__api;
  if (!win || !doc || !api) return;

  let fly = flies.get(frame);
  if (!fly) {
    fly = { race, lap: 0, lastD: 0, continuing: false, activeSeg: -1 };
    flies.set(frame, fly);
    const play = doc.getElementById('play');
    play?.addEventListener('click', () => {
      const current = flies.get(frame);
      const live = win.__api;
      if (!current || !live) return;
      if (current.lastD > live.route.total - 40 && live.state.d < 40) current.lap = 0;
    });
    const kmv = doc.getElementById('kmv');
    if (kmv) {
      let lock = false;
      const observer = new MutationObserver(() => {
        if (lock) return;
        const current = flies.get(frame);
        const live = win.__api;
        if (!current?.race || !live) return;
        lock = true;
        try {
          sync(doc, live, current);
        } finally {
          // Hold låsen til varselet fra vår egen skriving er levert.
          // Slippes den med en gang, kaller observatøren seg selv i det uendelige og fryser fanen.
          queueMicrotask(() => {
            lock = false;
          });
        }
      });
      observer.observe(kmv, { childList: true, characterData: true, subtree: true });
    }
  }
  if (fly.race?.full !== race?.full) fly.lap = 0;
  fly.race = race;
  paint(doc, race, waiting);
  if (race) sync(doc, api, fly);
}
