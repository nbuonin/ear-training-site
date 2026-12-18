// Playback engine: reads notes from an OSMD-parsed score, expands a playback pattern into timed note
// events, and plays them with Tone.js. No page code here, so it can be tested on its own.

/** Notes of the first staff, in score order: {measure, start, dur (quarter notes), midis, tiedIn}.
 * `measure` is the bar's place in the score (1, 2 …; a pickup bar is 1). Chords come back as several
 * midis; rests are skipped (`start` keeps their time). A tied note sounds once: its first note carries the
 * whole tied length; each later note of the tie comes back with `tiedIn: true` and the length left from it,
 * and is played only when a played passage starts on it (a fragment that begins with a tied-in note). */
export function extractNotes(osmd) {
  const events = [];
  osmd.Sheet.SourceMeasures.forEach((m, mi) => {
    const mStart = m.AbsoluteTimestamp.RealValue * 4;
    for (const c of m.VerticalSourceStaffEntryContainers) {
      const se = c.StaffEntries[0];
      if (!se) continue;
      for (const ve of se.VoiceEntries) {
        const notes = ve.Notes.filter((n) => !n.isRest());
        if (!notes.length) continue;
        const n0 = notes[0], tie = n0.NoteTie, tied = tie ? (tie.Notes || tie.notes) : null;
        const k = tied ? tied.indexOf(n0) : 0;
        const dur = tied && k >= 0 ? tied.slice(k).reduce((s, x) => s + x.Length.RealValue * 4, 0) : n0.Length.RealValue * 4;
        events.push({ measure: mi + 1, start: mStart + c.Timestamp.RealValue * 4, dur,
                      midis: notes.map((n) => n.halfTone + 12), tiedIn: !!tied && k > 0 });
      }
    }
  });
  return events;
}

/** Start of each bar in quarter notes from the start of the score: [bar 1, bar 2, …, the end]. */
export function measureStarts(osmd) {
  const ms = osmd.Sheet.SourceMeasures;
  const out = ms.map((m) => m.AbsoluteTimestamp.RealValue * 4);
  const last = ms[ms.length - 1];
  out.push(last.AbsoluteTimestamp.RealValue * 4 + last.Duration.RealValue * 4);
  return out;
}

/** Fragment start positions of an exercise of fixed fragments ({bar, at}: at = quarters into the bar):
 * every `fragmentBars` bars from `firstBar`, n fragments. */
export function fixedStarts(firstBar, fragmentBars, n) {
  return Array.from({ length: n }, (_, i) => ({ bar: firstBar + i * fragmentBars, at: 0 }));
}

const range = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
const frag = (a, b = a, extra = {}) => ({ kind: "frags", from: a, to: b, ...extra });
const times = (k, x) => Array.from({ length: k }, () => x);

/** Playback patterns as rules: each expands to steps for an exercise of n fragments, so the student
 * never has to know n. `min`: fewest fragments for which the pattern makes sense. `book`: a book's own way
 * of giving its dictations, offered only where that book part asks for it (settings.pattern).
 * A step's `rest: "own"` makes the silence after it as long as the passage itself (p. 78).
 * steps(n, opts): opts.alone = how many times a fragment is heard alone (Part Three's help, p. 186: "repeating
 * the fragments alone two, three or even four times"); patterns without single fragments ignore it. */
