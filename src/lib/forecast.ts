import { useEffect, useState } from 'react';
import type { WeatherIconKey } from './useWeather';

// ── Types ─────────────────────────────────────────────────────────

export type PartKey = 'morning' | 'noon' | 'evening';

export interface DayPart {
  key: PartKey;
  label: string;
  from: number;      // first hour (inclusive)
  to: number;        // last hour (inclusive)
  temp: number;
  feel: number;      // average "feels like"
  rainProb: number;  // max chance of rain in this part
  icon: WeatherIconKey;
}

export interface DayForecast {
  date: string;      // YYYY-MM-DD
  label: string;
  icon: WeatherIconKey;
  code: number;
  min: number;
  max: number;
  rainProb: number;  // max chance during waking hours
  rainMm: number;
  rainFrom: string | null; // first waking hour with a real chance of rain
  uvMax: number;
  windMax: number;
  fogMorning: boolean;
  parts: DayPart[];
}

export interface Forecast {
  days: DayForecast[];
  fetchedAt: number;
}

/** How the person feels the weather: shifts every threshold by a couple of degrees. */
export type Sense = 'cold' | 'normal' | 'warm';

// ── Weather codes ─────────────────────────────────────────────────

export function wmoInfo(code: number): { label: string; icon: WeatherIconKey } {
  if (code === 0)                  return { label: 'בהיר',        icon: 'sun' };
  if (code <= 2)                   return { label: 'בהיר חלקית',  icon: 'cloudSun' };
  if (code === 3)                  return { label: 'מעונן',        icon: 'cloud' };
  if (code <= 48)                  return { label: 'ערפל',         icon: 'fog' };
  if (code <= 57)                  return { label: 'טפטוף',        icon: 'cloudRain' };
  if (code <= 67)                  return { label: 'גשם',          icon: 'cloudRain' };
  if (code <= 77)                  return { label: 'שלג',          icon: 'cloudSnow' };
  if (code === 85 || code === 86)  return { label: 'שלג',          icon: 'cloudSnow' };
  if (code <= 82)                  return { label: 'ממטרים',       icon: 'cloudRain' };
  return                                  { label: 'סופת רעמים',  icon: 'cloudLightning' };
}

// "Worst" code wins so a rainy afternoon isn't hidden by a sunny morning
function severity(code: number): number {
  if (code >= 95) return 6;
  if (code >= 71 && code <= 86 && !(code >= 80 && code <= 82)) return 5;
  if (code >= 51) return 4;
  if (code >= 45) return 2;
  return code === 3 ? 1 : 0;
}

// ── Feel words, clothing and tips ─────────────────────────────────

const SENSE_SHIFT: Record<Sense, number> = { cold: -2.5, normal: 0, warm: 2.5 };
const adj = (feel: number, sense: Sense) => feel + SENSE_SHIFT[sense];

export interface FeelLevel { word: string; color: string; bg: string }

export function feelLevel(feel: number, sense: Sense): FeelLevel {
  const f = adj(feel, sense);
  if (f >= 32) return { word: 'חם מאוד', color: '#c8432f', bg: '#fde3dc' };
  if (f >= 26) return { word: 'חם',      color: '#d06a1f', bg: '#feeadb' };
  if (f >= 20) return { word: 'נעים',    color: '#3c9a64', bg: '#e1f4e8' };
  if (f >= 15) return { word: 'קריר',    color: '#2f86b8', bg: '#e0f0f9' };
  if (f >= 9)  return { word: 'קר',      color: '#4467c4', bg: '#e3e9fa' };
  return              { word: 'קר מאוד', color: '#5a46b8', bg: '#e9e4fa' };
}

// 0 = coat … 4 = light clothes — same steps as the feel words above
function tier(feel: number, sense: Sense): number {
  const f = adj(feel, sense);
  if (f < 9)  return 0; // קר מאוד
  if (f < 15) return 1; // קר
  if (f < 20) return 2; // קריר
  if (f < 26) return 3; // נעים
  return 4;             // חם / חם מאוד
}
const OUTFIT = [
  { emoji: '🧥', text: 'מעיל חם' },
  { emoji: '🧣', text: 'סוודר או ז׳קט' },
  { emoji: '👚', text: 'שרוולים ארוכים' },
  { emoji: '👕', text: 'חולצה קצרה' },
  { emoji: '🩳', text: 'בגדים קצרים וקלילים' },
];
const EXTRA = ['מעיל', 'ז׳קט', 'שכבה דקה'];

export interface Advice {
  headline: string;
  /** one short phrase for a single line: "נעים, ערב קריר" */
  summary: string;
  /** short outfit: "חולצה קצרה + שכבה דקה לערב" */
  outfitShort: string;
  rain: boolean;
  outfit: { emoji: string; text: string };
  tips: { emoji: string; text: string }[];
}

