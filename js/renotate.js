// Re-notation (Lavignac Part Two, p. 77): the teacher names only the denominator of the time signature and the
// student writes the dictation in it, so the same music may be written 2/4, 2/8, 2/2 … The score is rewritten
// with every value multiplied by the same power of two; the sound does not change (the tempo is per beat).

/** The denominators the book's 24 meters use (p. 77): simple meters (2, 3, 4 beats) over 1, 2, 4, 8; compound
 * meters (6, 9, 12) over 2, 4, 8, 16. Section VI's unusual meters (5/4, 7/4, the simple 9/4, 15/8, 21/8, 27/8)
 * are written only as printed (user, 2026-12-10): none. */
export function denominatorsFor(time, simple = false) {
  const [num] = parseTime(time);
  if (simple || ![2, 3, 4, 6, 9, 12].includes(num)) return [];
  return num % 3 === 0 && num > 3 ? [2, 4, 8, 16] : [1, 2, 4, 8];
}

/** "2/4" -> [2, 4]; "C" -> [4, 4]; "C|" -> [2, 2]. */
export function parseTime(time) {
  if (time === "C") return [4, 4];
  if (time === "C|") return [2, 2];
  const [n, d] = time.split("/").map(Number);
  return [n, d];
}

/** Quarter notes in one beat of a meter: simple meters beat the denominator's value, compound meters three of them
 * (simple: true for a meter the book counts in simple beats although its numerator is a multiple of 3: 9/4 = 4+3+2). */
export function quartersPerBeat(num, den, simple = false) {
  return (!simple && num % 3 === 0 && num > 3 ? 3 : 1) * 4 / den;
}

const TYPES = ["maxima", "long", "breve", "whole", "half", "quarter", "eighth", "16th", "32nd", "64th", "128th", "256th"];
const BEAMS = { eighth: 1, "16th": 2, "32nd": 3, "64th": 4, "128th": 5, "256th": 6 };

/** Rewrite MusicXML text in another denominator. factor = new denominator / old one (a power of two). The time
 * signature is written as numbers (no C symbol); beams are worked out again: notes of an eighth or shorter are
 * beamed together within a beat (within the bar in simple meters over 8 or 16, as the book beams its 2/4
 * eighths within the bar), a rest breaking the group. */
export function renotateXml(xmlText, factor) {
  if (factor === 1) return xmlText;
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const shift = Math.round(Math.log2(factor));
  if (factor >= 1) for (const el of doc.querySelectorAll("divisions")) el.textContent = +el.textContent * factor;
  else for (const el of doc.querySelectorAll("duration")) el.textContent = Math.round(+el.textContent / factor);
  for (const el of doc.querySelectorAll("type, normal-type")) {
    const i = TYPES.indexOf(el.textContent.trim());
    if (i >= 0) el.textContent = TYPES[Math.min(TYPES.length - 1, Math.max(0, i + shift))];
  }
  let num = 4, den = 4, div = 1;
  for (const m of doc.querySelectorAll("measure")) {
    const time = m.querySelector("attributes time");
    if (time) {
      time.removeAttribute("symbol");
      num = +time.querySelector("beats").textContent;
      const bt = time.querySelector("beat-type");
      den = +bt.textContent * factor;
      bt.textContent = den;
    }
    const d = m.querySelector("attributes divisions");
    if (d) div = +d.textContent;
    rebeam(doc, m, num, den, div);
  }
  return new XMLSerializer().serializeToString(doc);
}

function rebeam(doc, measure, num, den, div) {
  const compound = num % 3 === 0 && num > 3;
  const unit = 4 / den * div; // divisions per denominator value
  const span = compound ? 3 * unit : den >= 8 ? num * unit : unit;
  const groups = [];
  let cur = null, pos = 0, curGroup = -1;
  for (const b of [...measure.querySelectorAll("beam")]) b.remove(); // (a chord's other heads share the stem)
  for (const n of measure.querySelectorAll("note")) {
    if (n.querySelector("chord")) continue;
    const dur = +(n.querySelector("duration")?.textContent || 0);
    const type = n.querySelector("type")?.textContent.trim();
    const g = Math.floor(pos / span + 1e-9);
    // a tuplet is beamed on its own (as melody.set_beams does); its notes stay together across a beat
    const tup = n.querySelector("notations tuplet")?.getAttribute("type");
    const inTuplet = !!n.querySelector("time-modification");
    if (n.querySelector("rest") || !BEAMS[type]) cur = null;
    else {
      if (!cur || tup === "start" || (g !== curGroup && !(inTuplet && tup !== "start"))) groups.push((cur = []));
      cur.push({ n, levels: BEAMS[type] });
      curGroup = g;
    }
    if (tup === "stop") cur = null;
    pos += dur;
  }
  for (const grp of groups) {
    if (grp.length < 2) continue;
    const maxLevel = Math.max(...grp.map((x) => x.levels));
    for (let lv = 1; lv <= maxLevel; lv++) {
      grp.forEach((x, i) => {
        if (x.levels < lv) return;
        const prev = i > 0 && grp[i - 1].levels >= lv, next = i < grp.length - 1 && grp[i + 1].levels >= lv;
        const val = prev && next ? "continue" : prev ? "end" : next ? "begin" : i > 0 ? "backward hook" : "forward hook";
        const b = doc.createElement("beam");
        b.setAttribute("number", lv);
        b.textContent = val;
        // <beam> comes after <stem> (and before notations) in a MusicXML note
        const before = x.n.querySelector("notations, lyric, play");
        x.n.insertBefore(b, before);
      });
    }
  }
}
