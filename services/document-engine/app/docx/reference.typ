// Fixed program. Inputs are data. Never evaluate document strings as markup.
#let doc = json(bytes(sys.inputs.data))
#let face(s, value) = {
  // Synthetic ink exists only in the scoped in-memory trial. The physical
  // family, weight, style and glyph coverage were checked independently.
  let effect = s.at("effect", default: none)
  set text(top-edge: s.up * 1pt, bottom-edge: -s.down * 1pt) if "up" in s
  let ink = text(font: s.font, weight: s.weight, style: s.style,
    fallback: false, size: s.size * 1pt,
    stroke: if effect == "BOLD" { 0.025em + black } else { none }, value)
  if effect == "ITALIC" {
    box(skew(ax: -12deg, origin: bottom + left, reflow: false, ink))
  } else { ink }
}
// A separate non-document page supplies each exact face's missing glyph.
#set page(width: 6000pt, height: 800pt, margin: 30pt)
#box(width: 1pt, height: 1pt)
#for s in doc.faces { face(s, "\u{10ffff}") }
#let mark(n, edge) = context {
  let pos = here().position()
  metadata((id: n, edge: edge, page: pos.page - 1, y: pos.y.pt()))
}
#let piece(spans) = {
  for s in spans {
    if s == none { linebreak() }
    else if "previewWidth" in s {
      box(width: s.previewWidth * 1pt, height: s.previewHeight * 1pt)
    } else { face(s, s.value) }
  }
}
#let line-content(p) = {
  if "reserveMarker" in p {
    // Test only the tab corridor. The original label stays in the payload.
    box(width: p.hanging * 1pt, height: 0pt)
  } else if p.label != none {
    let label = face(p.label, p.label.value)
    label
    if p.label.suffix == "space" { face(p.label, " ") }
    if p.label.suffix == "tab" {
      context { h(calc.max(0pt, p.hanging * 1pt - measure(label).width)) }
    }
  }
  if "emptyLine" in p {
    piece(p.spans.slice(1))
  } else if not p.tabbed { piece(p.spans) }
  else {
    context {
      let chunks = ((),)
      for s in p.spans {
        if s != none and "tab" in s { chunks.push(()) }
        else { chunks.last().push(s) }
      }
      let x = p.first * 1pt
      let step = p.tabStep * 1pt
      for (i, chunk) in chunks.enumerate() {
        let part = piece(chunk)
        let width = measure(part).width
        if i > 0 {
          let stop = p.stops.find(s => s.first() * 1pt > x)
          let target = if stop == none { (calc.floor(x / step) + 1) * step }
            else { stop.first() * 1pt }
          if stop != none {
            let side = stop.last()
            if side == "center" { target -= width / 2 }
            else if side == "end" or side == (if p.rtl {"left"} else {"right"}) {
              target -= width
            }
          }
          h(calc.max(0pt, target - x))
          x = calc.max(x, target)
        }
        part
        x += width
      }
    }
  }
}
#let paragraph(p) = {
  set text(dir: if p.rtl {rtl} else {ltr}, size: p.size * 1pt, hyphenate: false)
  set text(top-edge: p.up * 1pt, bottom-edge: -p.down * 1pt) if "up" in p

  set par(leading: if "up" in p {p.at("interline", default: 0) * 1pt} else {p.leading * 1pt}, spacing: 0pt,
    justify: p.align == "both", first-line-indent: (amount: p.first * 1pt, all: true),
    hanging-indent: p.hanging * 1pt)
  set align(if p.align == "center" {center} else if p.align == "right" {right}
    else if p.align == "left" {left} else {start})
  block(width: 100%, above: p.before * 1pt, below: p.after * 1pt,
    height: if p.fixedHeight > 0 {p.fixedHeight * 1pt} else {auto},
    sticky: p.sticky, breakable: not p.keep and ("calibrate" not in doc or p.fixedHeight == 0),
    inset: (left: p.left * 1pt, right: p.right * 1pt), {
    if "overlays" in p {
      for o in p.overlays {
        place(top + left, dx: (o.x - p.left)*1pt, dy: o.y*1pt,
          block(width: o.width*1pt, height: o.height*1pt, clip: true,
            inset: (left: o.l*1pt, top: o.t*1pt, right: o.r*1pt, bottom: o.b*1pt), {
              for item in o.items { paragraph(item) }
            }))
      }
    }
    if "emptyLine" in p {
      block(height: p.emptyLine * 1pt, above: 0pt, below: 0pt, sticky: true,
        breakable: false, mark(p.id, "start"))
    } else if p.id >= 0 { mark(p.id, "start") }
    if "up" in p and p.align == "both" and p.label == none and not p.tabbed and not p.spans.contains(none) {
      layout(size => {
        let content = line-content(p)
        // Avoid fitting a naturally over-wide paragraph on one compressed line.
        let compact = measure(content, width: size.width).height <= (p.up + p.down) * 1pt + 0.01pt
        let tail = p.spans.last()
        let allowance = if "value" in tail and tail.value.ends-with(" ") {measure(face(tail, " ")).width} else {0pt}
        set par(linebreaks: "simple") if compact and measure(content).width > size.width + allowance
        content
      })
    } else { line-content(p) }
    if p.id >= 0 { mark(p.id, "end") }
  })
}
#for section in doc.sections {
  set page(width: section.width * 1pt, height: section.height * 1pt,
    margin: (top: section.top * 1pt, bottom: section.bottom * 1pt,
             left: section.left * 1pt, right: section.right * 1pt))
  if "initialGap" in section { v(section.initialGap * 1pt) }
  for p in section.items {
    if p.newpage { pagebreak() }
    if "hiddenMark" in p {
      mark(p.id, "start")
      mark(p.id, "end")
    } else if "separator" in p {
      if "reserve" in p {
        block(height: p.reserve*1pt, above: 0pt, below: 0pt,
          breakable: false, mark(p.id, "start"))
      } else { mark(p.id, "start") }
      if "sectionBoundary" not in p { pagebreak() }
      mark(p.id, "end")
    } else if "cells" in p {
      // Direction places the first logical column on the correct side.
      set text(dir: if p.rtl {rtl} else {ltr})
      let edge = if "noHorizontalEdges" in p {0} else {0.25}
      block(width: 100%, above: 0pt, below: 0pt,
        inset: (left: p.x * 1pt, right: p.tail * 1pt),
        table(columns: p.widths.map(w => w * 1pt),
          inset: 3pt,
          stroke: if "noHorizontalEdges" in p {none} else {0.5pt},
        ..p.cells.map(cell => {
          let before = cell.at("topRule", default: edge) * 1pt
          let after = cell.at("bottomRule", default: edge) * 1pt
          let pad = if "calibrate" in doc {(x: 3pt, top: before, bottom: after)} else {3pt}
          table.cell(colspan: cell.span, inset: pad, {
            let body = {
              for para in cell.items { paragraph(para) }
              if "cellGap" in cell.items.last() { v(cell.items.last().cellGap * 1pt) }
            }
            if "minimum" in cell {
              // An explicit outside rule surrounds the content minimum.
              let outer = "topRule" in cell or "bottomRule" in cell
              let inset = if outer {0pt} else {before + after}
              grid(columns: (1fr, 0pt), body,
                box(width: 0pt, height: calc.max(0pt, cell.minimum * 1pt - inset)))
            } else { body }
          })
        })))
    } else {
      paragraph(p)
      if p.endBreak { pagebreak() }
    }
  }
}