export const PATTERNS = {
  "book-lavignac": { label: "As the book directs: each fragment, joined to the next, then the whole", min: 2, book: true,
    steps: (n) => [frag(1), ...range(1, n - 1).map((i) => frag(i, i + 1)), frag(n), frag(1, n)] },
  // Lavignac Part Two (p. 78): the whole first; each fragment alone, a silence as long as the fragment, alone
  // again, then (after a much longer silence: the writing pause) joined to the next; the whole at the end
  "book-lavignac-rhythm": { label: "As the book directs: the whole; each fragment twice, then joined to the next; the whole", min: 2, book: true,
    steps: (n) => [frag(1, n), ...range(1, n).flatMap((i) => [frag(i, i, { rest: "own" }), frag(i),
      ...(i < n ? [frag(i, i + 1)] : [])]), frag(1, n)] },
  // Lavignac Part Three (p. 183): the whole; each fragment three times: joined to the one before, alone, joined to
  // the next (the first and the last: twice alone); the whole again
  "book-lavignac-melodic": { label: "As the book directs: the whole; each fragment joined to the one before, alone, joined to the next; the whole", min: 2, book: true,
    steps: (n, { alone = 1 } = {}) => [frag(1, n), ...times(Math.max(2, alone), frag(1)),
      ...range(2, n).flatMap((i) => [frag(i - 1, i), ...times(i === n ? Math.max(2, alone) : alone, frag(i))]), frag(1, n)] },
  "each-twice": { label: "Each fragment twice, then the whole", min: 2,
    steps: (n) => [...range(1, n).flatMap((i) => [frag(i), frag(i)]), frag(1, n)] },
  cumulative: { label: "Building up: first fragment, first two, first three … the whole", min: 2,
    steps: (n) => range(1, n).map((i) => frag(1, i)) },
  "whole-3": { label: "The whole exercise, three times", min: 1, steps: (n) => [frag(1, n), frag(1, n), frag(1, n)] },
  "whole-2": { label: "The whole exercise, twice", min: 1, steps: (n) => [frag(1, n), frag(1, n)] },
  "whole-1": { label: "The whole exercise, once", min: 1, steps: (n) => [frag(1, n)] },
};

function stepLabel(s, n) {
  if (s.kind === "chord") return "tonic chord";
  if (s.kind === "reference") return "the A";
  if (s.kind === "bars") return s.label;
  if (s.from === 1 && s.to === n && n > 1) return "the whole";
  return s.from === s.to ? `fragment ${s.from}` : `fragments ${s.from}–${s.to}`;
}

/** Steps for a pattern: [{kind:'chord'}?, {kind:'span', from, to, label}...], from/to as {bar, at}.
 * starts: each fragment's start position; end: where the exercise ends (default: the bar after the last
 * fragment's start bar). Without `starts`, fixed fragments: fragmentBars bars each from firstBar, n of them.
 * A fragment runs from its start to the next one's (its closing rests included). */
export function patternSteps(name, { firstBar = 1, fragmentBars, n, starts, end, tonicChord, reference, alone }) {
  starts ??= fixedStarts(firstBar, fragmentBars, n);
  end ??= { bar: starts[starts.length - 1].bar + (fragmentBars || 1), at: 0 };
  const count = starts.length;
  const steps = PATTERNS[name].steps(count, { alone }).map((s) => ({
    kind: "span", from: starts[s.from - 1], to: s.to < count ? starts[s.to] : end, label: stepLabel(s, count),
    ...(s.rest ? { rest: s.rest } : {}),
  }));
  // p. 183: "the A of the tuning fork" is all the student is given before the dictation
  return [...(reference ? [{ kind: "reference", label: "the A (tuning fork)" }] : []),
          ...(tonicChord ? [{ kind: "chord", label: "tonic chord" }] : []), ...steps];
}

/** Timed events (seconds) for a list of steps.
 * opts: bpm, pause (s of silence after each step), barQuarters, measureStarts (for 'span' steps: see
 * measureStarts()), tonicMidi, mode, variant (which of the printed alternatives to play where a chord stands
 * for alternatives), alternatives (bool), beatQuarters (a click on every beat of the played passages, louder on the
 * first beat of a bar: Part Three's "beating time", p. 186; null: none).
 * A passage starts with its first note (a leading rest is skipped) and lasts to its end (closing rests
 * included). Ties across its edges: a note tied into the passage is played from the passage's start (only
 * when the passage starts on it), and a note tied out of it is cut at the passage's end. */
