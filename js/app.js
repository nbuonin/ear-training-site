// The site: routes like #/<book>/<node>/<node>… onto any book's contents tree (books/<id>/book.json).
import { PATTERNS, patternSteps, extractNotes, measureStarts, fixedStarts, buildSchedule, makePiano, play } from "./engine.js";
import { KEYS, chooseInterval, xmlRange, prepareXml, keyName, prettyTonic, parsePitch, transposePitch, pretty,
         tonicMidi, midiOf, parseTonic } from "./transpose.js";
import { denominatorsFor, parseTime, quartersPerBeat, renotateXml } from "./renotate.js";
import { withSubBars } from "./subbars.js";

const app = document.getElementById("app");
const main = { replaceChildren: (...nodes) => app.replaceChildren(...nodes.flat().filter((x) => x != null && x !== false)),
               querySelectorAll: (q) => app.querySelectorAll(q) };
const books = {};
const xmlCache = {};
let cleanup = [];

// ------------------------------------------------------------------ storage
const store = {
  get(k, d) { try { const v = localStorage.getItem("et:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("et:" + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const prefs = Object.assign({ sound: "piano", keyChoice: "book", picked: {} }, store.get("prefs", {}));
if (!["piano", "synth"].includes(prefs.sound)) prefs.sound = "piano"; // a sound the site no longer offers
const savePrefs = () => store.set("prefs", prefs);
const doneKey = (bookId, path) => `done:${bookId}/${path.join("/")}`;
const isDone = (bookId, path) => store.get(doneKey(bookId, path), false);

// ------------------------------------------------------------------ helpers
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const href = (book, path) => "#/" + [book.id, ...path].map(encodeURIComponent).join("/");
const QUALITY = { P: "perfect", M: "major", m: "minor", A: "augmented", d: "diminished", AA: "doubly augmented", dd: "doubly diminished" };
const ORDINAL = (n) => n + (n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th");
const intervalName = (a) => { const m = a.match(/^(AA|dd|[PMmAd])(\d+)$/); return m ? `${QUALITY[m[1]]} ${m[2] === "8" ? "octave" : m[2] === "1" ? "unison" : ORDINAL(+m[2])}` : a; };

async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); }
async function getBook(id) { return (books[id] ??= getJSON(`books/${id}/book.json`)); }
async function getXml(book, file) { const u = `books/${book.id}/${file}`; return (xmlCache[u] ??= fetch(u).then((r) => r.text())); }

function exercisesUnder(node, path, out = []) {
  if (node.kind === "exercise") out.push(path);
  for (const c of node.children || []) exercisesUnder(c, [...path, c.id], out);
  return out;
}
function progress(book, node, path) {
  const all = exercisesUnder(node, path);
  if (!all.length) return null;
  const done = all.filter((p) => isDone(book.id, p)).length;
  return h("span", { class: "progress" + (done === all.length ? " complete" : "") }, `${done}/${all.length}`);
}

// ------------------------------------------------------------------ audio
let piano, synth;
async function instrument() {
  await Tone.start(); // allowed only after a user gesture (the click that called us)
  if (prefs.sound === "synth") {
    return (synth ??= new Tone.PolySynth(Tone.Synth, { envelope: { attack: 0.01, release: 0.08 } }).toDestination());
  }
  piano ??= makePiano(Tone).toDestination();
  await Tone.loaded();
  return piano;
}
let stopCurrent = null;
function stopAudio() { stopCurrent?.(); stopCurrent = null; }

// ------------------------------------------------------------------ keys (transposition)
/** Key control: book key, a chosen key, or random. onChange(key) is called with {tonic, mode}. `exclude`: tonics
 * this exercise cannot be written in without triple sharps or flats (enharmonic passages, book.json excludeKeys). */
function keyControl(bookKey, onChange, exclude = [], hideKey = false, extra = null) {
  const mode = bookKey.mode;
  const usual = KEYS[mode].filter((t) => !exclude.includes(t));
  // extra: the key the book suggests ("Plus facile en LA♭"), offered here even if it is not one of the usual keys
  const offered = extra && !usual.includes(extra) ? [...usual, extra] : usual;
  const sel = h("select", { "aria-label": "Key" },
    h("option", { value: "book" }, hideKey ? "Book key" : `Book key (${keyName(bookKey)})`),
    h("option", { value: "random" }, "Random key"),
    // hideKey (Part Three): name only the key note, so the menu does not give the mode away
    h("optgroup", { label: hideKey ? "Choose a key note" : "Choose a key" },
      offered.map((t) => h("option", { value: "key:" + t }, hideKey ? prettyTonic(t) : `${prettyTonic(t)} ${mode}`))));
  const reroll = h("button", { type: "button", class: "small", title: "Pick another random key" }, "🎲 New key");
  let key;
  const pickRandom = () => {
    const pool = usual.filter((t) => t !== key?.tonic && t !== bookKey.tonic); // never the book key or a repeat
    return { tonic: pool[Math.floor(Math.random() * pool.length)], mode };
  };
  const apply = (choice, reroll_) => {
    if (choice === "book") key = bookKey;
    else if (choice === "random") key = reroll_ || !key || key === bookKey ? pickRandom() : key;
    else key = { tonic: choice.slice(4), mode };
    reroll.hidden = choice !== "random";
    onChange(key);
  };
  let initial = prefs.keyChoice === "pick" ? (prefs.picked[mode] ? "key:" + prefs.picked[mode] : "book") : prefs.keyChoice;
  if (initial !== "book" && initial !== "random" && !offered.includes(initial.slice(4))) initial = "book";
  sel.value = initial;
  sel.onchange = () => {
    const v = sel.value;
    prefs.keyChoice = v.startsWith("key:") ? "pick" : v;
    if (v.startsWith("key:")) prefs.picked[mode] = v.slice(4);
    savePrefs();
    apply(v, true);
  };
  reroll.onclick = () => apply("random", true);
  return { el: h("span", { class: "key-control" }, sel, " ", reroll), start: () => apply(sel.value, true) };
}

/** The key a version printed in its own key (Part Four, Series I: the other mode) sounds in once the score moves by
 * `iv`: its tonic moved, respelled to the usual keys of its mode when needed (D♭ major's minor is C♯ minor). */
function versionKey(key, iv) {
  if (!iv) return key;
  const t = transposePitch({ ...parseTonic(key.tonic), octave: 4 }, iv);
  const name = t.step + (t.alter > 0 ? "#".repeat(t.alter) : "b".repeat(-t.alter));
  if (KEYS[key.mode].includes(name) || Math.abs(t.alter) > 2) return { tonic: name, mode: key.mode };
  const midi = midiOf({ ...t, octave: 4 }) % 12;
  const same = KEYS[key.mode].find((k) => midiOf({ ...parseTonic(k), octave: 4 }) % 12 === midi);
  return { tonic: same || name, mode: key.mode };
}

/** Interval from the book's key to `key`, in the direction that keeps the notes (range [lo, hi]) in register:
 * within `limits` (pitch names; default B3-G5, Part One's range; Part Three: B♭3-A5) if it can. */
function transposition(bookKey, key, [lo, hi] = [60, 72], limits) {
  const lim = limits && limits.map((n) => midiOf(parsePitch(n)));
  return key.tonic === bookKey.tonic ? null : chooseInterval(bookKey.tonic, key.tonic, lo, hi, ...(lim ? [lim] : []));
}

/** Part Three's helps for weaker students (p. 186), kept while the site is open (not saved: the book says to use
 * them rarely): tell the key, the mode, the meter; fragments alone more often; a click on every beat. */
const helps = { key: false, mode: false, meter: false, alone: 1, beat: false };

// ------------------------------------------------------------------ score
function makeOsmd(div) {
  const osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay(div, {
    autoResize: true, backend: "svg", drawingParameters: "compact", drawTitle: false, drawSubtitle: false, drawComposer: false, drawCredits: false,
    drawPartNames: false, drawMeasureNumbers: false, followCursor: false,
  });
  // every tuplet shows its number: by default only the first two alike in a row do
  osmd.EngravingRules.TupletNumberLimitConsecutiveRepetitions = false;
  return withSubBars(osmd);
}

function playbackSettings(s) {
  // Part Two gives its tempo per beat (p. 79: about 80 to the quarter or the dotted quarter), kept apart from the
  // quarter-note tempo of the intonation dictations
  const tk = s.tempoPerBeat ? "beatTempo" : "tempo";
  const tempo = h("input", { type: "range", min: 30, max: s.tempoPerBeat ? 160 : 140, value: prefs[tk] ?? s.tempo ?? 60 });
  const pause = h("input", { type: "range", min: 0, max: 15, step: 0.5, value: prefs.pause ?? s.pause ?? 3 });
  const tv = h("output", {}, tempo.value), pv = h("output", {}, pause.value);
  tempo.oninput = () => { tv.textContent = tempo.value; prefs[tk] = +tempo.value; savePrefs(); };
  pause.oninput = () => { pv.textContent = pause.value; prefs.pause = +pause.value; savePrefs(); };
  const sound = h("select", { "aria-label": "Sound" }, h("option", { value: "piano" }, "Piano"), h("option", { value: "synth" }, "Simple synth"));
  sound.value = prefs.sound;
  sound.onchange = () => { prefs.sound = sound.value; savePrefs(); };
  const el = [
    h("label", {}, "Tempo ", tempo, " ", tv, s.tempoPerBeat ? " beats/min" : " ♩/min"),
    h("label", {}, "Writing pause ", pause, " ", pv, " s"),
    h("label", {}, "Sound ", sound),
  ];
  return { el, get: () => ({ bpm: +tempo.value, pause: +pause.value }) };
}

/** Render music examples embedded in text (figure.music-example) with a play button each. */
function renderExamples(book, root) {
  for (const fig of root.querySelectorAll("figure.music-example")) {
    const div = fig.querySelector(".score");
    const osmd = makeOsmd(div);
    let notes = [];
    getXml(book, fig.dataset.file).then(async (xml) => { await osmd.load(prepareXml(xml)); osmd.render(); notes = extractNotes(osmd); });
    const btn = h("button", { type: "button", class: "small play-example" }, "▶ Play");
    btn.onclick = async () => {
      stopAudio();
      const inst = await instrument();
      const bars = osmd.Sheet.SourceMeasures.length, bq = osmd.Sheet.SourceMeasures[0].Duration.RealValue * 4;
      const sched = buildSchedule(notes, [{ kind: "bars", first: 1, last: bars, label: "" }],
        { bpm: prefs.tempo ?? 60, pause: 0, barQuarters: bq });
      stopCurrent = play(Tone, inst, sched, {});
    };
    fig.insertBefore(btn, fig.querySelector("figcaption"));
  }
}

// ------------------------------------------------------------------ views
function breadcrumb(book, trail, short = false) {
  const items = [h("a", { href: "#/" }, "Books"), h("a", { href: href(book, []) }, book.title)];
  // short: Part Two's exercise pages name a group without its meter (the student must find it, p. 77)
  trail.slice(0, -1).forEach((n, i) => items.push(h("a", { href: href(book, trail.slice(0, i + 1).map((x) => x.id)) }, (short && n.short) || n.title)));
  return h("nav", { class: "breadcrumb", "aria-label": "Breadcrumb" }, items.flatMap((x, i) => (i ? [" › ", x] : [x])));
}

function siblingsNav(book, trail) {
  const parent = trail.length > 1 ? trail.at(-2) : book, me = trail.at(-1);
  const sibs = parent.children || [], i = sibs.indexOf(me);
  const base = trail.slice(0, -1).map((x) => x.id);
  return h("nav", { class: "siblings" },
    i > 0 ? h("a", { href: href(book, [...base, sibs[i - 1].id]) }, "← ", sibs[i - 1].title) : h("span"),
    i < sibs.length - 1 ? h("a", { href: href(book, [...base, sibs[i + 1].id]) }, sibs[i + 1].title, " →") : h("span"));
}

const pageRef = (n) => (n.page ? h("span", { class: "page-badge" }, `book p. ${n.page}`) : null);

async function homeView() {
  const list = await getJSON("books/index.json");
  main.replaceChildren(
    h("h1", {}, "Dictation books"),
    h("p", { class: "lead" }, "Classic ear-training books, playable: hear each exercise the way a teacher would give it, write it down, then check the answer."),
    h("ul", { class: "cards" }, list.map((b) => h("li", {}, h("a", { href: `#/${b.id}` },
      h("strong", {}, b.title), h("span", { class: "meta" }, `${b.author}, ${b.year}`),
      b.original_title ? h("em", { class: "meta" }, b.original_title) : null)))));
}

function tree(book, node, path) {
  const kids = (node.children || []).filter((c) => c.kind !== "exercise");
  if (!kids.length) return null;
  return h("ul", { class: "tree" }, kids.map((c) => {
    const p = [...path, c.id];
    return h("li", {}, h("a", { href: href(book, p) }, c.title), " ", progress(book, c, p), c.display === "grid" ? null : tree(book, c, p));
  }));
}

function bookView(book) {
  main.replaceChildren(
    h("nav", { class: "breadcrumb" }, h("a", { href: "#/" }, "Books")),
    h("h1", {}, book.title),
    h("p", { class: "meta" }, [book.author, book.year, book.publisher].filter(Boolean).join(", ")),
    book.original_title ? h("p", { class: "meta" }, h("em", {}, book.original_title)) : null,
    book.translation ? h("p", { class: "meta" }, book.translation) : null,
    h("h2", {}, "Contents"),
    tree(book, book, []));
}

function textView(book, trail) {
  const node = trail.at(-1);
  const body = h("article", { class: "text", html: node.intro || "" });
  main.replaceChildren(breadcrumb(book, trail), body, siblingsNav(book, trail));
  renderExamples(book, body);
}

function containerView(book, trail, settings) {
  const node = trail.at(-1), path = trail.map((x) => x.id);
  const intro = node.intro ? h("article", { class: "text", html: node.intro }) : h("h1", {}, node.title);
  const parts = [breadcrumb(book, trail), h("div", { class: "page-head" }, pageRef(node)), intro];
  if (node.display === "grid") parts.push(...gridView(book, node, path, settings));
  else {
    parts.push(h("ul", { class: "children" }, (node.children || []).map((c) => {
      const p = [...path, c.id];
      const done = c.kind === "exercise" && isDone(book.id, p);
      return h("li", { class: c.kind }, h("a", { href: href(book, p) }, c.title), " ",
        c.kind === "exercise" ? (done ? h("span", { class: "check", title: "Done" }, "✓") : null) : progress(book, c, p));
    })));
  }
  if (node.outro) parts.push(h("article", { class: "text", html: node.outro }));
  parts.push(siblingsNav(book, trail));
  main.replaceChildren(...parts);
  main.querySelectorAll("article.text").forEach((a) => renderExamples(book, a));
}

/** An interval table: a grid of cells (each its own exercise) and a practice drill over them. */
function gridView(book, node, path, settings) {
  const cells = node.children;
  const bookKey = cells[0].key;
  let key = bookKey, showAnswers = false, range = [60, 72];
  getXml(book, cells[0].file).then((x) => { range = xmlRange(x); drawGrid(); });
  const table = h("table", { class: "grid" });
  const drawGrid = (current) => {
    const iv = transposition(bookKey, key, range);
    table.replaceChildren(
      h("thead", {}, h("tr", {}, h("th"), node.grid.cols.map((c) => h("th", { scope: "col" }, c)))),
      h("tbody", {}, node.grid.rows.map((r, ri) => h("tr", {}, h("th", { scope: "row" }, r),
        node.grid.cols.map((_, ci) => {
          const c = cells.find((x) => x.grid.row === ri && x.grid.col === ci);
          if (!c) return h("td");
          const p = [...path, c.id];
          const notes = c.answer.map((n) => pretty(iv ? transposePitch(parsePitch(n), iv) : parsePitch(n)));
          return h("td", { class: (c === current ? "current " : "") + (isDone(book.id, p) ? "done" : "") },
            h("a", { href: href(book, p), title: c.title },
              showAnswers ? [h("b", {}, c.variants[0].within[0], c.star ? "*" : ""), h("small", {}, notes.join("–"))] : "▶"));
        })))));
  };
  const keys = keyControl(bookKey, (k) => { key = k; drawGrid(); });
  const toggle = h("button", { type: "button", class: "small" }, "Show answers");
  toggle.onclick = () => { showAnswers = !showAnswers; toggle.textContent = showAnswers ? "Hide answers" : "Show answers"; drawGrid(); };

  // drill: the book's three orders (by rows, by columns, in no fixed order)
  const order = h("select", { "aria-label": "Order" },
    h("option", { value: "rows" }, "In table order (all the 2nds, then the 3rds …)"),
    h("option", { value: "cols" }, "By columns (all intervals on each degree)"),
    h("option", { value: "random" }, "In no fixed order"));
  const count = h("select", { "aria-label": "How many" }, [5, 10, 20, cells.length].map((n) => h("option", { value: n }, n === cells.length ? `all ${n}` : n)));
  count.value = 10;
  const twice = h("input", { type: "checkbox" });
  const chord = h("input", { type: "checkbox", checked: settings.tonicChord });
  const pb = playbackSettings(settings);
  const status = h("span", { class: "status", role: "status" });
  const answers = h("ol", { class: "drill-answers" });
  const startBtn = h("button", { type: "button", class: "primary" }, "▶ Start drill");
  const stopBtn = h("button", { type: "button" }, "■ Stop");
  const showBtn = h("button", { type: "button", hidden: true }, "Show the answers");
  const hidden = h("div", { class: "offscreen" });
  let drill = [];
  startBtn.onclick = async () => {
    stopAudio();
    answers.replaceChildren(); showBtn.hidden = true;
    const n = +count.value;
    drill = [...cells];
    if (order.value === "cols") drill.sort((a, b) => a.grid.col - b.grid.col || a.grid.row - b.grid.row);
    if (order.value === "random") for (let i = drill.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [drill[i], drill[j]] = [drill[j], drill[i]]; }
    drill = drill.slice(0, n);
    status.textContent = "Loading…";
    const inst = await instrument();
    const iv = transposition(bookKey, key, range);
    const osmd = makeOsmd(hidden);
    await osmd.load(prepareXml(await getXml(book, cells[0].file), iv, key));
    const notes = extractNotes(osmd);
    const steps = chord.checked ? [{ kind: "chord", label: "tonic chord" }] : [];
    drill.forEach((c, i) => { for (let k = 0; k < (twice.checked ? 2 : 1); k++) steps.push({ kind: "bars", first: c.bars[0], last: c.bars[1], label: `Interval ${i + 1} of ${drill.length}` }); });
    const p = pb.get();
    const sched = buildSchedule(notes, steps, { bpm: p.bpm, pause: p.pause, barQuarters: 4, tonicMidi: tonicMidi(key.tonic), mode: key.mode });
    stopCurrent = play(Tone, inst, sched, {
      onStep: (s) => (status.textContent = s.label),
      onEnd: () => { status.textContent = "Finished."; showBtn.hidden = false; stopCurrent = null; },
    });
  };
  stopBtn.onclick = () => { stopAudio(); status.textContent = ""; if (drill.length) showBtn.hidden = false; };
  showBtn.onclick = () => {
    const iv = transposition(bookKey, key, range);
    answers.replaceChildren(...drill.map((c) => {
      const notes = c.answer.map((n) => pretty(iv ? transposePitch(parsePitch(n), iv) : parsePitch(n)));
      return h("li", {}, h("b", {}, intervalName(c.variants[0].within[0])), ` (${notes.join(" → ")}), ${node.grid.rows[c.grid.row]}, ${node.grid.cols[c.grid.col]}`);
    }));
  };
  cleanup.push(stopAudio);
  drawGrid();
  keys.start();
  return [
    h("section", { class: "panel" }, h("h2", {}, "The table"),
      h("div", { class: "row" }, h("label", {}, "Key ", keys.el), toggle),
      h("p", { class: "hint" }, "Each cell is one interval: a whole note, then a half note. Open a cell to hear it and see it written."),
      h("div", { class: "grid-wrap" }, table)),
    h("section", { class: "panel" }, h("h2", {}, "Practice drill"),
      h("p", { class: "hint" }, "The book has these intervals dictated first in table order, then by columns, then in no fixed order. Write the name and quality of each interval during the pause."),
      h("div", { class: "row" }, h("label", {}, "Order ", order), h("label", {}, "How many ", count),
        h("label", {}, twice, " Play each twice"), h("label", {}, chord, " Tonic chord first")),
      h("div", { class: "row" }, pb.el),
      h("div", { class: "row" }, startBtn, stopBtn, status), showBtn, answers, hidden),
  ];
}

async function exerciseView(book, trail, settings) {
  const ex = trail.at(-1), path = trail.map((x) => x.id);
  const bookKey = ex.key;
  const firstBar = ex.bars ? ex.bars[0] : 1;
  // starts: each fragment's start {bar, at} (melody-format exercises list them in book.json; fixed fragments
  // derive them from fragmentBars); end: where the exercise ends; ms: each bar's start in quarters
  const st = { xml: null, marked: false, key: bookKey, iv: null, notes: [], n: 1, reveal: 0, cursorMap: [], starts: [], end: null, ms: [], den: null };
  // Part Two (p. 77): the student is told only the denominator, which may differ from the printed one
  const printedTime = ex.time ? parseTime(ex.time) : null;
  // Part Four, Series I: a version printed in the other mode or meter carries its own key, time and fragment starts
  const cur = () => ex.variants[+variant.value || 0] || {};
  const verKey = () => cur().key || bookKey;
  const verTimeStr = () => cur().time || ex.time;
  const verTime = () => (verTimeStr() ? parseTime(verTimeStr()) : null);
  // the student's denominator applies to the first version's meter; a version in another meter plays as printed
  const verDen = () => (cur().time ? null : st.den);
  const denCtl = settings.denominator && printedTime ? denominatorControl(printedTime, ex.simpleMeter, (d) => { st.den = d; loadKey(st.key); }) : null;

  const scoreDiv = h("div", { class: "score" });
  const hiddenNote = h("div", { class: "hidden-answer" }, "The answer is hidden. Play the exercise, write it down, then reveal it.");
  const osmd = makeOsmd(scoreDiv);
  const keyBadge = h("span", { class: "badge" });
  const variant = h("select", { "aria-label": "Version" });
  let chosen = bookKey; // the key chosen in the menu (in the book's mode); st.key is the key the version sounds in
  const pattern = h("select", { "aria-label": "Pattern" });
  const chord = h("input", { type: "checkbox", checked: settings.tonicChord });
  const refBox = settings.reference ? h("input", { type: "checkbox", checked: true }) : null;
  const meterBadge = settings.hideMeter ? h("span", { class: "badge", title: "The meter (time signature)", hidden: true }) : null;
  const helpRow = settings.helps ? helpControls() : null;
  const drillBox = h("input", { type: "checkbox", checked: store.get("drill", !!settings.drill) });
  drillBox.onchange = () => store.set("drill", drillBox.checked);
  const drillLabel = h("label", {}, drillBox, " Play its difficult intervals first");
  const pb = playbackSettings(settings);
  const status = h("span", { class: "status", role: "status" });
  const analysis = h("div", { class: "analysis" });
  const showAnalysis = h("input", { type: "checkbox" });
  const nextBtn = h("button", { type: "button" }, "Show next fragment");
  const allBtn = h("button", { type: "button" }, "Show all");
  const hideBtn = h("button", { type: "button" }, "Hide");
  const done = h("input", { type: "checkbox", checked: isDone(book.id, path) });
  done.onchange = () => store.set(doneKey(book.id, path), done.checked);

  const transposeName = (n) => pretty(st.iv ? transposePitch(parsePitch(n), st.iv) : parsePitch(n));

  function versionLabel(v) {
    if (v.label) return v.label; // Section V: the alternative start printed on the small staff
    if (!v.choice?.length) return ex.variants.some((x) => x.file) ? "As printed (main staff)" : "As printed";
    const rest = v.choiceAtStart ? v.choice.slice(1) : v.choice;
    const parts = [];
    if (v.choiceAtStart) parts.push(`Start on ${transposeName(v.choice[0])}`);
    if (rest.length) parts.push(`${v.choiceAtStart ? "then " : "Version with "}${[...new Set(rest)].map(transposeName).join(", ")}`);
    return parts.join(", ");
  }

  function fillVariants() {
    const vs = ex.variants, keep = variant.value;
    variant.replaceChildren(...vs.map((v, i) => h("option", { value: i },
      versionLabel(v))));
    if (keep && +keep < vs.length) variant.value = keep; // keep the chosen version when the key changes
    variant.closest("label").hidden = vs.length < 2;
  }

  function fillPatterns() {
    const keep = pattern.value;
    pattern.replaceChildren(...Object.entries(PATTERNS).filter(([k, p]) => st.n >= p.min && (!p.book || k === settings.pattern))
      .map(([k, p]) => h("option", { value: k }, p.label)));
    pattern.value = [keep, settings.pattern, "whole-2"].find((k) => PATTERNS[k] && st.n >= PATTERNS[k].min);
  }

  function renderAnalysis() {
    const v = ex.variants[+variant.value || 0];
    const marks = v.dots || v.sync;
    analysis.hidden = !showAnalysis.checked || !(v.within || marks);
    if (marks) { // Part Two, pp. 94 and 137: the marks go under the notes, in the score itself
      const marked = showAnalysis.checked && st.reveal > 0;
      if (st.xml && marked !== st.marked) {
        st.marked = marked;
        osmd.load(marked ? withDotMarks(st.xml, marks) : st.xml).then(() => { if (st.reveal) renderScore(); });
      }
      if (showAnalysis.checked) analysis.replaceChildren(h("p", { class: "hint" }, ...(v.dots ? [
        "Under each dotted note: ", h("b", {}, "C"), ", a completing dot (it completes the bar unit, or the beat of a compound meter); ",
        h("b", {}, "A"), ", a dot of augmentation (it adds half to the note, and the next note is halved)."] : [
        "Under the notes (p. 137): ", h("b", {}, "S.E."), " / ", h("b", {}, "S.I."), ", an equal / unequal syncopation (a note struck on a weaker part and held over a stronger one); ",
        h("b", {}, "C.E."), " / ", h("b", {}, "C.I."), ", an equal / unequal off-beat (a note followed by a rest on a stronger part, the rest as long as the note or not)."])));
      return;
    }
    if (!showAnalysis.checked || !v.within) return; // `analysis: none` in a melody file: no interval analysis
    // Section IV (p. 27): each chromatic note marked A (it moves up next) or D (it moves down next)
    const chrom = v.chromatic && ((i) => h("td", {}, v.chromatic[i].length
      ? v.chromatic[i].flatMap((c, k) => [k ? ", " : "", transposeName(c.note).replace(/-?\d+$/, ""), " ",
        h("b", { title: c.mark === "A" ? "ascending: it moves up next" : "descending: it moves down next" }, c.mark)])
      : "—"));
    // Section V (p. 29): a note foreign to the main key marks a modulation; name the related key it points to
    const keyName_ = (k) => {
      const [t, mode] = k.split(" ");
      return `${pretty({ ...(st.iv ? transposePitch(parsePitch(t + "4"), st.iv) : parsePitch(t + "4")), octave: undefined })} ${mode}`;
    };
    const mod = v.keys && ((i) => h("td", {}, v.keys[i]
      ? [v.keys[i].notes.map((n) => transposeName(n + "4").replace(/-?\d+$/, "")).join(", "), " → ",
        ...(v.keys[i].key ? [h("b", {}, keyName_(v.keys[i].key)),
          ` (${v.keys[i].relation}${v.keys[i].of ? ` of ${keyName_(v.keys[i].of)}` : ""})`] : ["?"])]
      : "—"));
    analysis.replaceChildren(h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Fragment"), h("th", {}, "Interval(s) within"), h("th", {}, "Leap to the next fragment"),
      chrom ? h("th", {}, "Chromatic notes (A ascending, D descending)") : null,
      mod ? h("th", {}, "Notes foreign to the main key → the key they point to") : null)),
      h("tbody", {}, v.within.map((w, i) => h("tr", {}, h("td", {}, i + 1), h("td", {}, [].concat(w).flatMap((x, k) => [k ? ", then " : "", intervalName(x), h("small", {}, ` ${x}`)])),
        h("td", {}, v.between[i] ? [intervalName(v.between[i]), h("small", {}, ` ${v.between[i]}`)] : i < v.within.length - 1 ? "same note" : ""),
        chrom ? chrom(i) : null, mod ? mod(i) : null)))));
  }

  /** p. 186: the ways a teacher may help a student still too weak (all but naming the notes: user, 2026-12-18). */
  function helpControls() {
    const box = (k, text) => {
      const b = h("input", { type: "checkbox", checked: helps[k] });
      b.onchange = () => { helps[k] = b.checked; renderBadges(); };
      return h("label", {}, b, " ", text);
    };
    const alone = h("select", { "aria-label": "Fragments alone" },
      [1, 2, 3, 4].map((k) => h("option", { value: k }, k === 1 ? "once (the book: the first and last twice)" : `${k} times`)));
    alone.value = helps.alone;
    alone.onchange = () => { helps.alone = +alone.value; };
    return h("details", { class: "helps", open: Object.values(helps).some((v) => v && v !== 1) || null },
      h("summary", {}, "Help (p. 186: to be used rarely)"),
      h("div", { class: "row" }, box("key", "Tell me the key note"), box("mode", "Tell me the mode"), box("meter", "Tell me the meter"),
        box("beat", "Beat time (a click on each beat)")),
      h("div", { class: "row" }, h("label", {}, "Play each fragment alone ", alone)));
  }

  function renderScore() {
    const shown = st.reveal > 0;
    renderBadges();
    hiddenNote.hidden = shown; scoreDiv.hidden = !shown;
    nextBtn.hidden = st.reveal >= st.n || st.n === 1;
    allBtn.hidden = st.reveal >= st.n;
    allBtn.textContent = st.n === 1 ? "Show the answer" : "Show all";
    hideBtn.hidden = !shown;
    showAnalysis.closest("label").hidden = st.reveal < st.n || !ex.variants.some((v) => v.within || v.dots || v.sync);
    if (!shown) return;
    // up to the bar where fragment `reveal` ends: the bar before the next fragment's start, or the bar the
    // next one starts in when it starts after the barline (that bar's first notes then show too)
    const next = st.reveal < st.n ? st.starts[st.reveal] : st.end;
    const last = next.at > 0 ? next.bar : next.bar - 1;
    osmd.setOptions({ drawFromMeasureNumber: firstBar, drawUpToMeasureNumber: last });
    osmd.render();
    const c = osmd.cursor;
    c.reset(); st.cursorMap = [];
    for (let i = 0; !c.Iterator.EndReached && i < 4000; i++) {
      st.cursorMap.push({ measure: c.Iterator.CurrentMeasureIndex + 1, start: c.Iterator.CurrentSourceTimestamp.RealValue * 4 });
      c.next();
    }
    c.reset(); c.hide();
  }

  function moveCursor(ev) {
    if (!st.reveal || ev.measure == null) return;
    const idx = st.cursorMap.findIndex((p) => p.measure === ev.measure && Math.abs(p.start - ev.start) < 1e-6);
    if (idx < 0) return;
    const c = osmd.cursor;
    c.reset(); for (let i = 0; i < idx; i++) c.next();
    c.show();
  }

  // a version may have a score of its own (Section V's alternative start); others share the exercise's file
  const scoreFile = () => ex.variants[+variant.value || 0]?.file || ex.file;
  let loadedFile = null;
  // which printed alternative (chord note) to play: the version's place among the versions of its own score
  const chordVariant = () => {
    const v = ex.variants[+variant.value || 0];
    return ex.variants.filter((x) => (x.file || ex.file) === (v.file || ex.file)).indexOf(v);
  };

  async function loadKey(key) {
    loadedFile = scoreFile();
    chosen = key;
    stopAudio(); status.textContent = "";
    const raw = await getXml(book, scoreFile());
    // the transposition is chosen from the printed (main) score, so every version moves the same way
    const base = scoreFile() === ex.file ? raw : await getXml(book, ex.file);
    st.iv = transposition(bookKey, key, xmlRange(base, ex.bars), settings.range);
    st.key = key;
    if (cur().key) { // its own key: moved as the first version is, then respelled if need be (its own interval)
      st.key = versionKey(cur().key, st.iv);
      st.iv = transposition(cur().key, st.key, xmlRange(raw, ex.bars), settings.range);
    }
    let xml = prepareXml(raw, st.iv, st.key);
    const pt = verTime(), den = verDen();
    if (pt && den && den !== pt[1]) xml = renotateXml(xml, den / pt[1]);
    st.xml = xml; st.marked = false;
    await osmd.load(xml);
    st.notes = extractNotes(osmd);
    st.ms = measureStarts(osmd);
    const bars = ex.bars ? ex.bars[1] - ex.bars[0] + 1 : osmd.Sheet.SourceMeasures.length;
    const frags = cur().fragments || ex.fragments;
    st.starts = frags ? frags.map(({ bar, at }) => ({ bar, at }))
      : fixedStarts(firstBar, ex.fragmentBars, Math.max(1, Math.round(bars / ex.fragmentBars)));
    st.end = { bar: firstBar + bars, at: 0 };
    st.n = st.starts.length;
    fillVariants(); fillPatterns(); renderScore(); renderAnalysis(); renderBadges();
  }

  /** The key badge, and Part Three's key / mode / meter helps: hidden (p. 183) until asked for or the answer shows. */
  function renderBadges() {
    const shown = st.reveal > 0;
    const tellKey = !settings.hideKey || shown || helps.key, tellMode = !settings.hideKey || shown || helps.mode;
    keyBadge.textContent = tellKey && tellMode ? keyName(st.key) : tellKey ? `key of ${prettyTonic(st.key.tonic)}`
      : tellMode ? `${st.key.mode} mode` : "";
    keyBadge.hidden = !keyBadge.textContent;
    const pt = verTime();
    if (meterBadge && pt) {
      const den = verDen() || pt[1];
      meterBadge.textContent = verTimeStr() === "C" && den === 4 ? "C (4/4)" : `${pt[0]}/${den}`;
      meterBadge.hidden = !(helps.meter || shown);
    }
  }

  /** The book's preparation (p. 16): the dictation's difficult intervals, in the chosen key, each named. */
  function drillSteps() {
    const list = ex.variants[+variant.value || 0].drill || [];
    return list.map((d, i) => ({
      kind: "notes", beats: 2, midis: d.notes.map((n) => midiOf(st.iv ? transposePitch(parsePitch(n), st.iv) : parsePitch(n))),
      label: `interval ${i + 1} of ${list.length}: ${intervalName(d.interval)} ${d.dir}`,
    }));
  }

  async function start(onlyDrill = false) {
    stopAudio();
    status.textContent = "Loading piano…";
    const inst = await instrument();
    const p = pb.get();
    const drill = onlyDrill || drillBox.checked ? drillSteps() : [];
    const steps = onlyDrill ? drill : [...drill, ...patternSteps(pattern.value, { starts: st.starts, end: st.end, tonicChord: chord.checked,
      reference: refBox?.checked, alone: settings.helps ? helps.alone : 1 })];
    // tempo per beat (Parts Two and Three): the beat of the meter as now written (a dotted value in compound meters)
    const pt = verTime();
    const beatQ = pt ? quartersPerBeat(pt[0], verDen() || pt[1], ex.simpleMeter) : 1;
    const bpm = settings.tempoPerBeat && pt ? p.bpm * beatQ : p.bpm;
    const sched = buildSchedule(st.notes, steps, {
      bpm, pause: p.pause, barQuarters: osmd.Sheet.SourceMeasures[firstBar - 1].Duration.RealValue * 4, measureStarts: st.ms,
      tonicMidi: tonicMidi(st.key.tonic), mode: st.key.mode, variant: chordVariant(), alternatives: true,
      // the clicks fall on the beats as now written (st.ms is in quarters of the score as loaded)
      beatQuarters: settings.helps && helps.beat && pt ? beatQ : null,
    });
    stopCurrent = play(Tone, inst, sched, {
      onEvent: moveCursor,
      onStep: (s) => (status.textContent = `Playing: ${s.label}`),
      onEnd: () => { status.textContent = "Finished."; osmd.cursor.hide(); stopCurrent = null; },
    });
  }

  const playBtn = h("button", { type: "button", class: "primary" }, "▶ Play");
  const stopBtn = h("button", { type: "button" }, "■ Stop");
  playBtn.onclick = () => start();
  const drillBtn = h("button", { type: "button" }, "▶ Difficult intervals only");
  drillBtn.onclick = () => start(true);
  drillLabel.hidden = drillBtn.hidden = !ex.variants.some((v) => v.drill?.length);
  stopBtn.onclick = () => { stopAudio(); status.textContent = ""; osmd.cursor?.hide(); };
  nextBtn.onclick = () => { st.reveal = Math.min(st.n, st.reveal + 1); renderScore(); };
  allBtn.onclick = () => { st.reveal = st.n; renderScore(); };
  hideBtn.onclick = () => { st.reveal = 0; showAnalysis.checked = false; renderAnalysis(); renderScore(); };
  showAnalysis.onchange = renderAnalysis;
  variant.onchange = async () => {
    if (scoreFile() !== loadedFile) { stopAudio(); await loadKey(chosen); }
    renderAnalysis();
  };
  cleanup.push(stopAudio);

  const keys = settings.transposable ? keyControl(bookKey, loadKey, ex.excludeKeys, settings.hideKey, ex.easier?.split(" ")[0]) : null;
  main.replaceChildren(
    breadcrumb(book, trail, settings.hideMeter),
    h("div", { class: "page-head" }, h("h1", {}, ex.title), keyBadge, meterBadge,
      ex.tempo ? h("span", { class: "page-badge", title: "Tempo printed in the book" }, ex.tempo) : null, pageRef(ex)),
    // Part Two, Groups G and G bis (pp. 102, 117): the same music in the book's two notations
    ex.twin ? h("p", { class: "note" }, ex.twin.notation === "better"
      ? ["The book calls this notation faulty (the * marks the passages): the same music, written better, is ",
        h("a", { href: href(book, ex.twin.path) }, ex.twin.title), "."]
      : ["This is the better notation (the * marks the passages changed) of ",
        h("a", { href: href(book, ex.twin.path) }, ex.twin.title), "."]) : null,
    ex.easier ? h("p", { class: "note" }, // hideKey: only the key note, as the book prints it; the mode is for the student to find
      `The book notes it is easier in ${settings.hideKey ? prettyTonic(ex.easier.split(" ")[0]) : ex.easier.replace(/b(?= )/, "♭").replace(/#(?= )/, "♯")}.`) : null,
    ex.doubt ? h("p", { class: "note" }, "Part of this transcription is uncertain (the scan is hard to read here).") : null,
    h("section", { class: "panel" }, h("h2", {}, "Listen"),
      h("div", { class: "row" },
        keys ? h("label", {}, "Key ", keys.el) : null,
        denCtl ? h("label", {}, "Write it with the denominator ", denCtl.el) : null,
        h("label", {}, "Version ", variant)),
      settings.hideKey ? h("p", { class: "hint" }, "As in the book (p. 183) you hear only the A: find the key, the mode and the meter by ear. "
        + "The denominator is the note value to write the beat in.") :
      denCtl ? h("p", { class: "hint" }, "The book gives only the lower figure of the time signature: find the meter "
        + "(two, three or four beats, simple or compound) by ear, and write the dictation in it.") : null,
      h("div", { class: "row" }, h("label", {}, "Pattern ", pattern),
        refBox ? h("label", { title: "p. 183: the A of the tuning fork is all the student is given" }, refBox, " The A first") : null,
        h("label", {}, chord, " Tonic chord first"), drillLabel),
      helpRow,
      h("div", { class: "row" }, pb.el),
      h("div", { class: "row" }, playBtn, drillBtn, stopBtn, status)),
    h("section", { class: "panel" }, h("h2", {}, "Answer"),
      h("div", { class: "row" }, nextBtn, allBtn, hideBtn, h("label", {}, showAnalysis, " Show the analysis")),
      hiddenNote, scoreDiv, analysis,
      h("div", { class: "row done-row" }, h("label", {}, done, " I wrote this one correctly"))),
    siblingsNav(book, trail));
  renderAnalysis();
  if (denCtl) st.den = denCtl.init();
  if (keys) keys.start(); else await loadKey(bookKey);
}

