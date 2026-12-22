"""Offline acceptance of the TypeScript transfer and Python SmartFix recheck."""

import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import zipfile

from fastapi.testclient import TestClient
from app.main import create_app
from app.config import Settings
from app.smartfix.api import DOCUMENT_ID_HEADER, PLAN_SHA_HEADER
from app.smartfix.framing import decode, encode
from tests.smartfix.test_ai_formatting import doc, size, request


def predict(source, context, tamper):
    # Independent fixture authoring. No engine-generated replay is sent to the double.
    target = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(source)) as before,
        zipfile.ZipFile(target, "w") as after,
    ):
        for part in before.namelist():
            data = before.read(part)
            if part == "word/document.xml":
                data = data.replace(b'<w:sz w:val="16"/>', b'<w:sz w:val="24"/>')
                if tamper:
                    data = data.replace(b"Research", b"Changed")
            after.writestr(part, data)
    fixture = {
        "source": base64.b64encode(source).decode(),
        "proposal": base64.b64encode(target.getvalue()).decode(),
        "context": context,
        "targets": [{"ruleCode": "SIZE", "kind": "NUMBER", "value": "12"}],
    }
    result = subprocess.run(
        [
            "node",
            "--experimental-strip-types",
            str(Path(__file__).with_name("phase3-docx-transport.mjs")),
        ],
        input=json.dumps(fixture),
        capture_output=True,
        check=True,
        text=True,
        timeout=25,
        env={"PATH": os.environ["PATH"]},
    )
    response = json.loads(result.stdout)
    return base64.b64decode(response["candidate"]), response["targets"]


def run(client):
    source = doc()
    rules = [size("SIZE", "GREATER_THAN", {"type": "NUMBER", "number": 10})]
    req = request(source, rules, [])
    headers = {DOCUMENT_ID_HEADER: "phase3"}
    initial = {"rules": rules, "source": req.source.to_json(), "includeAIContext": True}
    start = client.post(
        "/smartfix/plan", content=encode(initial, source), headers=headers
    )
    assert start.status_code == 200
    context, _ = decode(start.content)
    assert not context["complete"] and context["rules"][0]["outcome"] == "FAIL"
    for tamper in [True, False]:
        candidate, targets = predict(source, context, tamper)
        envelope = {**initial, "aiTargets": targets, "candidateLength": len(candidate)}
        result = client.post(
            "/smartfix/plan",
            content=encode(envelope, source + candidate),
            headers=headers,
        )
        if tamper:
            assert 400 <= result.status_code < 500
            continue
        assert result.status_code == 200, result.status_code
        preview, plan = decode(result.content)
        assert preview["complete"]
        approved = {
            "plan": json.loads(plan),
            "planHash": result.headers[PLAN_SHA_HEADER],
            "expectedSourceSha256": req.expected_sha256,
        }
        applied = client.post(
            "/smartfix/apply", content=encode(approved, source), headers=headers
        )
        assert applied.status_code == 200
        _, output = decode(applied.content)
        assert (
            output != source
            and hashlib.sha256(source).hexdigest() == req.expected_sha256
        )
        recheck = {**initial, "source": request(output, rules, []).source.to_json()}
        last = client.post(
            "/smartfix/plan", content=encode(recheck, output), headers=headers
        )
        assert last.status_code == 200 and decode(last.content)[0]["complete"]
        print(
            "PASS synthetic bilingual DOCX: simulated transfer, rejection, replay, apply, independent recheck"
        )


if __name__ == "__main__":
    with TestClient(create_app(Settings(environment="test"))) as client:
        run(client)
