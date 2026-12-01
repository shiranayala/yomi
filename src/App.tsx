import { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { theme } from './theme';
import { TabBar, TAB_ORDER, type TabId } from './components/TabBar';
import { haptic } from './lib/haptics';
import { BottomSheet, SheetIconButton } from './components/BottomSheet';
import { TaskView } from './components/TaskView';
import { EventView } from './components/EventView';
import { Icon } from './icons';
import { placeOnDay, longDayLabel } from './lib/taskDays';
import { EventForm } from './components/EventForm';
import { TaskForm } from './components/TaskForm';
import { NoteEditor } from './components/NoteEditor';
import { TodayScreen } from './screens/TodayScreen';
// Secondary screens load as separate chunks so the first paint is fast
// If a chunk is missing (new version deployed), drop the cached page and reload once
function retryImport<M>(f: () => Promise<M>): Promise<M> {
  return f().catch(async err => {
    let reloaded = false;
    try { reloaded = sessionStorage.getItem('yomi-chunk-reload') === '1'; } catch { /* ignore */ }
    if (reloaded) throw err;
    try { sessionStorage.setItem('yomi-chunk-reload', '1'); } catch { /* ignore */ }
    try { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); } catch { /* ignore */ }
    window.location.reload();
    return new Promise<M>(() => {});
  });
}
const loadTasks    = () => import('./screens/TasksScreen');
const loadShopping = () => import('./screens/ShoppingScreen');
const loadNotes    = () => import('./screens/NotesScreen');
const loadCalendar = () => import('./screens/CalendarScreen');
const loadRoutine  = () => import('./screens/RoutineScreen');
const loadAuth     = () => import('./screens/AuthScreen');
const loadVerify   = () => import('./screens/VerifyEmailScreen');
const loadSettings = () => import('./screens/SettingsScreen');
const loadWeather  = () => import('./screens/WeatherScreen');
const TasksScreen       = lazy(() => retryImport(loadTasks).then(m => ({ default: m.TasksScreen })));
const ShoppingScreen    = lazy(() => retryImport(loadShopping).then(m => ({ default: m.ShoppingScreen })));
const NotesScreen       = lazy(() => retryImport(loadNotes).then(m => ({ default: m.NotesScreen })));
const CalendarScreen    = lazy(() => retryImport(loadCalendar).then(m => ({ default: m.CalendarScreen })));
const RoutineScreen     = lazy(() => retryImport(loadRoutine).then(m => ({ default: m.RoutineScreen })));
const AuthScreen        = lazy(() => retryImport(loadAuth).then(m => ({ default: m.AuthScreen })));
const VerifyEmailScreen = lazy(() => retryImport(loadVerify).then(m => ({ default: m.VerifyEmailScreen })));
const SettingsScreen    = lazy(() => retryImport(loadSettings).then(m => ({ default: m.SettingsScreen })));
const WeatherScreen     = lazy(() => retryImport(loadWeather).then(m => ({ default: m.WeatherScreen })));
function prefetchScreens() {
  [loadTasks, loadShopping, loadNotes, loadCalendar, loadRoutine, loadSettings, loadWeather]
    .forEach(f => f().catch(() => {}));
}

export const REDIRECT_FLAG = 'yomi-google-redirect';
import {
  db, auth, collection, doc, getDocs, getDocsFromCache, setDoc, updateDoc, deleteDoc,
  onAuthStateChanged, authSignOut, getRedirectResult, browserPopupRedirectResolver,
  type User,
} from './lib/firebase';
import type { Task, ShoppingItem, ShoppingList, Note, CalEvent, Tag, Habit, HabitLog, Category, Routine, RoutineLog } from './lib/types';
import { todayStr } from './lib/recurrence';
import { weekStartStr, todayStrLocal } from './lib/routineIcons';
import { CategoriesCtx, DEFAULT_CATEGORIES, pastelForCategoryId } from './lib/CategoriesContext';
import type { DateFormat } from './lib/dateFormat';
import { topNoteOrder } from './lib/noteOrder';
import { UndoToast, type UndoToastState } from './components/UndoToast';

const T = theme;

type FormState =
  | { kind: 'none' }
  | { kind: 'addTask'; date?: string }
  | { kind: 'addEvent'; date?: string }
  | { kind: 'editTask'; task: Task }
  | { kind: 'viewTask'; task: Task }
  | { kind: 'viewEvent'; event: CalEvent; occurrenceDate?: string }
  | { kind: 'editEvent'; event: CalEvent; occurrenceDate?: string };

type PendingEventOp =
  | { kind: 'save';   ev: CalEvent; occurrenceDate: string }
  | { kind: 'delete'; id: string;   occurrenceDate: string };

interface BootUser { uid: string; displayName: string; email: string }
const BOOT_USER_KEY = 'yomi-last-user';
function readBootUser(): BootUser | null {
  try {
    const v = JSON.parse(localStorage.getItem(BOOT_USER_KEY) ?? 'null');
    return v && typeof v.uid === 'string' ? v : null;
  } catch { return null; }
}
function writeBootUser(u: BootUser | null) {
  try {
    if (u) localStorage.setItem(BOOT_USER_KEY, JSON.stringify(u));
    else localStorage.removeItem(BOOT_USER_KEY);
  } catch { /* storage unavailable */ }
}

function clean(data: object): object {
  return JSON.parse(JSON.stringify(data));
}

