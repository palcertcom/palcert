"""Private loopback acceptance server. Never mounted by the production app."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import secrets
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import HTMLResponse
from fastapi.security import HTTPBasic
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.pdf.errors import PdfAnalysisError
from app.pdf.isolation import run_isolated
from app.pdf.limits import PdfLimits
from app.pdf.pagination import IUG_AR, IUG_EN

LIMITS = PdfLimits(max_bytes=50 * 1024 * 1024, max_pages=400)
AUTH = HTTPBasic(auto_error=False)


def summarize(report: dict[str, Any]) -> dict[str, Any]:
    """No manuscript text, filenames, links, local paths or provider metadata."""
    rows = report["indexChecks"]
    issues: dict[str, set[int]] = {}
    for issue in report["issues"]:
        pages = issues.setdefault(issue["code"], set())
        for hit in issue.get("locations", [issue]):
            pages.add(hit["page"])
    reviews = len(report.get("review", [])) + sum(
        len(m.get("review", [])) for m in report["measurements"]
    )
    return {
        "profile": report["profile"],
        "sha256": report["sourceSha256"],
        "pages": report["pageCount"],
        "issues": {k: sorted(v) for k, v in issues.items()},
        "reviews": reviews,
        "checked": len(rows),
        "matched": sum(row["status"] == "MATCH" for row in rows),
        "inferred": len(report["inferredNumbers"]),
        "numbering": report.get("numberingStatus"),
        "countDividers": report["numberingPolicy"]["count_dividers"],
        "conflicts": report.get("sequenceConflicts", []),
        "dividers": report.get("unresolvedDividerPages", []),
        "status": report["status"],
    }


def create_app(assets: Path, password: str, port: int, count_dividers: bool = True) -> FastAPI:
    if len(password) < 24:
        raise ValueError("Use a fresh staging password")
    if any(
        f.is_symlink()
        or not f.is_file()
        or f.name
        not in {
            "index.html",
            "style.css",
            "app.mjs",
            "engine.mjs",
            "analyze.mjs",
            "report.mjs",
            "pdf.mjs",
            "placement.mjs",
            "rewrite.worker.mjs",
            "pdf.min.mjs",
            "pdf.worker.min.mjs",
            "pdf-lib.mjs",
            "PDFJS-LICENSE.txt",
            "PDF-LIB-LICENSE.txt",
        }
        for f in assets.iterdir()
    ):
        raise ValueError("Supply a dedicated pilot build directory")
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])
    origin = f"http://127.0.0.1:{port}"
    busy = asyncio.Lock()
    html = (assets / "index.html").read_text(encoding="utf-8")
    html = html.replace("connect-src 'none'", "connect-src 'self'").replace(
        "<html dir=", '<html data-stage="private" dir='
    )
    prefix = '<p class="privacy">'
    if html.count(prefix) != 1 or 'data-stage="private"' not in html:
        raise ValueError("Unexpected pilot build")
    start = html.index(prefix)
    html = (
        html[:start]
        + '<label class="privacy"><input type="checkbox" id="engineConsent"/> '
        + "أوافق على إرسال هذا الملف ونسخته المصححة إلى محرك PalCert المحلي المعزول "
        + "للفحص دون حفظهما. عند ترك الخيار فارغاً يبقى الفحص داخل المتصفح.</label>"
        + html[html.index("</p>", start) + 4 :]
    )

    @app.middleware("http")
    async def guard(request: Request, call_next: Any) -> Response:
        try:
            credentials = await AUTH(request)
        except StarletteHTTPException:
            credentials = None
        if (
            not credentials
            or credentials.username != "stage"
            or not secrets.compare_digest(credentials.password.encode(), password.encode())
        ):
            return Response(status_code=401, headers={"WWW-Authenticate": 'Basic realm="PalCert"'})
        response: Response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = "frame-ancestors 'none'"
        return response

    @app.get("/")
    @app.get("/index.html")
    async def index() -> HTMLResponse:
        return HTMLResponse(html)

    @app.post("/inspect/{language}")
    async def inspect(language: str, request: Request) -> dict[str, Any]:
        headers = request.headers
        if headers.get("origin") != origin or headers.get("x-palcert-consent") != "stage-v1":
            raise HTTPException(403)
        if language not in {"ar", "en"} or headers.get("content-type") != "application/pdf":
            raise HTTPException(415)
        if busy.locked():
            raise HTTPException(429)
        async with busy:
            data = bytearray()
            async for part in request.stream():
                if len(data) + len(part) > LIMITS.max_bytes:
                    raise HTTPException(413)
                data.extend(part)
            digest = hashlib.sha256(data).hexdigest()
            if digest != headers.get("x-source-sha256") or b"%PDF-" not in data[:1024]:
                raise HTTPException(400)
            ar = language == "ar"
            policy = IUG_AR.model_copy(update={"count_dividers": count_dividers}) if ar else IUG_EN
            try:
                report = await run_in_threadpool(
                    run_isolated,
                    bytes(data),
                    expected_sha256=digest,
                    document_id="stage",
                    limits=LIMITS,
                    iug_ar_formatting=ar,
                    iug_en_formatting=not ar,
                    numbering=policy,
                )
            except PdfAnalysisError as exc:
                raise HTTPException(422, "Inspection failed") from exc
            if report.get("sourceSha256") != digest:
                raise HTTPException(502)
            return summarize(report)

    app.mount("/", StaticFiles(directory=assets))
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--exclude-arabic-dividers", action="store_true")
    args = parser.parse_args()
    password = secrets.token_urlsafe(32)
    print(
        f"Local session http://127.0.0.1:{args.port}/  user stage  password {password}", flush=True
    )
    uvicorn.run(
        create_app(args.assets, password, args.port, not args.exclude_arabic_dividers),
        host="127.0.0.1",
        port=args.port,
        access_log=False,
        proxy_headers=False,
    )
