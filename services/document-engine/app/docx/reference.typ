// Fixed program. Inputs are data. Never evaluate document strings as markup.
#let doc = json(bytes(sys.inputs.data))
#let face(s, value) = text(font: s.font, weight: s.weight, style: s.style,
  fallback: false, size: s.size * 1pt, value)
// A separate non-document page supplies each exact face's missing glyph.
#set page(width: 6000pt, height: 800pt, margin: 30pt)
#box(width: 1pt, height: 1pt)
#for s in doc.faces { face(s, "\u{10ffff}") }
#let mark(n, edge) = context {
  let pos = here().position()
  metadata((id: n, edge: edge, page: pos.page - 1, y: pos.y.pt()))
}
#let paragraph(p) = {
  set text(dir: if p.rtl {rtl} else {ltr}, size: p.size * 1pt, hyphenate: false)
  set par(leading: p.leading * 1pt, spacing: 0pt,
    justify: p.align == "both", first-line-indent: (amount: p.first * 1pt, all: true),
    hanging-indent: p.hanging * 1pt)
  set align(if p.align == "center" {center} else if p.align == "right" {right}
    else if p.align == "left" {left} else {start})
  block(width: 100%, above: p.before * 1pt, below: p.after * 1pt,
    height: if p.fixedHeight > 0 {p.fixedHeight * 1pt} else {auto},
    sticky: p.sticky, breakable: not p.keep,
    inset: (left: p.left * 1pt, right: p.right * 1pt), {
    mark(p.id, "start")
    for s in p.spans {
      if s == none { linebreak() }
      else if "previewWidth" in s {
        box(width: s.previewWidth * 1pt, height: s.previewHeight * 1pt)
      } else { face(s, s.value) }
    }
    mark(p.id, "end")
  })
}
#for section in doc.sections {
  set page(width: section.width * 1pt, height: section.height * 1pt,
    margin: (top: section.top * 1pt, bottom: section.bottom * 1pt,
             left: section.left * 1pt, right: section.right * 1pt))
  for p in section.items {
    if p.newpage { pagebreak() }
    if "separator" in p {
      mark(p.id, "start")
      pagebreak()
      mark(p.id, "end")
    } else if "cells" in p {
      // Direction places the first logical column on the correct side.
      set text(dir: if p.rtl {rtl} else {ltr})
      table(columns: p.widths.map(w => w * 1pt), inset: 3pt, stroke: 0.5pt,
        ..p.cells.map(cell => table.cell(colspan: cell.span, {
          for para in cell.items { paragraph(para) }
        })))
    } else { paragraph(p) }
  }
}