export function buildSchedule(notes, steps, opts) {
  const q = 60 / opts.bpm, events = [], marks = [];
  let t = 0;
  for (const step of steps) {
    if (step.kind === "notes") { // a short melody outside the score (the p. 16 interval preparation)
      marks.push({ time: t, label: step.label });
      for (const m of step.midis) { events.push({ time: t, dur: step.beats * q, midis: [m], measure: null }); t += step.beats * q; }
      t += opts.pause;
      continue;
    }
    if (step.kind === "reference") { // A4, for as long as a tuning fork is heard, whatever the tempo
      marks.push({ time: t, label: step.label });
      events.push({ time: t, dur: 2, midis: [69], measure: null });
      t += 2 + opts.pause;
      continue;
    }
    if (step.kind === "chord") {
      const third = opts.mode === "minor" ? 3 : 4, r = opts.tonicMidi;
      marks.push({ time: t, label: step.label });
      events.push({ time: t, dur: 2 * q, midis: [r, r + third, r + 7], measure: null });
      t += 2 * q + opts.pause;
      continue;
    }
    let seg, end;
    if (step.kind === "span") {
      const at = (p) => opts.measureStarts[p.bar - 1] + p.at;
      const from = at(step.from), to = at(step.to), eps = 1e-6;
      seg = notes.filter((n) => n.start >= from - eps && n.start < to - eps);
      end = to;
    } else {
      seg = notes.filter((n) => n.measure >= step.first && n.measure <= step.last);
      if (seg.length) {
        const barStart = seg[0].start - ((seg[0].start % opts.barQuarters) || 0);
        end = barStart + (step.last - step.first + 1) * opts.barQuarters;
      }
    }
    seg = seg.filter((n, i) => i === 0 || !n.tiedIn); // a tied-in note sounds only where the passage starts on it
    if (!seg.length) continue;
    const t0 = seg[0].start;
    marks.push({ time: t, label: step.label });
    for (const n of seg) {
      const midis = opts.alternatives && n.midis.length > 1 ? [n.midis[Math.min(opts.variant, n.midis.length - 1)]] : n.midis;
      events.push({ time: t + (n.start - t0) * q, dur: Math.min(n.dur, end - n.start) * q, midis, measure: n.measure, start: n.start });
    }
    if (opts.beatQuarters && opts.measureStarts) {
      const ms = opts.measureStarts, eps = 1e-6;
      for (let b = 0; b < ms.length - 1; b++) {
        for (let p = ms[b]; p < ms[b + 1] - eps; p += opts.beatQuarters) {
          if (p >= t0 - eps && p < end - eps) events.push({ time: t + (p - t0) * q, click: true, accent: p === ms[b], measure: null });
        }
      }
    }
    t += (end - t0) * q + (step.rest === "own" ? (end - t0) * q : opts.pause);
  }
  return { events, steps: marks, total: t };
}

export function midiToNote(m) {
  return ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][m % 12] + (Math.floor(m / 12) - 1);
}

/** Sampled piano (Salamander Grand, one sample every minor third; Tone.js fills the notes between). */
export function makePiano(Tone, baseUrl = "audio/salamander/") {
  const urls = {};
  for (const o of [1, 2, 3, 4, 5, 6]) for (const n of ["C", "D#", "F#", "A"]) urls[n + o] = n.replace("#", "s") + o + ".mp3";
  Object.assign(urls, { A0: "A0.mp3", C7: "C7.mp3" });
  // a short release: the damper falls as the key comes up, so where a note ends (and a rest begins) is clear;
  // a long release rings on into the next note or rest, like a held pedal (p. 77 note 1)
  return new Tone.Sampler({ urls, baseUrl, release: 0.08 });
}

let click;
/** A short dry tick for the beat clicks. */
function clicker(Tone) {
  return (click ??= new Tone.Synth({ oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.01 },
                                     volume: -10 }).toDestination());
}

/** Play a schedule on the Tone transport; callbacks fire in time with the audio. Returns stop(). */
export function play(Tone, instrument, schedule, { onEvent, onStep, onEnd } = {}) {
  const tr = Tone.getTransport(), draw = Tone.getDraw(), lead = 0.1;
  tr.stop(); tr.cancel(); tr.position = 0;
  for (const ev of schedule.events) {
    tr.schedule((time) => {
      if (ev.click) { clicker(Tone).triggerAttackRelease(ev.accent ? "C7" : "G6", 0.03, time, ev.accent ? 0.9 : 0.5); return; }
      instrument.triggerAttackRelease(ev.midis.map(midiToNote), ev.dur * 0.95, time);
      if (onEvent) draw.schedule(() => onEvent(ev), time);
    }, ev.time + lead);
  }
  for (const s of schedule.steps) tr.schedule((time) => onStep && draw.schedule(() => onStep(s), time), s.time + lead);
  tr.schedule((time) => onEnd && draw.schedule(onEnd, time), schedule.total + lead);
  tr.start();
  return () => { tr.stop(); tr.cancel(); instrument.releaseAll?.(); };
}
