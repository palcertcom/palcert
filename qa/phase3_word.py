"""Generated layout probes only. Run from services/document-engine with PYTHONPATH=."""

import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

import pikepdf
import pypdfium2 as pdfium

from app.docx.layout_preflight import inspect_template
from app.pdf.formatting import third_page_is_blank
from app.pdf.limits import PdfLimits
from tests.docx.builder import DocxBuilder, section_properties
from tests.docx.test_thesis_layout import NEW, RTL, p
from tests.docx.test_template_layout import BLANK


def sample(arabic, doctoral, natural):
    rtl = RTL if arabic else ""
    title = (
        ("دكتوراه" if doctoral else "ماجستير")
        if arabic
        else ("Doctoral" if doctoral else "Masters")
    )
    heading = "الفصل" if arabic else "Chapter"
    line = "قياس تنسيق نص تجريبي" if arabic else "Synthetic layout measurement"
    spacing = '<w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/>'
    parts = [
        p(title, rtl),
        p("Abstract", NEW),
        BLANK.replace("<w:pPr>", "<w:pPr>" + NEW),
        p(heading, NEW + rtl),
    ]
    for chapter in range(1, 6 if doctoral else 4):
        parts.append(
            p(f"{heading} {chapter}", ("" if natural else NEW) + rtl + spacing)
        )
        for row in range(36 if natural else 15):
            parts.append(p(f"{line} {row + 1}", rtl + spacing))
    return DocxBuilder(body="".join(parts) + section_properties()).build()


def probe(root):
    # An empty text run is not the paragraph mark. A missing mark size
    # must stay indeterminate. Retain this as a separate negative control.
    control = root / "unmeasurable.docx"
    control.write_bytes(
        DocxBuilder(
            body=p("A") + p("", NEW) + p("B", NEW) + section_properties()
        ).build()
    )
    assert inspect_template(control)["reason"] == "LAYOUT_EMPTY_PARAGRAPH"
    samples = {}
    for lang in ["ar", "en"]:
        for degree in ["masters", "doctoral"]:
            for flow in ["explicit", "natural"]:
                path = root / f"{lang}-{degree}-{flow}.docx"
                data = sample(lang == "ar", degree == "doctoral", flow == "natural")
                path.write_bytes(data)
                samples[path] = hashlib.sha256(data).hexdigest()
    assert len(set(samples.values())) == 8
    subprocess.run(
        [
            "soffice",
            "-env:UserInstallation=" + (root / "profile").as_uri(),
            "--headless",
            "--convert-to",
            "pdf",
            "--outdir",
            str(root),
            *map(str, samples),
        ],
        check=True,
        capture_output=True,
        timeout=180,
    )
    outcomes = []
    for path, digest in samples.items():
        report = inspect_template(path)
        repeat = inspect_template(path)
        assert repeat == report
        assert (
            report["docxSha256"]
            == hashlib.sha256(path.read_bytes()).hexdigest()
            == digest
        )
        pdf = path.with_suffix(".pdf")
        with pikepdf.open(pdf) as ref, pdfium.PdfDocument(str(pdf)) as doc:
            assert len(ref.pages) == len(doc)
            third = doc[2]
            try:
                blank = third_page_is_blank(third, PdfLimits.default())
            finally:
                third.close()
            outcomes.append(
                {
                    "sample": path.stem,
                    "engine": report["referencePageCount"],
                    "libreOffice": len(doc),
                    "thirdBlank": blank,
                    "reason": report["reason"],
                    "repeatable": True,
                    "intact": True,
                }
            )
        print(json.dumps(outcomes[-1]), flush=True)
    return all(v["engine"] == v["libreOffice"] and v["thirdBlank"] for v in outcomes)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as work:
        if not probe(Path(work)):
            raise SystemExit("Layout differences require investigation")