/** The score with the C/A dot marks (p. 94) as lyrics: dots = [{note, mark}], `note` counting the notes in
 * order (rests and the extra heads of a printed double note not counted), as tools/melody.py's dot_marks does. */
function withDotMarks(xmlText, dots) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const marks = new Map(); // a note may carry two marks (p. 137: S.E. and C.E. on one note): one lyric line each
  for (const d of dots) marks.set(d.note, [...(marks.get(d.note) || []), d.mark]);
  let k = 0;
  for (const n of doc.querySelectorAll("note")) {
    if (n.querySelector("rest") || n.querySelector("chord")) continue;
    (marks.get(k++) || []).forEach((mark, i) => {
      const lyric = doc.createElement("lyric");
      lyric.setAttribute("number", String(i + 1));
      const syl = doc.createElement("syllabic"); syl.textContent = "single";
      const text = doc.createElement("text"); text.textContent = mark;
      lyric.append(syl, text);
      n.insertBefore(lyric, n.querySelector("play")); // after <notations> (null: at the end)
    });
  }
  return new XMLSerializer().serializeToString(doc);
}

/** Part Two's denominator: as printed, a chosen one, or random (p. 77: give a different one each time the
 * dictation is used again). onChange(denominator) reloads the score in it; init() returns the starting one
 * without calling onChange (the page loads the score itself). The choice is remembered. */
