/**
 * The app's date / date-time / time box (operator 2026-12-01: "whatever date and
 * time format is configured, that format should come in all pages", tablet
 * included). A native <input type="date | datetime-local | time"> renders in the
 * DEVICE's format, which Config -> Date & Time cannot reach.
 *
 *   DateInput      value 'yyyy-mm-dd'
 *   DateTimeInput  value 'yyyy-mm-ddThh:mm' (wall clock, no zone)
 *   TimeInput      value 'hh:mm' (24-hour)
 *
 * The VALUE contract is the native input's, so a call site swaps the element and
 * keeps its state and lib/datetime-input.ts conversions. What changes:
 *  - onChange receives the VALUE string, not an event;
 *  - the box shows and accepts the configured dateFormat / timeFormat (the value
 *    form, e.g. a pasted '2026-07-15', is accepted too);
 *  - onChange fires only for a complete, valid, in-range value ('' clears). A
 *    half-typed or invalid text is kept and marked as an error, never sent;
 *  - min / max grey out days in the calendar and refuse an out-of-range typed
 *    value. Nothing is ever corrected for the user, and the component never
 *    touches a sibling (the DateRangeFilter rule). A caller with its own message
 *    (DateRangeFilter) takes the refusal through `onRejected`;
 *  - a calendar popover (button beside the box, or Alt+ArrowDown) picks the day;
 *    arrow keys / PageUp / PageDown move in it, Enter picks, Escape closes;
 *  - every target is 44 px under a coarse pointer (tablet).
 *
 * Tests read the committed value from `data-value` on the box (and the bounds from
 * `data-min` / `data-max`).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { isoToDateInput } from '@/lib/datetime-input';
import {
  MONTHS_SHORT, daysInMonth, dayKey, formatClock, formatDay, formatPattern, isValueForm, parseDayKey, parseTimeKey,
  rangeProblem, textToValue, timeKey, valueToText, type DateInputMode, type DayParts, type TimeParts,
} from '@/lib/date-input-format';

export interface DateInputBaseProps {
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  name?: string;
  placeholder?: string;
  /** Classes for the text box (size, width, colours). */
  className?: string;
  /** Classes for the outer wrapper (e.g. 'w-full'). */
  containerClassName?: string;
  title?: string;
  autoFocus?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  'data-testid'?: string;
  /**
   * A complete typed / picked value outside min / max. Given, the caller shows
   * its own message (DateRangeFilter's range hint) and the box shows none.
   */
  onRejected?: (value: string, edge: 'min' | 'max') => void;
}

const BASE_BOX = cn(
  'h-10 rounded-lg border bg-white pl-3 pr-10 text-sm text-slate-900 tabular-nums',
  '[@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:pr-12',
  'placeholder:text-slate-400 hover:border-slate-400',
  'focus:outline-none focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15',
  'disabled:cursor-not-allowed disabled:opacity-60 disabled:bg-slate-50 disabled:hover:border-slate-300',
);

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** Closes the calendar / time popover that is open, if any (one at a time). */
let openPopoverCloser: (() => void) | null = null;

/**
 * For a hardware-back handler (the tablet's useAndroidBackButton): close an open
 * date / time popover and report it, so back closes the calendar before it
 * leaves the screen. Returns false when none was open.
 */
export function closeOpenDatePopover(): boolean {
  if (!openPopoverCloser) return false;
  const close = openPopoverCloser;
  openPopoverCloser = null;
  close();
  return true;
}

/** Same as hooks/use-datetime-format.ts defaultConfig (and datetime.def.ts). */
const CONFIG_DEFAULTS = { dateFormat: 'DD/MM/YYYY', timeFormat: '12-hour', timezone: 'Asia/Kolkata' };