export function adviceFor(day: DayForecast, sense: Sense): Advice {
  const { parts } = day;

  // Headline: "בוקר קריר · צהריים נעים · ערב קר", or one phrase when it's the same all day
  const words = parts.map(p => feelLevel(p.feel, sense).word);
  const headline = words.every(w => w === words[0])
    ? `${words[0]} כל היום`
    : parts.map((p, i) => `${p.label} ${words[i]}`).join(' · ');

  // Dress for the warmest part; add a layer for colder parts
  const tiers = parts.map(p => tier(p.feel, sense));
  const main = Math.max(...tiers);
  const coldest = Math.min(...tiers);
  let text = OUTFIT[main].text;
  let outfitShort = OUTFIT[main].text;
  if (coldest < main) {
    const when = parts.filter((_, i) => tiers[i] < main).map(p => p.key === 'morning' ? 'לבוקר' : p.key === 'evening' ? 'לערב' : 'לצהריים');
    const extra = EXTRA[Math.min(coldest, 2)];
    text += ` · קחי ${extra} ${when.join(' ו')}`;
    outfitShort += ` + ${extra} ${when.join(' ו')}`;
  }
  const outfit = { emoji: OUTFIT[main].emoji, text };

  // Short summary: the midday feel, plus only the parts that feel different
  const noonIdx = parts.findIndex(p => p.key === 'noon');
  const mainWord = words[noonIdx >= 0 ? noonIdx : 0];
  const others = parts.filter((_, i) => words[i] !== mainWord).map(p => `${p.label} ${words[parts.indexOf(p)]}`);
  const summary = others.length === 0 ? `${mainWord} כל היום` : `${mainWord}, ${others.join(' ו')}`;
  const rain = day.rainProb >= 40 || day.rainMm >= 1;

  const tips: { emoji: string; text: string }[] = [];
  if (day.code >= 95) {
    tips.push({ emoji: '⛈', text: 'סופות רעמים — מעיל גשם ונעליים סגורות' });
  }
  if (day.rainProb >= 40 || day.rainMm >= 1) {
    const sure = day.rainProb >= 70 || day.rainMm >= 3;
    const when = !day.rainFrom ? ''
      : Number(day.rainFrom.slice(0, 2)) <= 9 ? ' כבר מהבוקר'
      : ` מ־${day.rainFrom}`;
    tips.push({ emoji: '☂️', text: `${sure ? 'צפוי גשם' : 'ייתכן גשם'}${when} — כדאי מטריה` });
  }
  if (day.uvMax >= 6) tips.push({ emoji: '🧴', text: 'שמש חזקה — קרם הגנה, כובע ומשקפי שמש' });
  if (Math.max(...parts.map(p => adj(p.feel, sense))) >= 32) {
    tips.push({ emoji: '💧', text: 'חם מאוד — לשתות הרבה ולהימנע מהשמש בצהריים' });
  }
  if (day.windMax >= 35) tips.push({ emoji: '💨', text: 'רוח חזקה — ז׳קט שלא עף ושיער אסוף' });
  if (day.fogMorning) tips.push({ emoji: '🌫', text: 'ערפל בבוקר — זהירות בנסיעה' });

  return { headline, summary, outfitShort, rain, outfit, tips };
}

// ── Sense setting (per device) ────────────────────────────────────

const SENSE_KEY = 'yomi-weather-sense';
const SENSE_EVENT = 'yomi-weather-sense';

function readSense(): Sense {
  try {
    const v = localStorage.getItem(SENSE_KEY);
    if (v === 'cold' || v === 'warm' || v === 'normal') return v;
  } catch {}
  return 'normal';
}

export function useWeatherSense(): [Sense, (s: Sense) => void] {
  const [sense, setSense] = useState<Sense>(readSense);
  useEffect(() => {
    const on = () => setSense(readSense());
    window.addEventListener(SENSE_EVENT, on);
    return () => window.removeEventListener(SENSE_EVENT, on);
  }, []);
  return [sense, (s: Sense) => {
    try { localStorage.setItem(SENSE_KEY, s); } catch {}
    window.dispatchEvent(new Event(SENSE_EVENT));
  }];
}

// ── Fetching ──────────────────────────────────────────────────────

const CACHE_KEY = 'yomi_forecast_v1';
const FRESH_FOR = 60 * 60 * 1000; // refetch after an hour; older data still shows meanwhile
const DEFAULT = { lat: 32.0853, lon: 34.7818 };

const PARTS: { key: PartKey; label: string; from: number; to: number }[] = [
  { key: 'morning', label: 'בוקר',   from: 7,  to: 11 },
  { key: 'noon',    label: 'צהריים', from: 12, to: 16 },
  { key: 'evening', label: 'ערב',    from: 17, to: 21 },
];

const COORDS_KEY = 'yomi-last-coords';
const COORDS_FOR = 12 * 60 * 60 * 1000; // a phone rarely moves cities within half a day

/** Where to forecast for. Reuses the last known spot for a while, so the phone
 *  isn't asked for the location on every refresh. */
