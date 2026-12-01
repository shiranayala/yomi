import { useState } from 'react';
import { theme } from '../theme';
import type { Task, CatId, Recurrence } from '../lib/types';
import { todayStr, tomorrowStr } from '../lib/recurrence';
import {
  Field, TextInput, DateInput, TimeInput, Pills, RecurrencePicker,
  CategorySelect, SaveBar,
} from './FormFields';
import { taskDay } from '../lib/taskDays';
import { CopyMoveSection } from './CopyMoveSection';
import { URGENT } from './atoms';

const T = theme;

type When = 'later' | 'today' | 'tomorrow' | 'date';

const WHEN_OPTIONS: { value: When; label: string }[] = [
  { value: 'later',    label: 'להמשך' },
  { value: 'today',    label: 'היום'  },
  { value: 'tomorrow', label: 'מחר'   },
  { value: 'date',     label: 'תאריך' },
];

function getInitialWhen(task?: Task): When {
  if (!task) return 'today';
  if (task.today) return 'today';
  if (task.date === tomorrowStr()) return 'tomorrow';
  if (task.date) return 'date';
  return 'later';
}

function newId() { return 'tsk' + Date.now(); }

interface Props {
  initial?: Task;
  defaultDate?: string;
  onSave: (t: Task) => void;
  /** Add copies of the task (with the form's current values) on these days */
  onCopy?: (t: Task, days: string[]) => void;
  /** Save the task (with the form's current values) on another day */
  onMove?: (t: Task, day: string) => void;
}

export function TaskForm({ initial, defaultDate, onSave, onCopy, onMove }: Props) {
  const isEdit = !!initial;
  const [title, setTitle]     = useState(initial?.title ?? '');
  const [when, setWhen]       = useState<When>(defaultDate && !initial ? 'date' : getInitialWhen(initial));
  const [date, setDate]       = useState(initial?.date ?? defaultDate ?? todayStr());
  const [time, setTime]       = useState(initial?.time ?? '');
  const [cat, setCat]         = useState<CatId>(initial?.cat ?? '');
  const [recurrence, setRecurrence] = useState<Recurrence>(initial?.recurrence ?? 'once');
  const [notes, setNotes]     = useState(initial?.notes ?? '');
  const [urgent, setUrgent]   = useState(!!initial?.urgent);

  const valid = !!title.trim() && (when !== 'date' || !!date);

  function current(): Task {
    const hasTime = !!time;
    return {
      id: initial?.id ?? newId(),
      title: title.trim(),
      cat,
      done: initial?.done ?? false,
      time: hasTime ? time : null,
      today: when === 'today',
      type: hasTime ? 'scheduled' : 'general',
      date: when === 'date' ? date : when === 'tomorrow' ? tomorrowStr() : undefined,
      recurrence: when === 'date' ? recurrence : 'once',
      notes: notes.trim() || undefined,
      reminder: initial?.reminder,
      urgent: urgent || undefined,
    };
  }

  function handleSave() {
    if (valid) onSave(current());
  }

  return (
    <div dir="rtl" style={{ fontFamily: T.fonts.body }}>
      <Field label="שם המשימה" required>
        <TextInput value={title} onChange={setTitle} placeholder="מה צריך לעשות?" />
        <button type="button" onClick={() => setUrgent(u => !u)} style={{
          marginTop: 10, display: 'inline-flex', alignItems: 'center', gap: 6,
          borderRadius: 99, padding: '7px 14px', cursor: 'pointer', fontFamily: T.fonts.body,
          fontSize: 13.5, fontWeight: 700,
          border: urgent ? `2px solid ${URGENT.color}` : '1.5px solid ' + T.color.line,
          background: urgent ? URGENT.color : T.color.surface,
          color: urgent ? '#fff' : T.color.textMuted,
          transition: 'all .15s',
        }}>🔥 {urgent ? 'דחוף' : 'לסמן כדחוף'}</button>
      </Field>

      <Field label="מתי" required>
        <Pills<When> options={WHEN_OPTIONS} value={when} onChange={setWhen} />
      </Field>

      {when === 'date' && (
        <Field label="תאריך" required>
          <DateInput value={date} onChange={setDate} />
        </Field>
      )}

      {when !== 'later' && (
        <Field label="שעה (אופציונלי)">
          <TimeInput value={time} onChange={setTime} />
        </Field>
      )}

      <Field label="פרטים נוספים">
        <TextInput value={notes} onChange={setNotes} multiline placeholder="כתבי כאן פרטים על המשימה…" />
      </Field>

      <Field label="קטגוריה">
        <CategorySelect value={cat} onChange={setCat} />
      </Field>

      {when === 'date' && (
        <Field label="חזרה">
          <RecurrencePicker value={recurrence} onChange={setRecurrence} />
        </Field>
      )}

      {isEdit && onCopy && onMove && (
        <CopyMoveSection
          currentDay={valid ? taskDay(current()) : null}
          disabled={!valid}
          onCopy={days => onCopy(current(), days)}
          onMove={day => onMove(current(), day)}
        />
      )}

      <SaveBar valid={valid} onSave={handleSave} label={isEdit ? 'שמירה' : 'הוספה'} />
    </div>
  );
}
