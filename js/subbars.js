// Dotted sub-barlines (Lavignac Part Two, Section VI's unusual meters: 5/4 = 3/4 : 2/4, 15/8 = 9/8 : 6/8 …).
// The MusicXML carries each as a mid-bar <barline location="middle"><bar-style>dotted</bar-style></barline>;
// OpenSheetMusicDisplay reads only a bar's last barline and skips it, so it is drawn here on the rendered SVG,
// midway between the two notes it separates, across the staff.

const SVG = "http://www.w3.org/2000/svg";

/** Where the sub-barlines fall: [{measure (0-based, in XML order), at (whole notes from the bar's start)}]. */
export function subBarPositions(xmlText) {
  if (!xmlText.includes('location="middle"')) return [];
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const out = [];
  let div = 1;
  doc.querySelectorAll("part").forEach((part, pi) => {
    if (pi) return; // one part (the dictation)
    [...part.children].forEach((m, mi) => {
      let t = 0; // divisions from the bar's start
      for (const el of m.children) {
        if (el.tagName === "attributes") {
          const d = el.querySelector("divisions");
          if (d) div = +d.textContent;
        } else if (el.tagName === "note") {
          if (!el.querySelector("chord") && !el.querySelector("grace")) t += +(el.querySelector("duration")?.textContent || 0);
        } else if (el.tagName === "backup") t -= +el.querySelector("duration").textContent;
        else if (el.tagName === "forward") t += +el.querySelector("duration").textContent;
        else if (el.tagName === "barline" && el.getAttribute("location") === "middle"
          && el.querySelector("bar-style")?.textContent === "dotted") out.push({ measure: mi, at: t / div / 4 });
      }
    });
  });
  return out;
}

/** Draw the sub-barlines of xmlText on osmd's last rendering (call after osmd.render()). */
export function drawSubBars(osmd, xmlText) {
  const subs = xmlText ? subBarPositions(xmlText) : [];
  if (!subs.length) return;
  const backends = osmd.Drawer?.Backends ?? [];
  const unit = 10 * (osmd.zoom ?? 1); // OSMD units to pixels
  for (const { measure, at } of subs) {
    const gm = osmd.GraphicSheet?.MeasureList?.[measure]?.[0];
    if (!gm?.staffEntries?.length || !gm.ParentStaffLine) continue; // not drawn (an earlier fragment shown)
    const k = gm.staffEntries.findIndex((e) => Math.abs(e.relInMeasureTimestamp.RealValue - at) < 1e-6);
    if (k < 1) continue;
    const prev = gm.staffEntries[k - 1].PositionAndShape, next = gm.staffEntries[k].PositionAndShape;
    const x = ((prev.AbsolutePosition.x + prev.BorderMarginRight) + (next.AbsolutePosition.x + next.BorderMarginLeft)) / 2;
    const top = gm.ParentStaffLine.PositionAndShape.AbsolutePosition.y;
    const page = gm.ParentMusicSystem?.Parent?.PageNumber ?? 1;
    const svg = (backends[page - 1] ?? backends[0])?.getSvgElement?.();
    if (!svg) continue;
    const line = document.createElementNS(SVG, "line");
    line.setAttribute("class", "sub-barline");
    line.setAttribute("x1", x * unit); line.setAttribute("x2", x * unit);
    line.setAttribute("y1", top * unit); line.setAttribute("y2", (top + 4) * unit);
    line.setAttribute("stroke", "currentColor");
    line.setAttribute("stroke-width", Math.max(1, unit * 0.12));
    line.setAttribute("stroke-dasharray", `${unit * 0.35} ${unit * 0.35}`);
    svg.appendChild(line);
  }
}

/** Make osmd draw the sub-barlines after every render, its own resize re-renders included. */
export function withSubBars(osmd) {
  const load = osmd.load.bind(osmd), render = osmd.render.bind(osmd);
  let xml = null;
  osmd.load = (content, ...rest) => { xml = typeof content === "string" ? content : null; return load(content, ...rest); };
  osmd.render = (...args) => { const r = render(...args); drawSubBars(osmd, xml); return r; };
  return osmd;
}
