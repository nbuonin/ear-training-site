// Transposition by interval (letter steps + semitones), so every note keeps a correct spelling:
// A minor's G♯ becomes D♯ in E minor and F𝄪 in G♯ minor, never an enharmonic guess.

const LETTERS = "CDEFGAB";
const NATURAL = [0, 2, 4, 5, 7, 9, 11];
const mod = (a, n) => ((a % n) + n) % n;

/** Keys offered for transposition (at most 6 accidentals). */
export const KEYS = {
  major: ["C", "G", "D", "A", "E", "B", "F#", "F", "Bb", "Eb", "Ab", "Db"],
  minor: ["A", "E", "B", "F#", "C#", "G#", "D", "G", "C", "F", "Bb", "Eb"],
};

export function parseTonic(t) {
  return { step: t[0], alter: (t.match(/#/g) || []).length - (t.slice(1).match(/b/g) || []).length };
}

export function parsePitch(name) {
  const m = name.match(/^([A-G])(##|#|bb|b)?(-?\d)$/);
  if (!m) throw new Error(`bad pitch ${name}`);
  return { step: m[1], alter: { undefined: 0, "#": 1, "##": 2, b: -1, bb: -2 }[m[2]], octave: +m[3] };
}

const ACC = { "-2": "𝄫", "-1": "♭", 0: "", 1: "♯", 2: "𝄪" };
export const pretty = (p) => p.step + ACC[p.alter] + (p.octave ?? "");
export const prettyTonic = (t) => pretty({ ...parseTonic(t), octave: undefined });
export const keyName = (k) => `${prettyTonic(k.tonic)} ${k.mode}`;

const semitone = (step, octave) => 12 * (octave + 1) + NATURAL[LETTERS.indexOf(step)];
export const midiOf = (p) => semitone(p.step, p.octave) + p.alter;

/** Signed interval from one tonic to another, choosing the direction that moves least (≤ a tritone). */
export function intervalBetween(from, to) {
  const a = parseTonic(from), b = parseTonic(to);
  const ia = LETTERS.indexOf(a.step), ib = LETTERS.indexOf(b.step);
  let steps = mod(ib - ia, 7);
  // the size up to the letter `steps` above (not reduced mod 12: Gb -> F# is an augmented 7th up, 12
  // semitones, so its way down is a diminished 2nd, 0 semitones; a chromatic semitone D -> Db is -1)
  let semis = NATURAL[ib] + (ib < ia ? 12 : 0) - NATURAL[ia] + b.alter - a.alter;
  // down instead of up
  if (semis > 6 && steps > 0) { semis -= 12; steps -= 7; }
  return { steps, semis };
}

/** Like intervalBetween, but goes up or down an octave further when that keeps the music (lowest note lo,
 * highest hi, as MIDI numbers) closer to the range [min, max] it was written in (default B3–G5). */
export function chooseInterval(from, to, lo, hi, [min, max] = [59, 79]) {
  const iv = intervalBetween(from, to);
  const options = [iv, { steps: iv.steps + 7, semis: iv.semis + 12 }, { steps: iv.steps - 7, semis: iv.semis - 12 }];
  const cost = (o) => Math.max(0, min - (lo + o.semis)) + Math.max(0, hi + o.semis - max);
  return options.reduce((best, o) => (cost(o) < cost(best) || (cost(o) === cost(best) && Math.abs(o.semis) < Math.abs(best.semis)) ? o : best));
}

/** Lowest and highest MIDI note of a MusicXML file (optionally only bars first..last). */
export function xmlRange(xmlText, bars) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  let lo = Infinity, hi = -Infinity;
  for (const m of doc.querySelectorAll("measure")) {
    const n = +m.getAttribute("number");
    if (bars && (n < bars[0] || n > bars[1])) continue;
    for (const p of m.querySelectorAll("pitch")) {
      const get = (t) => p.querySelector(t)?.textContent;
      const v = midiOf({ step: get("step"), alter: +(get("alter") || 0), octave: +get("octave") });
      lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
  }
  return [lo, hi];
}

export function transposePitch(p, iv) {
  const d = p.octave * 7 + LETTERS.indexOf(p.step) + iv.steps;
  const step = LETTERS[mod(d, 7)], octave = Math.floor(d / 7);
  const alter = p.alter + iv.semis - (semitone(step, octave) - semitone(p.step, p.octave));
  return { step, alter, octave };
}

/** Key signature (fifths) of a key: C major 0, G major 1, A minor 0, C minor -3 … */
export function fifthsOf(tonic, mode) {
  const t = parseTonic(tonic);
  const base = { F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5 }[t.step] + 7 * t.alter;
  return mode === "minor" ? base - 3 : base;
}

/** Tidy a MusicXML file for display (titles and credits are shown by the page, not the score) and,
 * if `iv` is given, transpose it to `key` ({tonic, mode}). Returns the new XML text. */
export function prepareXml(xmlText, iv, key) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  for (const el of [...doc.querySelectorAll("work, credit, movement-title")]) el.remove();
  if (iv && (iv.steps || iv.semis)) {
    for (const pitch of doc.querySelectorAll("pitch")) {
      const get = (t) => pitch.querySelector(t)?.textContent;
      const p = transposePitch({ step: get("step"), alter: +(get("alter") || 0), octave: +get("octave") }, iv);
      pitch.querySelector("step").textContent = p.step;
      pitch.querySelector("octave").textContent = p.octave;
      let alter = pitch.querySelector("alter");
      if (p.alter) {
        if (!alter) { alter = doc.createElement("alter"); pitch.insertBefore(alter, pitch.querySelector("octave")); }
        alter.textContent = p.alter;
      } else if (alter) alter.remove();
    }
    // printed accidentals belonged to the old key; let the renderer work them out from the new key. Courtesy signs
    // (the letter was altered differently in another octave) stay, respelled: the renderer would not add them.
    const SIGN = { "-2": "flat-flat", "-1": "flat", 0: "natural", 1: "sharp", 2: "double-sharp" };
    for (const el of [...doc.querySelectorAll("accidental")]) {
      if (el.getAttribute("cautionary") !== "yes") { el.remove(); continue; }
      el.textContent = SIGN[+(el.closest("note").querySelector("alter")?.textContent || 0)];
    }
    // every signature moves by the same number of fifths: a key change inside the dictation (Part Four) stays one
    const keys = [...doc.querySelectorAll("key")];
    const shift = keys.length ? fifthsOf(key.tonic, key.mode) - +keys[0].querySelector("fifths").textContent : 0;
    for (const k of keys) {
      const f = k.querySelector("fifths");
      f.textContent = +f.textContent + shift;
    }
  }
  return new XMLSerializer().serializeToString(doc);
}

/** Tonic note near middle C (G3–F♯4), for the tonic chord. */
export function tonicMidi(tonic) {
  const t = parseTonic(tonic);
  const pc = mod(NATURAL[LETTERS.indexOf(t.step)] + t.alter, 12);
  return 60 + mod(pc + 5, 12) - 5;
}
