"""Read an offline draft. Exercise the entire rule list and a controlled repair."""

import hashlib
import json
import sys
from pathlib import Path

from fastapi.testclient import TestClient
from app.main import create_app
from app.config import Settings
from app.smartfix.api import DOCUMENT_ID_HEADER, PLAN_SHA_HEADER
from app.smartfix.framing import decode, encode
from app.engine.evaluation.engine import DeterministicRuleEngine
from app.engine.facts.model import DocumentFactSet
from app.smartfix.service import apply_plan, parse_rules, plan_for_document, _plan_once
from tests.docx.builder import DocxBuilder, section_properties
from tests.docx.test_template_layout import BLANK
from tests.docx.test_thesis_layout import NEW, HEADING, p, table, values
from tests.docx.test_word_checks import read, index_doc
from tests.smartfix.test_ai_formatting import request


def evaluate(data, rules):
    fs = DocumentFactSet.from_json(read(data))
    definitions = [r.definition for r in parse_rules(rules)]
    measured = DeterministicRuleEngine().evaluate_all(fs, definitions)
    _, _, preview = _plan_once(request(data, rules, []))
    checked = DeterministicRuleEngine().evaluate_all(preview, definitions)
    assert [r.to_json() for r in measured] == [r.to_json() for r in checked]
    return {r.rule_code: r.outcome.value for r in measured}


def probe_transport(data, rules, subset, before, after):
    # In-process only. No provider, upload or billing. A proposal may select
    # an existing editable measurement but cannot change a read-only finding.
    with TestClient(create_app(Settings(environment="test"))) as client:
        headers = {DOCUMENT_ID_HEADER: "doc"}

        def preview(buf, rows, **extra):
            payload = {
                "rules": rows,
                "includeAIContext": True,
                "source": request(buf, rows, []).source.to_json(),
                **extra,
            }
            return client.post("/smartfix/plan", headers=headers, content=encode(payload, buf))

        response = preview(data, rules)
        assert response.status_code == 200
        context, _ = decode(response.content)
        assert not context["complete"]
        assert {r["ruleCode"]: r["outcome"] for r in context["rules"]} == before
        allowed = {r["ruleCode"] for r in context["rules"] if r["editable"]}
        assert allowed == {r["ruleCode"] for r in rules if r["autofix"] == "SAFE"}
        assert "Research" not in json.dumps(context)
        denied = preview(
            data,
            rules,
            aiTargets=[{"ruleCode": "PAGE.THIRD.BLANK", "kind": "BOOLEAN", "value": "true"}],
        )
        assert 400 <= denied.status_code < 500
        response = preview(
            data,
            subset,
            aiTargets=[{"ruleCode": "BODY.PARAGRAPH.FONT.SIZE", "kind": "NUMBER", "value": "12"}],
        )
        assert response.status_code == 200
        context, plan = decode(response.content)
        assert context["complete"]
        approval = {
            "plan": json.loads(plan),
            "planHash": response.headers[PLAN_SHA_HEADER],
            "expectedSourceSha256": hashlib.sha256(data).hexdigest(),
        }
        applied = client.post("/smartfix/apply", headers=headers, content=encode(approval, data))
        assert applied.status_code == 200
        _, copy = decode(applied.content)
        assert evaluate(copy, rules) == after
        assert decode(preview(copy, subset).content)[0]["complete"]
        assert not decode(preview(copy, rules).content)[0]["complete"]


def verify(path):
    draft = json.loads(path.read_bytes())
    assert draft["source"]["versionStatus"] == "DRAFT" and draft["version"]["versionLabel"] == "1.6"
    rules = [
        dict(rule, ruleSchemaVersion=draft["schema"]["ruleSchemaVersion"])
        for rule in draft["rules"]
    ]
    assert len({r["ruleCode"] for r in rules}) == len(rules)
    small = p("Research").replace('w:val="24"', 'w:val="20"')
    sample = (
        p("Cover")
        + p("Declaration", NEW)
        + BLANK.replace("<w:pPr>", "<w:pPr>" + NEW)
        + p("Chapter 1", NEW + HEADING)
        + small
        + p("العربية")
        + p("Table (1.1)", style="Caption")
        + table()
    )
    data = DocxBuilder(body=sample + section_properties()).build()
    digest = hashlib.sha256(data).hexdigest()
    before = evaluate(data, rules)
    assert before["PAGE.THIRD.BLANK"] == "PASS" and before["CHAPTER.START"] == "PASS"
    assert before["BODY.PARAGRAPH.FONT.SIZE"] == "FAIL" and before["TABLE.CELL.SIZE"] == "PASS"
    assert before["TABLE.CHAPTER"] == before["TABLE.SEQUENCE"] == before["TABLE.POSITION"] == "PASS"
    assert before["TOC.PRESENT"] == "FAIL" and before["INDEX.PAGES"] == "INDETERMINATE"
    assert "ERROR" not in before.values()
    # This document has no index. Never offer the full standard for paid correction.
    blocked = plan_for_document(request(data, rules, []))
    assert any(r.fixability.value != "FIXABLE" for r in blocked.rules)
    # Exercise a standalone positive control on a copy, without releasing the blocked plan.
    subset = [
        r
        for r in rules
        if r["ruleCode"]
        in ("BODY.PARAGRAPH.FONT.SIZE", "TABLE.CELL.SIZE", "PAGE.THIRD.BLANK", "TABLE.SEQUENCE")
    ]
    req = request(data, subset, [])
    approved = plan_for_document(req)
    assert len(approved.actions) == 1 and all(
        r.fixability.value == "FIXABLE" for r in approved.rules
    )
    result = apply_plan(data, req.expected_sha256, approved.to_json(), approved.hash_hex())
    assert result.manifest.integrity.mismatches() == ()
    assert set(evaluate(result.content, subset).values()) == {"PASS"}
    after = evaluate(result.content, rules)
    assert after["BODY.PARAGRAPH.FONT.SIZE"] == "PASS"
    assert all(after[k] == "PASS" for k, v in before.items() if v == "PASS")
    assert values(read(result.content), "tableCellFontSize") == values(
        read(data), "tableCellFontSize"
    )
    assert digest == hashlib.sha256(data).hexdigest()
    probe_transport(data, rules, subset, before, after)
    assert evaluate(index_doc("3"), rules)["INDEX.PAGES"] == "FAIL"
    assert evaluate(index_doc(), rules)["INDEX.PAGES"] == "PASS"
    print(
        json.dumps(
            dict(
                fullRuleCount=len(rules),
                blockedFullDelivery=True,
                positiveControl=len(subset),
                before=before,
                after=after,
                sourceIntact=True,
            )
        )
    )


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