function denominatorControl([num, den], simple, onChange) {
  const offered = denominatorsFor(`${num}/${den}`, simple); // none for Section VI's unusual meters: as printed only
  const sel = h("select", { "aria-label": "Denominator" },
    h("option", { value: "book" }, `As printed (${den})`),
    ...(offered.length ? [h("option", { value: "random" }, "Random"),
      h("optgroup", { label: "Choose" }, offered.map((d) => h("option", { value: "d:" + d }, String(d))))] : []));
  const reroll = h("button", { type: "button", class: "small", title: "Pick another denominator" }, "🎲 Another");
  const badge = h("span", { class: "badge", title: "The lower figure of the time signature, as the teacher announces it" });
  let cur = den;
  const pick = (v) => {
    if (v === "book") cur = den;
    else if (v === "random") { const pool = offered.filter((d) => d !== cur && d !== den); cur = pool[Math.floor(Math.random() * pool.length)]; }
    else cur = +v.slice(2);
    reroll.hidden = v !== "random";
    badge.textContent = `denominator ${cur}`;
    return cur;
  };
  let initial = prefs.denominator ?? "book";
  if ((initial.startsWith("d:") && !offered.includes(+initial.slice(2))) || (initial === "random" && !offered.length)) initial = "book";
  sel.value = initial;
  sel.onchange = () => { prefs.denominator = sel.value; savePrefs(); onChange(pick(sel.value)); };
  reroll.onclick = () => onChange(pick("random"));
  return { el: h("span", { class: "key-control" }, sel, " ", reroll, " ", badge), init: () => pick(sel.value) };
}

// ------------------------------------------------------------------ router
async function route() {
  stopAudio();
  cleanup.forEach((f) => f()); cleanup = [];
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  try {
    if (!parts.length) return await homeView();
    const book = await getBook(parts[0]);
    document.title = book.title;
    if (parts.length === 1) return bookView(book);
    const trail = [];
    let node = book, settings = { ...book.settings };
    for (const id of parts.slice(1)) {
      node = (node.children || []).find((c) => c.id === id);
      if (!node) throw new Error("Page not found.");
      trail.push(node);
      Object.assign(settings, node.settings || {});
    }
    document.title = `${node.title} · ${book.title}`;
    if (node.kind === "text") textView(book, trail);
    else if (node.kind === "container") containerView(book, trail, settings);
    else await exerciseView(book, trail, settings);
  } catch (e) {
    console.error(e);
    main.replaceChildren(h("h1", {}, "Something went wrong"), h("p", {}, e.message), h("p", {}, h("a", { href: "#/" }, "Back to the books")));
  } finally {
    window.scrollTo(0, 0);
    window.__ready = location.hash; // for tests
  }
}

window.addEventListener("hashchange", route);
route();
