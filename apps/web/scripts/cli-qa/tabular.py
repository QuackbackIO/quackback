"""Cross-check the installed CLI with Python's CSV and JSON writers offline.

Use python3 tabular.py after bun run cli:pack. A client wrapper lets the
same files exercise another OS or architecture on the test host.
"""

import argparse
import csv
import hashlib
import io
import json
import os
import subprocess
import tempfile
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[4] / "packages/cli"
FIELDS = ("id", "title", "body", "author_name", "vote_count", "is_public")


def row(i, public):
    return [
        f"{i:08d}",
        f'🦆 item | {i:05d}, "Q" \t row; {i}',
        f'Text:\n"quoted", body\tdata; | test\r\nx 帮助 {i}\\',
        "François ぱと",
        i % 20,
        public,
    ]


def documents():
    for delimiter, label in (
        (",", "CSV"),
        (";", "semicolon"),
        ("|", "pipe"),
        ("\t", "TSV"),
    ):
        for end, style in (("\r\n", "CRLF"), ("\n", "LF"), ("\r", "CR")):
            for quote, kind in ((csv.QUOTE_MINIMAL, "minimal"), (csv.QUOTE_ALL, "all")):
                content = io.StringIO(newline="")
                writer = csv.writer(
                    content, delimiter=delimiter, lineterminator=end, quoting=quote
                )
                writer.writerow(FIELDS)
                for i in range(157):
                    writer.writerow(row(i, i % 7 != 0))
                for prefix, encoding in (("", "no BOM"), ("\ufeff", "BOM")):
                    name = f"{label} {style} {kind} {encoding}"
                    yield (
                        name,
                        "tsv" if delimiter == "\t" else "csv",
                        prefix + content.getvalue(),
                        157,
                        23,
                    )

    def record(i, count):
        if count == 151:
            return dict(zip(FIELDS, row(i, i % 7 != 0), strict=True))
        return {
            "id": f"{i:09d}",
            "title": f"Request {i}",
            "authorName": "A",
            "voteCount": i % 20,
            "isPublic": i % 10 != 0,
            "body": 'time 14:35:00 "data": {}',
        }

    for fmt in ("JSON", "JSONL", "NDJSON"):
        for n, review in ((151, 22), (100_000, 10_000)):
            lines = (
                json.dumps(record(i, n), ensure_ascii=False, separators=(",", ":"))
                for i in range(n)
            )
            body = (
                "[" + ",".join(lines) + "]"
                if fmt == "JSON"
                else "\r\n".join(lines) + "\r\n"
            )
            yield f"{fmt} {n}", fmt.lower(), "\ufeff" + body, n, review


def run(home, node):
    version = json.loads((PACKAGE / "package.json").read_bytes())["version"]
    archive = PACKAGE / "out" / f"quackback-cli-{version}.tgz"
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != Path(str(archive) + ".sha256").read_text().split()[0]:
        raise ValueError("CLI tarball digest mismatch. Run bun run cli:pack again.")
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(home),
        "USERPROFILE": str(home),
        "TMPDIR": str(home),
        "LANG": "C.UTF-8",
        "NO_COLOR": "1",
        "CI": "true",
        "TZ": "UTC",
    }

    def command(*args, timeout=60):
        return subprocess.run(
            args,
            cwd=home,
            env=env,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            check=True,
        ).stdout

    platform, arch, runtime = json.loads(
        command(
            node,
            "-p",
            "JSON.stringify([process.platform,process.arch,process.version])",
        )
    )
    command(
        "npm",
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--cache",
        home / "npm",
        "--prefix",
        home / "client",
        archive,
    )
    cli = home / "client/node_modules/@quackback/cli/dist/quackback.js"
    folder = home / "Éxport 007_会議 🦆"
    folder.mkdir()
    report = {
        "version": version,
        "sha256": digest,
        "client": {"platform": platform, "arch": arch, "node": runtime},
        "items": [],
    }
    for label, extension, text, count, restricted in documents():
        path = folder / ("in." + extension)
        payload = text.encode("utf-8")
        path.write_bytes(payload)
        reader = "csv" if extension in ("csv", "tsv") else "json"
        response = json.loads(
            command(
                node,
                cli,
                "import",
                "inspect",
                path,
                "--from",
                reader,
                "--json",
                timeout=180,
            )
        )
        path.unlink()
        data = response["data"]
        actual = (
            response["error"],
            response["meta"]["offline"],
            data["inventory"]["posts"],
            data["inventory"]["historicalVotes"],
            data["issueCounts"]["restricted_record"],
            data["readiness"],
        )
        votes = sum(i % 20 for i in range(count))
        expected = (
            None,
            True,
            count,
            votes,
            restricted,
            {
                "unit": "posts",
                "ready": count - restricted,
                "review": restricted,
                "blocked": 0,
            },
        )
        if actual != expected:
            raise ValueError(f"{label} failed. Expected {expected}, got {actual}")
        report["items"].append(
            {
                "label": label,
                "reader": reader,
                "records": count,
                "review": restricted,
                "votes": votes,
                "inputSha256": hashlib.sha256(payload).hexdigest(),
            }
        )
        if len(report["items"]) % 12 == 0:
            print("Passed", len(report["items"]), "formats", flush=True)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client", type=Path, help="Node wrapper on this host")
    parser.add_argument("--report", type=Path, help="New JSON results file")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="quackback-formats-") as temp:
        result = run(Path(temp), options.client.resolve() if options.client else "node")
    if options.report:
        with options.report.open("x", encoding="utf-8") as out:
            json.dump(result, out, indent=2)
            out.write("\n")
    print(
        len(result["items"]),
        "formats passed with",
        sum(i["records"] for i in result["items"]),
        "input records",
        result["client"],
    )