function shiftDay(p: DayParts, days: number): DayParts {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
function shiftMonth(p: DayParts, months: number): DayParts {
  const first = new Date(Date.UTC(p.y, p.m - 1 + months, 1));
  const y = first.getUTCFullYear();
  const m = first.getUTCMonth() + 1;
  return { y, m, d: Math.min(p.d, daysInMonth(y, m)) };
}

function DateTimeBox({ mode, ...props }: DateInputBaseProps & { mode: DateInputMode }) {
  const {
    value, onChange, min, max, disabled, required, id, name, placeholder, className, containerClassName,
    title, autoFocus, onRejected,
  } = props;
  // A missing or partial config (a page test's partial hook mock, a config still
  // loading) must not crash a page: fall back to the hook's own defaults.
  const raw = useDatetimeFormat()?.config as Partial<typeof CONFIG_DEFAULTS> | undefined;
  const config = {
    dateFormat: raw?.dateFormat || CONFIG_DEFAULTS.dateFormat,
    timeFormat: raw?.timeFormat || CONFIG_DEFAULTS.timeFormat,
    timezone: raw?.timezone || CONFIG_DEFAULTS.timezone,
  };
  const fmt = useMemo(() => ({ dateFormat: config.dateFormat, timeFormat: config.timeFormat }), [config.dateFormat, config.timeFormat]);
  const pattern = formatPattern(mode, fmt);

  const [text, setText] = useState(() => valueToText(value, mode, fmt));
  const [error, setError] = useState('');
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const lastSent = useRef<string | null>(null);
  const boxRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const popId = useId();

  // The value (or the configured format) changed from outside: show it, unless it
  // is the value this box just sent while the operator is still typing it.
  useEffect(() => {
    if (focused && lastSent.current === value) return;
    setText(valueToText(value, mode, fmt));
    setError('');
    lastSent.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, mode, fmt.dateFormat, fmt.timeFormat]);

  const describe = (v: string) => valueToText(v, mode, fmt);
  const rangeMessage = (edge: 'min' | 'max') =>
    edge === 'min' ? `Must be on or after ${describe(min!)}.` : `Must be on or before ${describe(max!)}.`;

  /** Send a complete value, or say why not. true = sent (or nothing to send). */
  const commit = (next: string): boolean => {
    const edge = rangeProblem(next, min, max);
    if (edge) {
      if (onRejected) { setError(''); onRejected(next, edge); } else setError(rangeMessage(edge));
      return false;
    }
    setError('');
    if (next !== value) { lastSent.current = next; onChange(next); }
    return true;
  };

  /**
   * Whether typed text is finished, so it may be sent WHILE typing: as long as the
   * configured pattern, or the full value form ('2026-07-15', '2026-07-15T09:30').
   * Anything shorter waits for Enter or blur. Without this, 'YYYY-MM-DD' (or a
   * typed ISO value) sent '2026-12-1' on its way to '2026-12-15': an extra fetch,
   * and a range hint flashed against a From of 2026-12-10.
   */
  const isFinished = (raw: string) => {
    const s = raw.trim();
    if (!s) return true; // clearing
    if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(s)) return true;
    return s.length >= pattern.length;
  };

  const onType = (raw: string) => {
    setText(raw);
    setError(''); // judged on Enter / blur: a half-typed value is not yet wrong
    if (!isFinished(raw)) return;
    const parsed = textToValue(raw, mode, fmt);
    if (parsed.ok) commit(parsed.value);
  };

  /**
   * Enter / blur: send what is typed (or say why not) and show it in the
   * configured format. Returns true when a NEW value was sent.
   */
  const settle = (): boolean => {
    const parsed = textToValue(text, mode, fmt);
    if (!parsed.ok) {
      setError(`Enter ${mode === 'time' ? 'a time' : mode === 'date' ? 'a date' : 'a date and time'} as ${pattern}.`);
      return false;
    }
    const current = lastSent.current ?? value;
    const isNew = parsed.value !== current;
    if (commit(parsed.value)) {
      setText(valueToText(parsed.value, mode, fmt));
      lastSent.current = null;
      return isNew;
    }
    // Refused against min / max. A caller with onRejected showed its message:
    // revert to the value held. Otherwise keep the text beside the error.
    if (onRejected) { setText(valueToText(value, mode, fmt)); lastSent.current = null; }
    return false;
  };

  const onBlur = () => {
    setFocused(false);
    settle();
  };

  // ── calendar / time popover ──────────────────────────────────────────────
  // Only a real value of this mode counts (a zoned instant is not a wall clock).
  const held = isValueForm(value, mode) ? value : '';
  const selectedDay = mode === 'time' ? null : parseDayKey(held);
  const selectedTime = parseTimeKey(held);
  const today = useMemo(() => parseDayKey(isoToDateInput(new Date().toISOString(), config.timezone)), [config.timezone, open]);
  const [view, setView] = useState<DayParts>(() => selectedDay ?? today ?? { y: 2026, m: 1, d: 1 });
  const [cursor, setCursor] = useState<DayParts | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const openPopover = () => {
    if (disabled) return;
    const start = parseDayKey(lastSent.current ?? held) ?? today ?? { y: 2026, m: 1, d: 1 };
    setView(start);
    setCursor(start);
    setOpen(true);
  };
  const closePopover = (refocus = true) => {
    setOpen(false);
    if (refocus) boxRef.current?.focus();
  };

  // Fixed position under (or above) the box, in a portal so a dialog's overflow
  // or transform cannot clip it. Follows the box while anything scrolls.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = anchorRef.current?.getBoundingClientRect();
      if (!r) return;
      const h = popRef.current?.offsetHeight ?? 360;
      const w = popRef.current?.offsetWidth ?? 300;
      const below = window.innerHeight - r.bottom;
      const top = below < h + 8 && r.top > below ? Math.max(8, r.top - h - 4) : r.bottom + 4;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
      setPos({ top, left });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open]);

  // The open calendar is what the tablet's Android back closes first
  // (closeOpenDatePopover, called by the wrapper's back handler).
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    openPopoverCloser = close;
    return () => { if (openPopoverCloser === close) openPopoverCloser = null; };
  }, [open]);

  // Close on a press outside the box and the popover.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    // passive: it only reads the target, and a non-passive touch listener blocks
    // scrolling (Chrome logs a violation on every tablet page with a date box).
    document.addEventListener('touchstart', onDown, { passive: true });
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('touchstart', onDown); };
  }, [open]);

  // Keyboard focus follows the cursor day.
  useEffect(() => {
    if (!open || !cursor) return;
    popRef.current?.querySelector<HTMLButtonElement>(`[data-day="${dayKey(cursor)}"]`)?.focus();
  }, [open, cursor]);

  const minDay = min ? min.slice(0, 10) : '';
  const maxDay = max ? max.slice(0, 10) : '';
  const dayDisabled = (k: string) => (!!minDay && k < minDay) || (!!maxDay && k > maxDay);

  const timeOf = (): TimeParts => selectedTime ?? { h: 0, mi: 0 };
  const pickDay = (p: DayParts) => {
    if (dayDisabled(dayKey(p))) return;
    if (mode === 'date') {
      if (commit(dayKey(p))) { setText(formatDay(p, fmt.dateFormat)); closePopover(); }
      return;
    }
    const next = `${dayKey(p)}T${timeKey(timeOf())}`;
    if (commit(next)) setText(valueToText(next, mode, fmt));
    setCursor(p);
  };
  const pickTime = (t: TimeParts) => {
    if (mode === 'time') {
      const next = timeKey(t);
      if (commit(next)) setText(formatClock(t, fmt.timeFormat));
      return;
    }
    const day = parseDayKey(lastSent.current ?? held) ?? cursor ?? today;
    if (!day) return;
    const next = `${dayKey(day)}T${timeKey(t)}`;
    if (commit(next)) setText(valueToText(next, mode, fmt));
  };

  const onGridKey = (e: ReactKeyboardEvent) => {
    if (!cursor) return;
    const moves: Record<string, () => DayParts> = {
      ArrowLeft: () => shiftDay(cursor, -1), ArrowRight: () => shiftDay(cursor, 1),
      ArrowUp: () => shiftDay(cursor, -7), ArrowDown: () => shiftDay(cursor, 7),
      PageUp: () => shiftMonth(cursor, -1), PageDown: () => shiftMonth(cursor, 1),
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    const next = move();
    setCursor(next);
    if (next.y !== view.y || next.m !== view.m) setView(next);
  };

  const onPopKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopover(); }
  };

  const onBoxKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (mode !== 'time' && e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); openPopover(); }
    if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    // Enter sends a short-but-valid text ('5/9/2026'). If that sent a new value,
    // keep the key from also submitting a form with the old one.
    if (e.key === 'Enter' && settle()) e.preventDefault();
  };

  // The month grid: leading blanks, then the days.
  const grid = useMemo(() => {
    const first = new Date(Date.UTC(view.y, view.m - 1, 1)).getUTCDay();
    const cells: (DayParts | null)[] = Array.from({ length: first }, () => null);
    for (let d = 1; d <= daysInMonth(view.y, view.m); d++) cells.push({ y: view.y, m: view.m, d });
    return cells;
  }, [view.y, view.m]);

  const twelve = fmt.timeFormat === '12-hour';
  const t = timeOf();
  const hourOptions = twelve ? Array.from({ length: 12 }, (_, i) => i + 1) : Array.from({ length: 24 }, (_, i) => i);
  const shownHour = twelve ? (t.h % 12 === 0 ? 12 : t.h % 12) : t.h;
  const isPm = t.h >= 12;
  const setHour = (hv: number) => pickTime({ h: twelve ? (hv % 12) + (isPm ? 12 : 0) : hv, mi: t.mi });
  const setMinute = (mv: number) => pickTime({ h: t.h, mi: mv });
  const setMeridiem = (pm: boolean) => pickTime({ h: (t.h % 12) + (pm ? 12 : 0), mi: t.mi });

  const describedBy = [props['aria-describedby'], error ? errorId : ''].filter(Boolean).join(' ') || undefined;
  const selCls = 'h-9 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 focus:outline-none focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 [@media(pointer:coarse)]:h-11';
  const smallBtn = 'h-8 min-w-8 rounded-lg px-2 text-sm text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-3 focus-visible:ring-brand-600/15 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11';

  const popover = open && createPortal(
    <div
      ref={popRef}
      id={popId}
      role="dialog"
      aria-label={mode === 'time' ? 'Choose a time' : mode === 'date' ? 'Choose a date' : 'Choose a date and time'}
      onKeyDown={onPopKey}
      style={{ position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0 }}
      className="z-[70] w-[18.5rem] rounded-xl border border-slate-200 bg-white p-3 shadow-xl [@media(pointer:coarse)]:w-[21.5rem]"
    >
      {mode !== 'time' && (
        <>
          <div className="mb-2 flex items-center justify-between">
            <button type="button" className={smallBtn} aria-label="Previous month" onClick={() => setView(shiftMonth(view, -1))}>‹</button>
            <span className="text-sm font-semibold text-slate-700" aria-live="polite">{MONTHS_SHORT[view.m - 1]} {view.y}</span>
            <button type="button" className={smallBtn} aria-label="Next month" onClick={() => setView(shiftMonth(view, 1))}>›</button>
          </div>
          <div role="group" aria-label={`${MONTHS_SHORT[view.m - 1]} ${view.y}`} onKeyDown={onGridKey} className="grid grid-cols-7 gap-0.5">
            {WEEKDAYS.map((w) => <span key={w} aria-hidden="true" className="pb-1 text-center text-[11px] font-semibold text-slate-400">{w}</span>)}
            {grid.map((c, i) => {
              if (!c) return <span key={`b${i}`} />;
              const k = dayKey(c);
              const isSel = !!selectedDay && k === dayKey(selectedDay);
              const isToday = !!today && k === dayKey(today);
              const isCursor = !!cursor && k === dayKey(cursor);
              const off = dayDisabled(k);
              return (
                <button
                  key={k}
                  type="button"
                  data-day={k}
                  tabIndex={isCursor ? 0 : -1}
                  // aria-disabled, not disabled: the arrow keys must still be able to
                  // land on a refused day (pickDay ignores it).
                  aria-disabled={off || undefined}
                  aria-pressed={isSel}
                  aria-current={isToday ? 'date' : undefined}
                  aria-label={formatDay(c, fmt.dateFormat)}
                  onClick={() => pickDay(c)}
                  className={cn(
                    'h-9 w-9 rounded-lg text-sm tabular-nums focus:outline-none focus-visible:ring-3 focus-visible:ring-brand-600/30',
                    '[@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11',
                    isSel ? 'bg-brand-600 font-semibold text-white hover:bg-brand-700' : 'text-slate-700 hover:bg-brand-50',
                    isToday && !isSel && 'ring-1 ring-brand-600/40',
                    off && 'cursor-not-allowed text-slate-300 hover:bg-transparent',
                  )}
                >
                  {c.d}
                </button>
              );
            })}
          </div>
        </>
      )}
      {mode !== 'date' && (
        <div className={cn('flex items-center gap-2', mode !== 'time' && 'mt-3 border-t border-slate-100 pt-3')}>
          <span className="text-xs font-semibold text-slate-500">Time</span>
          <select aria-label="Hour" className={selCls} value={shownHour} onChange={(e) => setHour(Number(e.target.value))}>
            {hourOptions.map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')}</option>)}
          </select>
          <span className="text-slate-400">:</span>
          <select aria-label="Minute" className={selCls} value={t.mi} onChange={(e) => setMinute(Number(e.target.value))}>
            {Array.from({ length: 60 }, (_, i) => i).map((mv) => <option key={mv} value={mv}>{String(mv).padStart(2, '0')}</option>)}
          </select>
          {twelve && (
            <select aria-label="AM or PM" className={selCls} value={isPm ? 'PM' : 'AM'} onChange={(e) => setMeridiem(e.target.value === 'PM')}>
              <option value="AM">AM</option>
              <option value="PM">PM</option>
            </select>
          )}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
        {mode !== 'time' ? (
          <button type="button" className={smallBtn} disabled={!today || dayDisabled(today ? dayKey(today) : '')} onClick={() => today && pickDay(today)}>Today</button>
        ) : <span />}
        <div className="flex gap-1">
          {!required && <button type="button" className={smallBtn} onClick={() => { if (commit('')) { setText(''); closePopover(); } }}>Clear</button>}
          <button type="button" className={cn(smallBtn, 'font-semibold text-brand-700')} onClick={() => closePopover()}>Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );

  return (
    <div className={cn('inline-flex flex-col', containerClassName)}>
      <div ref={anchorRef} className="relative w-full">
        <input
          ref={boxRef}
          type="text"
          inputMode={mode === 'time' ? 'numeric' : 'text'}
          autoComplete="off"
          id={id}
          value={text}
          disabled={disabled}
          required={required}
          autoFocus={autoFocus}
          title={title ?? pattern}
          placeholder={placeholder ?? pattern}
          aria-label={props['aria-label']}
          aria-labelledby={props['aria-labelledby']}
          aria-describedby={describedBy}
          aria-invalid={props['aria-invalid'] || !!error || undefined}
          aria-required={required || undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popId : undefined}
          data-value={value}
          data-min={min || undefined}
          data-max={max || undefined}
          data-testid={props['data-testid']}
          data-format={pattern}
          onChange={(e) => onType(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={onBlur}
          onKeyDown={onBoxKey}
          // The right padding is applied LAST: it keeps the text clear of the calendar
          // button whatever padding the caller's classes carry (px-3 would remove it).
          className={cn(BASE_BOX, 'border-slate-300 w-full', className, 'pr-10 [@media(pointer:coarse)]:pr-12', error && 'border-red-400 focus:border-red-400 focus:ring-red-500/20')}
        />
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          aria-label={mode === 'time' ? 'Open time picker' : 'Open calendar'}
          onClick={() => (open ? closePopover() : openPopover())}
          className={cn(
            'absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-lg text-slate-400 hover:text-brand-700',
            'disabled:cursor-not-allowed disabled:hover:text-slate-400 [@media(pointer:coarse)]:w-11',
          )}
        >
          {mode === 'time' ? (
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          ) : (
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
          )}
        </button>
      </div>
      {/* A form posts the VALUE, never the display text ("05/09/2026"). */}
      {name && <input type="hidden" name={name} value={value} disabled={disabled} />}
      {error && <p id={errorId} className="mt-1 text-[11px] font-medium text-red-600">{error}</p>}
      {popover}
    </div>
  );
}

/** A date box in the configured date format. Value 'yyyy-mm-dd'. */
export function DateInput(props: DateInputBaseProps) {
  return <DateTimeBox mode="date" {...props} />;
}

/** A date + time box in the configured formats. Value 'yyyy-mm-ddThh:mm' (wall clock). */
export function DateTimeInput(props: DateInputBaseProps) {
  return <DateTimeBox mode="datetime" {...props} />;
}

/** A time box in the configured 12 / 24-hour clock. Value 'hh:mm' (24-hour). */
export function TimeInput(props: DateInputBaseProps) {
  return <DateTimeBox mode="time" {...props} />;
}
