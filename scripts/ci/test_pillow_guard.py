"""Negative controls for the temporary ImageMath mitigation."""

from contextlib import redirect_stdout
from datetime import date
from io import StringIO
from unittest import TestCase, main

from pillow_guard import CVE, EXPIRES, PIN, check_audit


def report(name="pillow", release=PIN, finding=CVE, fixes=None):
    return {
        "dependencies": [
            {
                "name": name,
                "version": release,
                "vulns": [{"id": finding, "fix_versions": fixes or []}],
            }
        ]
    }


class AuditPolicy(TestCase):
    def test_exact_scope(self):
        before = date(2026, 12, 22)
        with redirect_stdout(StringIO()) as captured:
            check_audit(report(), 1, before)
        self.assertIn(CVE, captured.getvalue())
        extra = report()
        extra["dependencies"].append(report("other")["dependencies"][0])
        for data in (
            report("other"),
            report(release="12.0.0"),
            report(finding="other"),
            report(fixes=["13.1.0"]),
            extra,
            {"dependencies": []},
            {"dependencies": [{"skip_reason": "missing"}]},
        ):
            with self.assertRaises(SystemExit):
                check_audit(data, 1, before)
        for status in (0, 2):
            with self.assertRaises(SystemExit):
                check_audit(report(), status, before)
        with self.assertRaises(SystemExit):
            check_audit(report(), 1, EXPIRES)
        clean = report()
        clean["dependencies"][0]["vulns"] = []
        check_audit(clean, 0, before)
        with self.assertRaises(SystemExit):
            check_audit(clean, 1, before)


if __name__ == "__main__":
    main()