function AppInner() {
  // ── Auth ──────────────────────────────────────────────────────────
  const [authUser, setAuthUser] = useState<User | null | undefined>(undefined);
  const [reloadCount, setReloadCount] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [showWeather, setShowWeather]   = useState(false);

  const [dateFormat, setDateFormat] = useState<DateFormat>(
    () => (localStorage.getItem('dateFormat') as DateFormat) ?? 'gregorian'
  );

  useEffect(() => {
    if (!auth) return;
    // Complete a pending Google redirect sign-in — only when we actually started one
    // (calling this on every launch costs 1-3 seconds of network round trips)
    let pendingRedirect = false;
    try { pendingRedirect = sessionStorage.getItem(REDIRECT_FLAG) === '1'; } catch { /* ignore */ }
    if (pendingRedirect) {
      try { sessionStorage.removeItem(REDIRECT_FLAG); } catch { /* ignore */ }
      getRedirectResult(auth, browserPopupRedirectResolver)
        .then(result => { if (result?.user) setAuthUser(result.user); })
        .catch(e => console.error('redirect result:', e));
    }
    return onAuthStateChanged(auth, u => setAuthUser(u));
  }, []);

  // Last signed-in user, so a returning user sees their (locally cached) data at once
  // instead of a splash while Firebase confirms the session.
  const [bootUser] = useState<BootUser | null>(readBootUser);
  useEffect(() => {
    if (authUser === undefined) return;
    if (authUser === null) { writeBootUser(null); return; }
    const verified = authUser.providerData.some(p => p.providerId === 'google.com') || authUser.emailVerified;
    writeBootUser(verified ? { uid: authUser.uid, displayName: authUser.displayName ?? '', email: authUser.email ?? '' } : null);
  }, [authUser, reloadCount]);
  // While auth is still loading, trust the remembered user
  const booting = authUser === undefined && !!bootUser;

  // ── App state ─────────────────────────────────────────────────────
  const [tab, setTab]           = useState<TabId>('today');
  const [tasks, setTasks]       = useState<Task[]>([]);
  const [shopping, setShopping] = useState<ShoppingItem[]>([]);
  const [notes, setNotes]       = useState<Note[]>([]);
  const [events, setEvents]     = useState<CalEvent[]>([]);
  const [tags, setTags]         = useState<Tag[]>([]);
  const [habits, setHabits]         = useState<Habit[]>([]);
  const [habitLogs, setHabitLogs]   = useState<HabitLog[]>([]);
  const [shoppingLists, setShoppingLists] = useState<ShoppingList[]>([]);
  const [userCategories, setUserCategories] = useState<Category[]>([]);
  const [routines, setRoutines]         = useState<Routine[]>([]);
  const [routineLogs, setRoutineLogs]   = useState<RoutineLog[]>([]);
  const [form, setForm]         = useState<FormState>({ kind: 'none' });
  const [pendingEventOp, setPendingEventOp] = useState<PendingEventOp | null>(null);
  const [fabOpen, setFabOpen]   = useState(false);
  const [editingNote, setEditingNote] = useState<Note | null>(null);
  const genId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

  const uid = authUser?.uid ?? (booting ? bootUser!.uid : null);
  // true once fresh server data has arrived (cleanup jobs must not run on stale cache)
  const [serverLoaded, setServerLoaded] = useState(false);

  // ── Firestore helpers (user-scoped) ──────────────────────────────
  function fsSet(col: string, id: string, data: object) {
    if (!db || !uid) return;
    setDoc(doc(db, 'users', uid, col, id), clean(data)).catch(console.error);
  }
  function fsUpdate(col: string, id: string, data: object) {
    if (!db || !uid) return;
    updateDoc(doc(db, 'users', uid, col, id), clean(data)).catch(console.error);
  }
  function fsDel(col: string, id: string) {
    if (!db || !uid) return;
    deleteDoc(doc(db, 'users', uid, col, id));
  }

  // ── Undo after delete ─────────────────────────────────────────────
  const [toast, setToast] = useState<UndoToastState | null>(null);
  const showUndo = (message: string, undo: () => void) =>
    setToast({ key: Date.now(), message, undo });
  /** Put items back (insert or replace by id) in state and in Firestore. */
  function restore<X extends { id: string }>(
    setter: React.Dispatch<React.SetStateAction<X[]>>, col: string, items: X[],
  ) {
    const ids = new Set(items.map(i => i.id));
    setter(xs => [...xs.filter(x => !ids.has(x.id)), ...items]);
    items.forEach(i => fsSet(col, i.id, i));
  }

  // ── Load data when user changes ───────────────────────────────────
  useEffect(() => {
    if (!uid || !db) {
      setTasks([]); setEvents([]); setNotes([]); setShopping([]); setTags([]);
      return;
    }
    let cancelled = false;
    setServerLoaded(false);
    // Show the locally cached copy instantly, then refresh from the server
    async function load<T>(col: string, setter: (v: T[]) => void) {
      const ref = collection(db!, 'users', uid!, col);
      try {
        const cached = await getDocsFromCache(ref);
        if (!cancelled && !cached.empty) setter(cached.docs.map(d => d.data() as T));
      } catch { /* no cache yet */ }
      const snap = await getDocs(ref);
      if (!cancelled) setter(snap.docs.map(d => d.data() as T));
    }
    const loads = [
    load<Task>('tasks', setTasks),
    load<ShoppingItem>('shopping', setShopping),
    load<Note>('notes', setNotes),
    load<CalEvent>('events', setEvents),
    load<Tag>('tags', setTags),
    load<Habit>('habits', setHabits),
    load<HabitLog>('habitLogs', setHabitLogs),
    load<ShoppingList>('shoppingLists', setShoppingLists),
    load<Category>('categories', setUserCategories),
    load<Routine>('routines', setRoutines),
    load<RoutineLog>('routineLogs', setRoutineLogs),
    ];
    Promise.allSettled(loads).then(() => { if (!cancelled) setServerLoaded(true); });
    return () => { cancelled = true; };
  }, [uid]);

  // Warm up the other screens in the background once the app is on screen
  useEffect(() => {
    if (!uid) return;
    const t = setTimeout(prefetchScreens, 1500);
    return () => clearTimeout(t);
  }, [uid]);

  // ── Task operations ───────────────────────────────────────────────
  const toggleTask = (id: string) => {
    const task = tasks.find(t => t.id === id);
    if (!task) return;
    const newDone = !task.done;
    haptic(newDone ? 'success' : 'tap');
    setTasks(ts => ts.map(t => t.id === id ? { ...t, done: newDone } : t));
    fsUpdate('tasks', id, { done: newDone });
  };

  const saveTask = (t: Task) => {
    const isNew = !tasks.find(x => x.id === t.id);
    setTasks(ts => isNew ? [...ts, t] : ts.map(x => x.id === t.id ? t : x));
    fsSet('tasks', t.id, t);
  };

  const deleteTask = (id: string) => {
    setTasks(ts => ts.filter(t => t.id !== id));
    fsDel('tasks', id);
  };

  const deleteTaskWithUndo = (id: string) => {
    const t = tasks.find(x => x.id === id);
    deleteTask(id);
    if (t) showUndo('המשימה נמחקה', () => restore(setTasks, 'tasks', [t]));
  };

  /** Save the edited task, plus fresh copies of it on each of `days`. */
  const copyTaskToDays = (t: Task, days: string[]) => {
    const copies = days.map(day => placeOnDay(
      { ...t, id: 'tsk' + genId(), done: false, recurrence: 'once' }, day,
    ));
    const all = [t, ...copies];
    setTasks(ts => [...ts.map(x => (x.id === t.id ? t : x)), ...copies]);
    all.forEach(x => fsSet('tasks', x.id, x));
    const ids = copies.map(c => c.id);
    showUndo(days.length > 1 ? `הועתק ל־${days.length} ימים` : `הועתק ל${longDayLabel(days[0])}`, () => {
      setTasks(ts => ts.filter(x => !ids.includes(x.id)));
      ids.forEach(id => fsDel('tasks', id));
    });
  };

  /** Save the edited task on another day. */
  const moveTaskToDay = (t: Task, day: string) => {
    const before = tasks.find(x => x.id === t.id);
    const moved = placeOnDay(t, day);
    // "Today" tasks have no date to repeat from
    saveTask(moved.today ? { ...moved, recurrence: 'once' } : moved);
    if (before) showUndo(`הועבר ל${longDayLabel(day)}`, () => restore(setTasks, 'tasks', [before]));
  };

  const quickAddTask = (title: string) => {
    saveTask({
      id: 'nt' + genId(),
      title, cat: '', done: false,
      time: null, today: true, todayDate: todayStr(), type: 'general', recurrence: 'once',
    });
  };

  const quickAddLaterTask = (title: string) => {
    saveTask({
      id: 'nt' + genId(),
      title, cat: '', done: false,
      time: null, today: false, type: 'general', recurrence: 'once',
    });
  };

  const quickAddTomorrowTask = (title: string) => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const dateStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    saveTask({
      id: 'nt' + genId(),
      title, cat: '', done: false,
      time: null, today: false, type: 'general', recurrence: 'once',
      date: dateStr,
    });
  };

  const deferTask = (id: string) => {
    const before = tasks.find(t => t.id === id);
    if (before) showUndo('הועבר למחר', () => restore(setTasks, 'tasks', [before]));
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const dateStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    setTasks(ts => ts.map(t => t.id === id ? { ...t, today: false, date: dateStr } : t));
    fsUpdate('tasks', id, { today: false, date: dateStr });
  };

  // ── Event operations ──────────────────────────────────────────────
  const saveEvent = (ev: CalEvent) => {
    setEvents(evs => {
      const isNew = !evs.find(x => x.id === ev.id);
      return isNew ? [...evs, ev] : evs.map(x => x.id === ev.id ? ev : x);
    });
    fsSet('events', ev.id, ev);
  };

  const deleteEvent = (id: string) => {
    setEvents(evs => evs.filter(e => e.id !== id));
    fsDel('events', id);
  };

  /** A one-time copy of an event, without series or routine links. */
  const eventCopy = (ev: CalEvent, day: string): CalEvent => {
    const { excludeDates: _ex, routineId: _r, done: _d, ...base } = ev;
    return { ...base, id: 'ev' + genId(), date: day, recurrence: 'once' };
  };

  /** Copy an event to other days. A repeating event's series is left as it is. */
  const copyEventToDays = (ev: CalEvent, days: string[]) => {
    const original = events.find(x => x.id === ev.id);
    const repeats = !!original?.recurrence && original.recurrence !== 'once';
    const copies = days.map(day => eventCopy(ev, day));
    if (!repeats) saveEvent(ev); // keep the edits made in the form
    setEvents(evs => [...evs, ...copies]);
    copies.forEach(c => fsSet('events', c.id, c));
    const ids = copies.map(c => c.id);
    showUndo(days.length > 1 ? `הועתק ל־${days.length} ימים` : `הועתק ל${longDayLabel(days[0])}`, () => {
      setEvents(evs => evs.filter(x => !ids.includes(x.id)));
      ids.forEach(id => fsDel('events', id));
      if (original && !repeats) restore(setEvents, 'events', [original]);
    });
  };

  /** Move an event to another day. For a repeating event only the opened day moves. */
  const moveEventToDay = (ev: CalEvent, day: string, occurrenceDate?: string) => {
    const original = events.find(x => x.id === ev.id);
    const repeats = !!original?.recurrence && original.recurrence !== 'once';
    if (original && repeats) {
      const occ = occurrenceDate ?? original.date;
      const updated = { ...original, excludeDates: [...(original.excludeDates ?? []), occ] };
      const moved = eventCopy(ev, day);
      setEvents(evs => [...evs.map(e => (e.id === original.id ? updated : e)), moved]);
      fsSet('events', original.id, updated);
      fsSet('events', moved.id, moved);
      showUndo(`הועבר ל${longDayLabel(day)}`, () => {
        setEvents(evs => evs.filter(x => x.id !== moved.id));
        fsDel('events', moved.id);
        restore(setEvents, 'events', [original]);
      });
      return;
    }
    saveEvent({ ...ev, date: day });
    if (original) showUndo(`הועבר ל${longDayLabel(day)}`, () => restore(setEvents, 'events', [original]));
  };

  const handleEventSave = (ev: CalEvent) => {
    const original = events.find(x => x.id === ev.id);
    const isRecurring = original?.recurrence && original.recurrence !== 'once';
    if (original && isRecurring && (form.kind === 'editEvent' || form.kind === 'viewEvent') && form.occurrenceDate) {
      setPendingEventOp({ kind: 'save', ev, occurrenceDate: form.occurrenceDate });
      closeForm();
      return;
    }
    saveEvent(ev);
    closeForm();
  };

  const handleEventDelete = (id: string) => {
    const ev = events.find(e => e.id === id);
    const isRecurring = ev?.recurrence && ev.recurrence !== 'once';
    if (ev && isRecurring && (form.kind === 'editEvent' || form.kind === 'viewEvent') && form.occurrenceDate) {
      setPendingEventOp({ kind: 'delete', id, occurrenceDate: form.occurrenceDate });
      closeForm();
      return;
    }
    deleteEvent(id);
    if (ev) showUndo('האירוע נמחק', () => restore(setEvents, 'events', [ev]));
    closeForm();
  };

  const applyEventScopeThis = () => {
    if (!pendingEventOp) return;
    if (pendingEventOp.kind === 'save') {
      const { ev, occurrenceDate } = pendingEventOp;
      const original = events.find(x => x.id === ev.id);
      if (original) {
        const updated = { ...original, excludeDates: [...(original.excludeDates ?? []), occurrenceDate] };
        setEvents(evs => evs.map(e => e.id === original.id ? updated : e));
        fsSet('events', original.id, updated);
      }
      const newId = 'ev' + Date.now();
      const { excludeDates: _ex, ...evBase } = ev;
      const newEv: CalEvent = { ...evBase, id: newId, date: occurrenceDate, recurrence: 'once' };
      setEvents(evs => [...evs, newEv]);
      fsSet('events', newId, newEv);
    } else {
      const original = events.find(x => x.id === pendingEventOp.id);
      if (original) {
        const updated = { ...original, excludeDates: [...(original.excludeDates ?? []), pendingEventOp.occurrenceDate] };
        setEvents(evs => evs.map(e => e.id === original.id ? updated : e));
        fsSet('events', original.id, updated);
        showUndo('האירוע נמחק', () => restore(setEvents, 'events', [original]));
      }
    }
    setPendingEventOp(null);
  };

  const applyEventScopeSeries = () => {
    if (!pendingEventOp) return;
    if (pendingEventOp.kind === 'save') {
      saveEvent(pendingEventOp.ev);
    } else {
      const original = events.find(x => x.id === pendingEventOp.id);
      deleteEvent(pendingEventOp.id);
      if (original) showUndo('הסדרה נמחקה', () => restore(setEvents, 'events', [original]));
    }
    setPendingEventOp(null);
  };

  // ── Shopping operations ───────────────────────────────────────────
  const toggleShop = (id: string) => {
    haptic('tap');
    const item = shopping.find(s => s.id === id);
    if (!item) return;
    const done = !item.done;
    // Buying a pinned item also takes it off the Today screen
    const patch = done && item.pinned ? { done, pinned: false } : { done };
    setShopping(ss => ss.map(s => s.id === id ? { ...s, ...patch } : s));
    fsUpdate('shopping', id, patch);
  };

  const toggleShopItemPin = (id: string) => {
    const item = shopping.find(s => s.id === id);
    if (!item) return;
    const pinned = !item.pinned;
    haptic('select');
    setShopping(ss => ss.map(s => s.id === id ? { ...s, pinned } : s));
    fsUpdate('shopping', id, { pinned });
  };

  const toggleShopListPin = (id: string) => {
    const list = shoppingLists.find(l => l.id === id);
    if (!list) return;
    const pinned = !list.pinned;
    haptic('select');
    setShoppingLists(ls => ls.map(l => l.id === id ? { ...l, pinned } : l));
    fsUpdate('shoppingLists', id, { pinned });
  };

  const addShop = (title: string, listId: string) => {
    const item: ShoppingItem = { id: 'ns' + genId(), title, done: false, aisle: '', listId };
    setShopping(ss => [...ss, item]);
    fsSet('shopping', item.id, item);
  };

  const addShopList = (title: string, color: string): string => {
    const list: ShoppingList = { id: 'sl' + genId(), title, color };
    setShoppingLists(ls => [...ls, list]);
    fsSet('shoppingLists', list.id, list);
    return list.id;
  };

  const editShopList = (id: string, title: string, color?: string) => {
    setShoppingLists(ls => ls.map(l => l.id === id ? { ...l, title, ...(color ? { color } : {}) } : l));
    fsUpdate('shoppingLists', id, { title, ...(color ? { color } : {}) });
  };

  const deleteShopList = (id: string) => {
    const list = shoppingLists.find(l => l.id === id);
    setShoppingLists(ls => ls.filter(l => l.id !== id));
    fsDel('shoppingLists', id);
    const toDelete = shopping.filter(s => s.listId === id);
    setShopping(ss => ss.filter(s => s.listId !== id));
    toDelete.forEach(s => fsDel('shopping', s.id));
    if (list) showUndo('הרשימה נמחקה', () => {
      restore(setShoppingLists, 'shoppingLists', [list]);
      restore(setShopping, 'shopping', toDelete);
    });
  };

  /** Delete one or more shopping items, with a single undo for all of them. */
  const deleteShopItems = (ids: string[]) => {
    const idSet = new Set(ids);
    const removed = shopping.filter(s => idSet.has(s.id));
    setShopping(ss => ss.filter(s => !idSet.has(s.id)));
    ids.forEach(id => fsDel('shopping', id));
    if (removed.length) {
      showUndo(removed.length === 1 ? 'הפריט נמחק' : `${removed.length} פריטים נמחקו`,
        () => restore(setShopping, 'shopping', removed));
    }
  };

  // One-time cleanup of orphaned shopping items (items whose list was deleted)
  // Daily rollover: stale "today" tasks → done ones deleted, pending ones → overdue
  const taskRolloverDone = useRef(false);
  useEffect(() => {
    if (taskRolloverDone.current || !serverLoaded || !tasks.length) return;
    taskRolloverDone.current = true;
    const tStr = todayStr();
    const yesterday = (() => {
      const d = new Date(); d.setDate(d.getDate() - 1);
      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    })();
    tasks.forEach(t => {
      if (!t.today) return;
      const td = t.todayDate;
      if (!td) {
        // Legacy task with no stamp: done → delete, not done → treat as yesterday's
        if (t.done) { deleteTask(t.id); }
        else { saveTask({ ...t, today: false, date: yesterday }); }
        return;
      }
      if (td < tStr) {
        if (t.done) { deleteTask(t.id); }
        else { saveTask({ ...t, today: false, date: td }); }
      }
    });
  }, [tasks, serverLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const shopCleanupDone = useRef(false);
  useEffect(() => {
    if (shopCleanupDone.current || !serverLoaded || !shoppingLists.length) return;
    shopCleanupDone.current = true;
    const validIds = new Set(shoppingLists.map(l => l.id));
    const orphans = shopping.filter(s => s.listId && !validIds.has(s.listId));
    if (!orphans.length) return;
    setShopping(ss => ss.filter(s => !s.listId || validIds.has(s.listId)));
    orphans.forEach(s => fsDel('shopping', s.id));
  }, [shopping, shoppingLists, serverLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Note operations ───────────────────────────────────────────────
  const saveNote = (note: Note) => {
    setNotes(ns => {
      const isNew = !ns.find(x => x.id === note.id);
      return isNew ? [note, ...ns] : ns.map(x => x.id === note.id ? note : x);
    });
    fsSet('notes', note.id, note);
  };

  const openNewNote = () => {
    const newNote: Note = {
      id: 'nn' + genId(),
      title: '', body: '', tone: 'plain', pinned: false,
      order: topNoteOrder(notes),
    };
    saveNote(newNote);
    setEditingNote(newNote);
  };

  const deleteNote = (id: string, silent = false) => {
    const n = notes.find(x => x.id === id);
    setNotes(ns => ns.filter(n => n.id !== id));
    fsDel('notes', id);
    if (n && !silent) showUndo('הפתק נמחק', () => restore(setNotes, 'notes', [n]));
  };

  const toggleNotePin = (id: string) => {
    const n = notes.find(x => x.id === id);
    if (n) saveNote({ ...n, pinned: !n.pinned });
  };

  /** Save a new manual order (ids from top to bottom). */
  const reorderNotes = (orderedIds: string[]) => {
    const pos = new Map(orderedIds.map((id, i) => [id, i]));
    notes.forEach(n => {
      const order = pos.get(n.id);
      if (order !== undefined && n.order !== order) fsUpdate('notes', n.id, { order });
    });
    setNotes(ns => ns.map(n => {
      const order = pos.get(n.id);
      return order === undefined || n.order === order ? n : { ...n, order };
    }));
  };

  // ── Tag operations ────────────────────────────────────────────────
  const saveTag = (tag: Tag) => {
    setTags(ts => {
      const isNew = !ts.find(t => t.id === tag.id);
      return isNew ? [...ts, tag] : ts.map(t => t.id === tag.id ? tag : t);
    });
    fsSet('tags', tag.id, tag);
  };

  const deleteTag = (tagId: string) => {
    setTags(ts => ts.filter(t => t.id !== tagId));
    fsDel('tags', tagId);
    setNotes(ns => ns.map(n => {
      if (!n.tags?.includes(tagId)) return n;
      const updated = { ...n, tags: n.tags.filter(id => id !== tagId) };
      fsUpdate('notes', n.id, { tags: updated.tags });
      return updated;
    }));
  };

  // ── Habit operations ─────────────────────────────────────────────
  const toggleHabit = (habitId: string) => {
    const today = new Date().toISOString().slice(0, 10);
    const logId = `${habitId}_${today}`;
    const existing = habitLogs.find(l => l.id === logId);
    if (existing) {
      setHabitLogs(ls => ls.filter(l => l.id !== logId));
      fsDel('habitLogs', logId);
    } else {
      const log: HabitLog = { id: logId, habitId, date: today };
      setHabitLogs(ls => [...ls, log]);
      fsSet('habitLogs', logId, log);
    }
  };

  const addHabit = (title: string) => {
    const habit: Habit = {
      id: 'hb' + Date.now(),
      title,
      createdAt: new Date().toISOString().slice(0, 10),
    };
    setHabits(hs => [...hs, habit]);
    fsSet('habits', habit.id, habit);
  };

  const editHabit = (id: string, title: string) => {
    setHabits(hs => hs.map(h => h.id === id ? { ...h, title } : h));
    fsUpdate('habits', id, { title });
  };

  const deleteHabit = (id: string) => {
    setHabits(hs => hs.filter(h => h.id !== id));
    fsDel('habits', id);
    const toDelete = habitLogs.filter(l => l.habitId === id);
    setHabitLogs(ls => ls.filter(l => l.habitId !== id));
    toDelete.forEach(l => fsDel('habitLogs', l.id));
  };

  // ── Category operations ───────────────────────────────────────────
  // Force the Aurora pastel palette on every category — builtin uses its
  // canonical pastel, custom categories get a deterministic pastel from the
  // shared 8-color palette. Saved labels are preserved.
  const allCategories = useMemo(() => {
    const merged: Record<string, Category> = { ...DEFAULT_CATEGORIES };
    userCategories.forEach(cat => {
      const def = DEFAULT_CATEGORIES[cat.id];
      if (def) {
        merged[cat.id] = { ...def, label: cat.label || def.label };
      } else {
        merged[cat.id] = { ...cat, color: pastelForCategoryId(cat.id) };
      }
    });
    return merged;
  }, [userCategories]);

  const saveCategory = (cat: Category) => {
    setUserCategories(cs => {
      const isNew = !cs.find(c => c.id === cat.id);
      return isNew ? [...cs, cat] : cs.map(c => c.id === cat.id ? cat : c);
    });
    fsSet('categories', cat.id, cat);
  };

  const addCategory = (label: string, color: string) => {
    const cat: Category = { id: 'cat' + genId(), label, color };
    setUserCategories(cs => [...cs, cat]);
    fsSet('categories', cat.id, cat);
  };

  const deleteCategory = (id: string) => {
    setUserCategories(cs => cs.filter(c => c.id !== id));
    fsDel('categories', id);
    const fallback = 'personal';
    const tasksToFix = tasks.filter(t => t.cat === id);
    if (tasksToFix.length) {
      setTasks(ts => ts.map(t => t.cat === id ? { ...t, cat: fallback } : t));
      tasksToFix.forEach(t => fsUpdate('tasks', t.id, { cat: fallback }));
    }
    const eventsToFix = events.filter(ev => ev.cat === id);
    if (eventsToFix.length) {
      setEvents(evs => evs.map(ev => ev.cat === id ? { ...ev, cat: fallback } : ev));
      eventsToFix.forEach(ev => fsUpdate('events', ev.id, { cat: fallback }));
    }
  };

  // ── Routine operations ────────────────────────────────────────────
  const createRoutine = (r: Omit<Routine, 'id' | 'createdAt'>) => {
    const routine: Routine = {
      ...r,
      id: 'rt' + Date.now() + Math.floor(Math.random() * 100),
      createdAt: todayStrLocal(),
    };
    setRoutines(rs => [...rs, routine]);
    fsSet('routines', routine.id, routine);
  };

  const updateRoutine = (id: string, patch: Partial<Routine>) => {
    setRoutines(rs => rs.map(r => r.id === id ? { ...r, ...patch } : r));
    fsUpdate('routines', id, patch);
  };

  const deleteRoutine = (id: string) => {
    setRoutines(rs => rs.filter(r => r.id !== id));
    fsDel('routines', id);
    // Also drop its logs
    const orphanLogs = routineLogs.filter(l => l.routineId === id);
    if (orphanLogs.length) {
      setRoutineLogs(ls => ls.filter(l => l.routineId !== id));
      orphanLogs.forEach(l => fsDel('routineLogs', l.id));
    }
  };

  /** Increment (or decrement) the counter for a routine on today/this-week.
   *  delta = +1 to tap, -1 to undo. Daily uses today's date; weekly uses week start. */
  const logRoutineTap = (routineId: string, delta: number) => {
    const r = routines.find(x => x.id === routineId);
    if (!r) return;
    const periodDate = r.kind === 'daily' ? todayStrLocal() : weekStartStr();
    const logId = `${routineId}_${periodDate}`;
    const existing = routineLogs.find(l => l.id === logId);
    const nextCount = Math.max(0, (existing?.count ?? 0) + delta);
    if (nextCount === 0 && existing) {
      setRoutineLogs(ls => ls.filter(l => l.id !== logId));
      fsDel('routineLogs', logId);
      return;
    }
    const log: RoutineLog = {
      id: logId,
      routineId,
      date: periodDate,
      count: nextCount,
    };
    if (existing) {
      setRoutineLogs(ls => ls.map(l => l.id === logId ? log : l));
    } else {
      setRoutineLogs(ls => [...ls, log]);
    }
    fsSet('routineLogs', logId, log);
  };

  /** Create a calendar event prefilled from a weekly routine. */
  const scheduleWeeklyRoutine = (routine: Routine, date: string, time: string) => {
    let end: string | undefined;
    if (routine.duration) {
      const [hh, mm] = time.split(':').map(Number);
      const total = hh * 60 + mm + routine.duration;
      const eh = Math.floor(total / 60) % 24;
      const em = total % 60;
      end = `${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`;
    }
    const ev: CalEvent = {
      id: 'ev' + Date.now(),
      title: routine.title,
      date, time,
      ...(end ? { end } : {}),
      cat: 'personal',
      recurrence: 'once',
      routineId: routine.id,
    };
    saveEvent(ev);
  };

  // ── Sign out ──────────────────────────────────────────────────────
  const handleSignOut = async () => {
    if (auth) await authSignOut(auth);
  };

  // ── Email verification ────────────────────────────────────────────
  function isGoogleUser(u: User) {
    return u.providerData.some(p => p.providerId === 'google.com');
  }
  const handleVerified = () => setReloadCount(c => c + 1);
  const handleUserUpdated = () => setReloadCount(c => c + 1);

  // ── Date format ───────────────────────────────────────────────────
  const handleDateFormatChange = (f: DateFormat) => {
    setDateFormat(f);
    localStorage.setItem('dateFormat', f);
  };

  // ── Tab change: close FAB, start at the top, slide in from the tab's side ──
  const scrollRef = useRef<HTMLDivElement>(null);
  const tabContentRef = useRef<HTMLDivElement>(null);
  const [tabDir, setTabDir] = useState<'from-left' | 'from-right'>('from-left');
  const tabRef = useRef(tab);
  tabRef.current = tab;
  /** Switch tab; the new content slides in from that tab's side (RTL: later tabs sit to the left). */
  const goTab = (next: TabId) => {
    if (next === tabRef.current) return;
    setTabDir(TAB_ORDER.indexOf(next) > TAB_ORDER.indexOf(tabRef.current) ? 'from-left' : 'from-right');
    setTab(next);
  };
  const goTabRef = useRef(goTab);
  goTabRef.current = goTab;
  useEffect(() => {
    setFabOpen(false);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [tab]);

  // ── Swipe sideways on the page to move between tabs ──
  // The page follows the finger; let go past ~25% (or flick) to switch.
  // Areas with their own sideways gesture opt out with data-swipe-lock
  // ("both", or "left"/"right" for the finger direction they use).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let s: { x0: number; y0: number; t0: number; lastX: number; lastT: number; on: boolean | null; lock: string } | null = null;
    const content = () => tabContentRef.current;

    const scrollsSideways = (from: HTMLElement) => {
      for (let n: HTMLElement | null = from; n && n !== el; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 2) {
          const ox = getComputedStyle(n).overflowX;
          if (ox === 'auto' || ox === 'scroll') return true;
        }
      }
      return false;
    };
    const neighbor = (dx: number) => {
      const i = TAB_ORDER.indexOf(tabRef.current) + (dx > 0 ? 1 : -1); // finger right → next tab
      return TAB_ORDER[i];
    };

    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1) { s = null; return; }
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (scrollsSideways(target)) return;
      const lock = target.closest<HTMLElement>('[data-swipe-lock]')?.dataset.swipeLock ?? '';
      if (lock === 'both') return;
      const t = e.touches[0];
      s = { x0: t.clientX, y0: t.clientY, t0: performance.now(), lastX: t.clientX, lastT: performance.now(), on: null, lock };
    };
    const move = (e: TouchEvent) => {
      if (!s) return;
      const t = e.touches[0];
      const dx = t.clientX - s.x0, dy = t.clientY - s.y0;
      if (s.on === null) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        const sideways = Math.abs(dx) > Math.abs(dy) * 1.4;
        const longPress = performance.now() - s.t0 > 350; // notes drag etc.
        const locked = (dx < 0 && s.lock === 'left') || (dx > 0 && s.lock === 'right');
        if (!sideways || longPress || locked) { s = null; return; }
        s.on = true;
      }
      e.preventDefault();
      s.lastX = t.clientX; s.lastT = performance.now();
      const w = el.clientWidth;
      const d = neighbor(dx) ? dx : dx * 0.25; // rubber band at the ends
      const c = content();
      if (c) {
        c.style.transition = 'none';
        c.style.transform = `translateX(${d}px)`;
        c.style.opacity = String(1 - Math.min(1, Math.abs(d) / w) * 0.5);
      }
    };
    const end = () => {
      if (!s) return;
      const st = s; s = null;
      if (!st.on) return;
      const c = content();
      const dx = st.lastX - st.x0;
      const v = Math.abs(dx) / Math.max(1, st.lastT - st.t0);
      const next = neighbor(dx);
      const w = el.clientWidth;
      if (next && (Math.abs(dx) > w * 0.25 || (Math.abs(dx) > 40 && v > 0.45))) {
        if (c) {
          c.style.transition = 'transform .16s ease-in, opacity .16s';
          c.style.transform = `translateX(${dx > 0 ? w * 0.6 : -w * 0.6}px)`;
          c.style.opacity = '0';
        }
        haptic('select');
        setTimeout(() => goTabRef.current(next), 150);
      } else if (c) {
        c.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1), opacity .22s';
        c.style.transform = 'translateX(0)';
        c.style.opacity = '1';
        // Clear the transform afterwards so position:fixed children work again
        setTimeout(() => { c.style.transform = ''; c.style.transition = ''; c.style.opacity = ''; }, 240);
      }
    };

    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [authUser, showWeather, reloadCount]);

  // ── Back button (Android / PWA) ───────────────────────────────────
  useEffect(() => {
    history.pushState(null, '', location.href);
    const onPop = () => {
      let handled = false;
      if (editingNote) {
        handled = true;
        history.pushState(null, '', location.href);
        setEditingNote(null);
      }
      setForm(f => {
        if (!handled && f.kind !== 'none') {
          handled = true;
          history.pushState(null, '', location.href);
          return { kind: 'none' };
        }
        return f;
      });
      if (!handled) {
        setTab(t => {
          if (t !== 'today') { history.pushState(null, '', location.href); return 'today'; }
          return t;
        });
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [editingNote]);

  // ── Form helpers ──────────────────────────────────────────────────
  const closeForm = () => setForm({ kind: 'none' });
  const isTaskForm  = form.kind === 'addTask'  || form.kind === 'editTask';
  const isEventForm = form.kind === 'addEvent' || form.kind === 'editEvent';

  // ── Loading ───────────────────────────────────────────────────────
  if (authUser === undefined && !booting) {
    return <Splash />;
  }

  // ── Not authenticated ─────────────────────────────────────────────
  if (authUser === null) return <AuthScreen />;

  // ── Email not verified (skip for Google users) ────────────────────
  // reloadCount triggers re-render so auth.currentUser.emailVerified is re-read after reload()
  const emailVerified = booting || (reloadCount >= 0 && authUser && (isGoogleUser(authUser)
    || (auth?.currentUser?.emailVerified ?? authUser.emailVerified)));
  if (!emailVerified && authUser) {
    return <VerifyEmailScreen user={authUser} onVerified={handleVerified} />;
  }

  // ── Authenticated ─────────────────────────────────────────────────
  const displayName = auth?.currentUser?.displayName ?? authUser?.displayName ?? bootUser?.displayName ?? '';
  const firstName = displayName.split(' ')[0];
  const userEmail = auth?.currentUser?.email ?? authUser?.email ?? bootUser?.email ?? '';

  if (showWeather) {
    return (
      <CategoriesCtx.Provider value={allCategories}>
      <div dir="rtl" style={{
        height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
        background: 'transparent', color: T.color.text,
        fontFamily: T.fonts.body, WebkitFontSmoothing: 'antialiased',
        maxWidth: 480, margin: '0 auto', position: 'relative',
      }}>
        <WeatherScreen onClose={() => setShowWeather(false)} />
        {/* Keep the bottom menu here too: any tab closes the weather page and goes there */}
        <TabBar
          tab={tab}
          setTab={t => { setShowWeather(false); goTab(t); }}
          onActiveTap={() => setShowWeather(false)}
        />
      </div>
      </CategoriesCtx.Provider>
    );
  }

  return (
    <CategoriesCtx.Provider value={allCategories}>
    <div dir="rtl" style={{
      height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
      background: 'transparent', color: T.color.text,
      fontFamily: T.fonts.body, WebkitFontSmoothing: 'antialiased',
      maxWidth: 480, margin: '0 auto', position: 'relative',
    }}>
      <div ref={scrollRef} style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', touchAction: 'pan-y' }}>
        <div key={tab} ref={tabContentRef} className={`yomi-tab-in ${tabDir}`}>
        {tab === 'today' && (
          <TodayScreen
            tasks={tasks} events={events}
            routines={routines}
            routineLogs={routineLogs}
            onLogRoutine={logRoutineTap}
            userName={firstName}
            userEmail={userEmail}
            dateFormat={dateFormat}
            onToggleTask={toggleTask}
            onAddTask={quickAddTask}
            shopping={shopping}
            shoppingLists={shoppingLists}
            onToggleShop={toggleShop}
            onTogglePinItem={toggleShopItemPin}
            onTogglePinList={toggleShopListPin}
            onOpenShopping={() => goTab('shopping')}
            onEditTask={t => setForm({ kind: 'viewTask', task: t })}
            onEditEvent={(ev, date) => setForm({ kind: 'viewEvent', event: ev, occurrenceDate: date })}
            onOpenSettings={() => setShowSettings(true)}
            onOpenWeather={() => setShowWeather(true)}
            onSignOut={handleSignOut}
          />
        )}
        {tab === 'routine' && (
          <RoutineScreen
            routines={routines}
            routineLogs={routineLogs}
            events={events}
            onCreateRoutine={createRoutine}
            onUpdateRoutine={updateRoutine}
            onDeleteRoutine={deleteRoutine}
            onLogTap={logRoutineTap}
            onScheduleWeekly={scheduleWeeklyRoutine}
          />
        )}
        {tab === 'tasks' && (
          <TasksScreen
            tasks={tasks}
            routines={routines}
            routineLogs={routineLogs}
            onToggleTask={toggleTask}
            onAddTask={quickAddTask}
            onAddTomorrowTask={quickAddTomorrowTask}
            onAddLaterTask={quickAddLaterTask}
            onEditTask={t => setForm({ kind: 'viewTask', task: t })}
            onDeferTask={deferTask}
          />
        )}
        {tab === 'shopping' && (
          <ShoppingScreen
            shopping={shopping}
            shoppingLists={shoppingLists}
            onToggle={toggleShop}
            onAdd={addShop}
            onDelete={deleteShopItems}
            onTogglePinItem={toggleShopItemPin}
            onTogglePinList={toggleShopListPin}
            onAddList={addShopList}
            onEditList={editShopList}
            onDeleteList={deleteShopList}
          />
        )}
        {tab === 'notes' && (
          <NotesScreen
            notes={notes}
            tags={tags}
            onAdd={openNewNote}
            onEdit={n => setEditingNote(n)}
            onDelete={id => deleteNote(id)}
            onTogglePin={toggleNotePin}
            onReorder={reorderNotes}
          />
        )}
        {tab === 'calendar' && (
          <CalendarScreen
            events={events}
            tasks={tasks}
            dateFormat={dateFormat}
            onEditEvent={(ev, date) => setForm({ kind: 'viewEvent', event: ev, occurrenceDate: date })}
            onEditTask={t => setForm({ kind: 'viewTask', task: t })}
            onAddEvent={date => setForm({ kind: 'addEvent', date })}
            onAddTask={date => setForm({ kind: 'addTask', date })}
          />
        )}
        </div>
      </div>

      <TabBar tab={tab} setTab={goTab} />

      {/* FAB */}
      {(tab === 'today' || tab === 'tasks') && (
        <>
          {fabOpen && (
            <div onClick={() => setFabOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 38 }} />
          )}
          {fabOpen && (
            <div style={{
              position: 'absolute', bottom: 150, insetInlineEnd: 18, zIndex: 39,
              background: 'rgba(255,255,255,0.85)',
              backdropFilter: 'blur(20px) saturate(160%)',
              WebkitBackdropFilter: 'blur(20px) saturate(160%)',
              borderRadius: 20, padding: '8px 0',
              boxShadow: `0 1px 0 rgba(255,255,255,0.7) inset, 0 12px 32px ${T.color.primary}33`,
              minWidth: 168,
              display: 'flex', flexDirection: 'column',
            }}>
              <button onClick={() => { setFabOpen(false); setForm({ kind: 'addTask' }); }} style={{
                border: 'none', background: 'none', cursor: 'pointer',
                padding: '12px 20px', fontSize: 15, fontWeight: 700,
                fontFamily: T.fonts.body, color: T.color.text, textAlign: 'right',
                display: 'flex', alignItems: 'center', gap: 10,
              }}>
                <span style={{ fontSize: 18 }}>✓</span> משימה חדשה
              </button>
              <div style={{ height: 1, background: T.color.line, margin: '0 12px' }} />
              <button onClick={() => { setFabOpen(false); setForm({ kind: 'addEvent' }); }} style={{
                border: 'none', background: 'none', cursor: 'pointer',
                padding: '12px 20px', fontSize: 15, fontWeight: 700,
                fontFamily: T.fonts.body, color: T.color.text, textAlign: 'right',
                display: 'flex', alignItems: 'center', gap: 10,
              }}>
                <span style={{ fontSize: 18 }}>📅</span> אירוע חדש
              </button>
            </div>
          )}
          <button
            onClick={() => setFabOpen(o => !o)}
            style={{
              position: 'absolute', bottom: 90, insetInlineEnd: 18, zIndex: 40,
              width: 58, height: 58, borderRadius: 99,
              background: `linear-gradient(135deg, ${T.color.primary} 0%, ${T.color.heroFrom} 100%)`,
              border: 'none', cursor: 'pointer',
              boxShadow:
                `0 1px 0 rgba(255,255,255,0.4) inset, 0 4px 12px ${T.color.primary}55, 0 14px 32px ${T.color.primary}33`,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 30, color: '#fff', fontWeight: 300,
              transform: fabOpen ? 'rotate(45deg) scale(0.95)' : 'rotate(0) scale(1)',
              transition: 'transform .25s cubic-bezier(.34,1.56,.64,1)',
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            +
          </button>
        </>
      )}

      {/* Settings overlay */}
      {showSettings && authUser && (
        <SettingsScreen
          user={authUser}
          dateFormat={dateFormat}
          allCategories={allCategories}
          onDateFormatChange={handleDateFormatChange}
          onSaveCategory={saveCategory}
          onAddCategory={addCategory}
          onDeleteCategory={deleteCategory}
          onClose={() => setShowSettings(false)}
          onUserUpdated={handleUserUpdated}
        />
      )}

      {/* Note editor overlay */}
      {editingNote && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 50 }}>
          <NoteEditor
            note={editingNote}
            allTags={tags}
            onSave={saveNote}
            onSaveTag={saveTag}
            onDeleteTag={deleteTag}
            onDelete={(id, silent) => { deleteNote(id, silent); setEditingNote(null); }}
            onClose={() => setEditingNote(null)}
          />
        </div>
      )}

      {/* One sheet for viewing, editing and adding a task, so view → edit doesn't flicker */}
      <BottomSheet
        open={isTaskForm || form.kind === 'viewTask'}
        onClose={closeForm}
        compact={form.kind === 'viewTask'}
        title={form.kind === 'viewTask' ? 'משימה' : form.kind === 'editTask' ? 'עריכת משימה' : 'משימה חדשה'}
        headerActions={
          form.kind === 'viewTask' ? (
            <>
              <SheetIconButton label="עריכה" onClick={() => {
                const cur = tasks.find(x => x.id === form.task.id) ?? form.task;
                setForm({ kind: 'editTask', task: cur });
              }}>
                <Icon.edit size={15} color={T.color.primaryDeep} sw={2} />
              </SheetIconButton>
              <SheetIconButton label="מחיקה" danger onClick={() => { deleteTaskWithUndo(form.task.id); closeForm(); }}>
                <Icon.trash size={15} color="#d9667a" sw={2} />
              </SheetIconButton>
            </>
          ) : form.kind === 'editTask' ? (
            <SheetIconButton label="מחיקה" danger onClick={() => { deleteTaskWithUndo(form.task.id); closeForm(); }}>
              <Icon.trash size={15} color="#d9667a" sw={2} />
            </SheetIconButton>
          ) : null
        }
      >
        {form.kind === 'viewTask' && (
          <TaskView
            task={tasks.find(x => x.id === form.task.id) ?? form.task}
            onToggle={() => toggleTask(form.task.id)}
          />
        )}
        {isTaskForm && (
          <TaskForm
            key={form.kind}
            initial={form.kind === 'editTask' ? form.task : undefined}
            defaultDate={form.kind === 'addTask' ? form.date : undefined}
            onSave={t => {
              saveTask(t.today ? { ...t, todayDate: todayStr() } : t);
              closeForm();
            }}
            onCopy={(t, days) => {
              copyTaskToDays(t.today ? { ...t, todayDate: todayStr() } : t, days);
              closeForm();
            }}
            onMove={(t, day) => { moveTaskToDay(t, day); closeForm(); }}
          />
        )}
      </BottomSheet>

      {/* One sheet for viewing, editing and adding an event */}
      <BottomSheet
        open={isEventForm || form.kind === 'viewEvent'}
        onClose={closeForm}
        compact={form.kind === 'viewEvent'}
        title={form.kind === 'viewEvent' ? 'אירוע' : form.kind === 'editEvent' ? 'עריכת אירוע' : 'אירוע חדש'}
        headerActions={
          form.kind === 'viewEvent' || form.kind === 'editEvent' ? (
            <>
              {form.kind === 'viewEvent' && (
                <SheetIconButton label="עריכה" onClick={() => {
                  const cur = events.find(x => x.id === form.event.id) ?? form.event;
                  setForm({ kind: 'editEvent', event: cur, occurrenceDate: form.occurrenceDate });
                }}>
                  <Icon.edit size={15} color={T.color.primaryDeep} sw={2} />
                </SheetIconButton>
              )}
              <SheetIconButton label="מחיקה" danger onClick={() => handleEventDelete(form.event.id)}>
                <Icon.trash size={15} color="#d9667a" sw={2} />
              </SheetIconButton>
            </>
          ) : null
        }
      >
        {form.kind === 'viewEvent' && (
          <EventView
            event={events.find(x => x.id === form.event.id) ?? form.event}
            date={form.occurrenceDate}
          />
        )}
        {isEventForm && (
          <EventForm
            key={form.kind}
            initial={form.kind === 'editEvent' ? form.event : undefined}
            defaultDate={form.kind === 'addEvent' ? form.date : undefined}
            occurrenceDate={form.kind === 'editEvent' ? form.occurrenceDate : undefined}
            onSave={handleEventSave}
            onCopy={(ev, days) => { copyEventToDays(ev, days); closeForm(); }}
            onMove={(ev, day) => {
              moveEventToDay(ev, day, form.kind === 'editEvent' ? form.occurrenceDate : undefined);
              closeForm();
            }}
          />
        )}
      </BottomSheet>

      <UndoToast toast={toast} onDismiss={() => setToast(null)} />

      {/* Recurring event scope dialog */}
      {pendingEventOp && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 60,
          background: 'rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
        }}>
          <div style={{
            background: '#fff', borderRadius: '24px 24px 0 0',
            padding: '24px 20px 40px', width: '100%', maxWidth: 480,
            direction: 'rtl',
          }}>
            <h3 style={{ margin: '0 0 8px', fontFamily: T.fonts.heading, fontWeight: 700, fontSize: 18, color: T.color.text }}>
              {pendingEventOp.kind === 'save' ? 'עריכת אירוע חוזר' : 'מחיקת אירוע חוזר'}
            </h3>
            <p style={{ margin: '0 0 20px', fontSize: 14, color: T.color.textMuted }}>
              האירוע הזה הוא חלק מסדרה חוזרת. מה ברצונך לשנות?
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button onClick={applyEventScopeThis} style={{
                border: 'none', borderRadius: 99, padding: '13px 0',
                background: T.color.primarySoft, color: T.color.primaryDeep,
                fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: T.fonts.body,
              }}>רק האירוע הזה</button>
              <button onClick={applyEventScopeSeries} style={{
                border: 'none', borderRadius: 99, padding: '13px 0',
                background: `linear-gradient(135deg, ${T.color.primary}, ${T.color.heroFrom})`,
                color: '#fff', boxShadow: `0 4px 14px ${T.color.primary}55`,
                fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: T.fonts.body,
              }}>{pendingEventOp.kind === 'save' ? 'עדכן את כל הסדרה' : 'מחק את כל הסדרה'}</button>
              <button onClick={() => setPendingEventOp(null)} style={{
                border: 'none', borderRadius: 99, padding: '11px 0',
                background: 'transparent', color: T.color.textMuted,
                fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: T.fonts.body,
              }}>ביטול</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </CategoriesCtx.Provider>
  );
}


function Splash() {
  return (
    <div style={{
      height: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: `linear-gradient(155deg, ${T.color.heroFrom} 0%, ${T.color.primaryDeep} 90%)`,
      maxWidth: 480, margin: '0 auto',
    }}>
      <img src="/yomi-logo-horizontal-white.svg" alt="יומי" style={{ height: 56, opacity: 0.92 }} />
    </div>
  );
}

export default function App() {
  return (
    <Suspense fallback={<Splash />}>
      <AppInner />
    </Suspense>
  );
}
