import { useState } from 'react';
import { theme } from '../theme';
import { Icon } from '../icons';
import type { WeatherIconKey } from '../lib/useWeather';
import {
  adviceFor, feelLevel, upcomingDays, useForecast, useWeatherSense,
  type DayForecast, type Sense,
} from '../lib/forecast';
import { parseYmd } from '../lib/taskDays';

const T = theme;

export function WeatherIcon({ icon, size, color }: { icon: WeatherIconKey; size: number; color: string }) {
  const I = {
    sun: Icon.sun, cloudSun: Icon.cloudSun, cloud: Icon.cloud, cloudRain: Icon.cloudRain,
    cloudSnow: Icon.cloudSnow, fog: Icon.fog, cloudLightning: Icon.cloudLightning,
  }[icon];
  return <I size={size} color={color} />;
}

const DAY_LETTERS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

export function dayTitle(date: string, index: number): string {
  if (index === 0) return 'היום';
  if (index === 1) return 'מחר';
  return `יום ${DAY_NAMES[parseYmd(date).getDay()]}`;
}

// ── Morning / noon / evening + what to wear + tips ───────────────

export function DayDetails({ day, sense, isToday }: { day: DayForecast; sense: Sense; isToday?: boolean }) {
  const advice = adviceFor(day, sense);
  const hour = new Date().getHours();

  return (
    <div>
      <div style={{ fontSize: 15, fontWeight: 800, color: T.color.text, lineHeight: 1.4, marginBottom: 10 }}>
        {advice.headline}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 7 }}>
        {day.parts.map(p => {
          const lvl = feelLevel(p.feel, sense);
          const past = isToday && hour > p.to;
          return (
            <div key={p.key} style={{
              background: lvl.bg, borderRadius: 14, padding: '9px 6px 8px',
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3,
              opacity: past ? 0.45 : 1,
            }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: T.color.textMuted }}>{p.label}</span>
              <WeatherIcon icon={p.icon} size={20} color={lvl.color} />
              <span style={{ fontSize: 13.5, fontWeight: 800, color: lvl.color }}>{lvl.word}</span>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: T.color.textMuted }}>
                <span dir="ltr">{p.temp}°</span>
                {p.rainProb >= 40 && <> · ☂️ {p.rainProb}%</>}
              </span>
            </div>
          );
        })}
      </div>

      <div style={{
        display: 'flex', alignItems: 'flex-start', gap: 9, marginTop: 11,
        fontSize: 14.5, fontWeight: 700, color: T.color.text, lineHeight: 1.45,
      }}>
        <span style={{ fontSize: 18, lineHeight: 1.2 }}>{advice.outfit.emoji}</span>
        <span>{advice.outfit.text}</span>
      </div>

      {advice.tips.map(t => (
        <div key={t.text} style={{
          display: 'flex', alignItems: 'flex-start', gap: 9, marginTop: 6,
          fontSize: 14, fontWeight: 500, color: T.color.text, lineHeight: 1.45,
        }}>
          <span style={{ fontSize: 17, lineHeight: 1.2 }}>{t.emoji}</span>
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

// ── Today screen card ────────────────────────────────────────────

/** "Today outside" card. In the evening it starts on tomorrow, so you can plan ahead. */
export function TodayWeatherCard({ onOpen }: { onOpen: () => void }) {
  const { forecast } = useForecast();
  const [sense] = useWeatherSense();
  const evening = new Date().getHours() >= 18;
  const [which, setWhich] = useState<0 | 1>(evening ? 1 : 0);
  const days = upcomingDays(forecast);
  const day = days[which] ?? days[0];
  if (!day) return null;
  const idx = days.indexOf(day);

  return (
    <div style={{
      background: T.color.surface, borderRadius: T.radius.tile, boxShadow: T.cardShadow,
      padding: '14px 14px 14px', marginBottom: 16,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <WeatherIcon icon={day.icon} size={20} color={T.color.primaryDeep} />
        <span style={{ fontFamily: T.fonts.heading, fontSize: 16, fontWeight: 800, color: T.color.text }}>
          {idx === 0 ? 'היום בחוץ' : 'מחר בחוץ'}
        </span>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: T.color.textMuted }} dir="ltr">
          {day.min}°–{day.max}°
        </span>
        <span style={{ flex: 1 }} />
        {days.length > 1 && (
          <span style={{ display: 'inline-flex', background: T.color.surfaceAlt, borderRadius: 99, padding: 2 }}>
            {(['היום', 'מחר'] as const).map((l, i) => (
              <button key={l} onClick={() => setWhich(i as 0 | 1)} style={{
                border: 'none', cursor: 'pointer', borderRadius: 99, padding: '4px 10px',
                fontSize: 12, fontWeight: 700, fontFamily: T.fonts.body,
                background: idx === i ? T.color.surface : 'transparent',
                color: idx === i ? T.color.primaryDeep : T.color.textMuted,
                boxShadow: idx === i ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              }}>{l}</button>
            ))}
          </span>
        )}
      </div>

      <DayDetails day={day} sense={sense} isToday={idx === 0} />

      <button onClick={onOpen} style={{
        marginTop: 10, width: '100%', border: 'none', background: 'transparent', cursor: 'pointer',
        padding: '4px 0 0', color: T.color.primaryDeep, fontSize: 13, fontWeight: 700,
        fontFamily: T.fonts.body, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
      }}>
        תחזית לשבוע <Icon.chevL size={12} color={T.color.primaryDeep} />
      </button>
    </div>
  );
}

// ── Week strip ───────────────────────────────────────────────────

export function WeekStrip({ days, selected, onSelect, sense }: {
  days: DayForecast[]; selected: number; onSelect: (i: number) => void; sense: Sense;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`, gap: 5 }}>
      {days.map((d, i) => {
        const on = i === selected;
        const warm = feelLevel(Math.max(...d.parts.map(p => p.feel)), sense);
        const rain = d.rainProb >= 40 || d.rainMm >= 1;
        return (
          <button key={d.date} onClick={() => onSelect(i)} style={{
            border: on ? `2px solid ${T.color.primary}` : '2px solid transparent',
            background: on ? T.color.surface : 'rgba(255,255,255,0.55)',
            borderRadius: 14, padding: '7px 0 6px', cursor: 'pointer', fontFamily: T.fonts.body,
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3,
            boxShadow: on ? `0 4px 12px ${T.color.primary}30` : 'none',
          }}>
            <span style={{ fontSize: 11.5, fontWeight: 800, color: on ? T.color.primaryDeep : T.color.text }}>
              {i === 0 ? 'היום' : DAY_LETTERS[parseYmd(d.date).getDay()]}
            </span>
            <WeatherIcon icon={d.icon} size={18} color={warm.color} />
            <span style={{ fontSize: 12.5, fontWeight: 800, color: T.color.text }} dir="ltr">{d.max}°</span>
            <span style={{ fontSize: 11, fontWeight: 600, color: T.color.textMuted }} dir="ltr">{d.min}°</span>
            <span style={{ width: 18, height: 4, borderRadius: 99, background: warm.color, opacity: 0.8 }} />
            <span style={{ fontSize: 10, height: 13, lineHeight: '13px' }}>{rain ? '☂️' : ''}</span>
          </button>
        );
      })}
    </div>
  );
}

// ── Sense setting ────────────────────────────────────────────────

export function SenseSetting() {
  const [sense, setSense] = useWeatherSense();
  const opts: { value: Sense; label: string }[] = [
    { value: 'cold', label: '🥶 קר לי בקלות' },
    { value: 'normal', label: 'רגיל' },
    { value: 'warm', label: '🥵 חם לי בקלות' },
  ];
  return (
    <div>
      <div style={{ fontSize: 14, fontWeight: 800, color: T.color.text, marginBottom: 3 }}>איך את מרגישה מזג אוויר?</div>
      <div style={{ fontSize: 12.5, color: T.color.textMuted, marginBottom: 10, lineHeight: 1.45 }}>
        ההמלצות מה ללבוש יותאמו אלייך
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {opts.map(o => {
          const on = o.value === sense;
          return (
            <button key={o.value} onClick={() => setSense(o.value)} style={{
              border: on ? `2px solid ${T.color.primary}` : '1.5px solid ' + T.color.line,
              background: on ? T.color.primarySoft : T.color.surface,
              color: on ? T.color.primaryDeep : T.color.text,
              borderRadius: 99, padding: '7px 13px', cursor: 'pointer',
              fontSize: 13.5, fontWeight: on ? 700 : 500, fontFamily: T.fonts.body,
            }}>{o.label}</button>
          );
        })}
      </div>
    </div>
  );
}
