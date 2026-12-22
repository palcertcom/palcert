"""Synthetic tests for the private, standalone acceptance server."""

import hashlib
import secrets

import pytest
from fastapi.testclient import TestClient

import phase3_stage
from tests.pdf.test_formatting import book

ORIGIN = "http://127.0.0.1:8787"


@pytest.fixture
def stage(tmp_path):
    (tmp_path / "index.html").write_text(
        """<html dir="rtl"><p class="privacy">offline</p></html>""", encoding="utf-8"
    )
    password = secrets.token_urlsafe()
    with TestClient(
        phase3_stage.create_app(tmp_path, password, 8787, False), base_url=ORIGIN
    ) as client:
        assert client.get("/").status_code == 401
        assert client.get("/", headers={"authorization": "Basic ?"}).status_code == 401
        client.auth = ("stage", password)
        yield client


def headers(data):
    return {
        "origin": ORIGIN,
        "x-palcert-consent": "stage-v1",
        "content-type": "application/pdf",
        "x-source-sha256": hashlib.sha256(data).hexdigest(),
    }


@pytest.mark.parametrize("language", ["ar", "en"])
def test_stage_real_worker(stage, language):
    data = book(printed="2")
    assert "engineConsent" in stage.get("/").text
    result = stage.post("/inspect/" + language, content=data, headers=headers(data))
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    body = result.json()
    assert body["sha256"] == hashlib.sha256(data).hexdigest()
    assert body["pages"] == 3
    assert body["countDividers"] is (language != "ar")
    assert "Sample" not in result.text and "measurements" not in body
    if language == "en":
        assert body["issues"]["INDEX_PAGE"] == [1]
    assert stage.get("/analysis/pdf/capabilities").status_code == 404


def test_guardrails(stage, monkeypatch):
    data = book()
    path = "/inspect/en"
    for key, value, code in [
        ("origin", "https://example.invalid", 403),
        ("x-palcert-consent", "", 403),
        ("content-type", "application/json", 415),
        ("x-source-sha256", "0" * 64, 400),
        ("host", "example.invalid", 400),
    ]:
        r = stage.post(path, content=data, headers={**headers(data), key: value})
        assert r.status_code == code
    assert stage.post("/inspect/other", content=data, headers=headers(data)).status_code == 415
    invalid = b"%PDF-invalid"
    assert stage.post(path, content=invalid, headers=headers(invalid)).status_code == 422
    monkeypatch.setattr(phase3_stage, "LIMITS", phase3_stage.PdfLimits(max_bytes=2))
    assert stage.post(path, content=data, headers=headers(data)).status_code == 413


def test_reject_mixed_storage(tmp_path):
    (tmp_path / "manuscript.pdf").touch()
    with pytest.raises(ValueError, match="dedicated"):
        phase3_stage.create_app(tmp_path, secrets.token_urlsafe(), 8787)