export function getCoords(): Promise<{ lat: number; lon: number }> {
  try {
    const raw = localStorage.getItem(COORDS_KEY);
    if (raw) {
      const c = JSON.parse(raw);
      if (Date.now() - c.ts < COORDS_FOR) return Promise.resolve({ lat: c.lat, lon: c.lon });
    }
  } catch {}
  return new Promise(resolve => {
    if (!navigator.geolocation) { resolve(DEFAULT); return; }
    navigator.geolocation.getCurrentPosition(
      pos => {
        const c = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        try { localStorage.setItem(COORDS_KEY, JSON.stringify({ ...c, ts: Date.now() })); } catch {}
        resolve(c);
      },
      () => resolve(DEFAULT),
      { timeout: 6000, maximumAge: 30 * 60 * 1000 },
    );
  });
}

interface Hourly {
  time: string[];
  temperature_2m: number[];
  apparent_temperature: number[];
  precipitation_probability: (number | null)[];
  weathercode: number[];
}

export function buildDays(json: any): DayForecast[] {
  const h: Hourly = json.hourly;
  const d = json.daily;
  const byDay = new Map<string, number[]>();
  h.time.forEach((t, i) => {
    const day = t.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(i);
  });

  return (d.time as string[]).map((date, di) => {
    const idx = byDay.get(date) ?? [];
    const hourOf = (i: number) => Number(h.time[i].slice(11, 13));
    const prob = (i: number) => h.precipitation_probability[i] ?? 0;

    const parts: DayPart[] = PARTS.map(p => {
      const hrs = idx.filter(i => hourOf(i) >= p.from && hourOf(i) <= p.to);
      const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(arr.length, 1);
      const worst = hrs.reduce((w, i) => severity(h.weathercode[i]) > severity(w) ? h.weathercode[i] : w, hrs.length ? h.weathercode[hrs[0]] : 0);
      return {
        ...p,
        temp: Math.round(avg(hrs.map(i => h.temperature_2m[i]))),
        feel: Math.round(avg(hrs.map(i => h.apparent_temperature[i]))),
        rainProb: Math.max(0, ...hrs.map(prob)),
        icon: wmoInfo(worst).icon,
      };
    });

    const waking = idx.filter(i => hourOf(i) >= 7 && hourOf(i) <= 22);
    const firstRain = waking.find(i => prob(i) >= 40);
    const code = d.weathercode[di] ?? 0;
    return {
      date,
      code,
      ...wmoInfo(code),
      min: Math.round(d.temperature_2m_min[di]),
      max: Math.round(d.temperature_2m_max[di]),
      rainProb: Math.max(0, ...waking.map(prob)),
      rainMm: d.precipitation_sum[di] ?? 0,
      rainFrom: firstRain !== undefined ? h.time[firstRain].slice(11, 16) : null,
      uvMax: d.uv_index_max[di] ?? 0,
      windMax: d.wind_speed_10m_max[di] ?? 0,
      fogMorning: idx.some(i => hourOf(i) >= 6 && hourOf(i) <= 10 && [45, 48].includes(h.weathercode[i])),
      parts,
    };
  });
}

async function fetchForecast(): Promise<Forecast> {
  const { lat, lon } = await getCoords();
  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`
    + '&hourly=temperature_2m,apparent_temperature,precipitation_probability,weathercode'
    + '&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_sum,uv_index_max,wind_speed_10m_max'
    + '&forecast_days=7&timezone=Asia/Jerusalem';
  const res = await fetch(url);
  if (!res.ok) throw new Error('forecast fetch failed');
  return { days: buildDays(await res.json()), fetchedAt: Date.now() };
}

function readCache(): Forecast | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as Forecast) : null;
  } catch { return null; }
}

// One request shared by every screen that asks at the same time
let inflight: Promise<Forecast> | null = null;
const FORECAST_EVENT = 'yomi-forecast';

/** Seven-day forecast. Shows the last saved forecast at once and refreshes it when it's old. */
export function useForecast(): { forecast: Forecast | null; refresh: () => void } {
  const [forecast, setForecast] = useState<Forecast | null>(readCache);

  const load = (force: boolean) => {
    const cached = readCache();
    if (!force && cached && Date.now() - cached.fetchedAt < FRESH_FOR) return;
    if (!inflight) {
      inflight = fetchForecast()
        .then(f => {
          try { localStorage.setItem(CACHE_KEY, JSON.stringify(f)); } catch {}
          window.dispatchEvent(new Event(FORECAST_EVENT));
          return f;
        })
        .finally(() => { inflight = null; });
    }
    inflight.catch(() => { /* keep showing what we have */ });
  };

  useEffect(() => {
    const on = () => setForecast(readCache());
    window.addEventListener(FORECAST_EVENT, on);
    load(false);
    return () => window.removeEventListener(FORECAST_EVENT, on);
  }, []); // eslint-disable-line

  return { forecast, refresh: () => load(true) };
}

/** Today's forecast and onward (drops days that already passed in a stale cache). */
export function upcomingDays(f: Forecast | null): DayForecast[] {
  if (!f) return [];
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return f.days.filter(d => d.date >= today);
}
