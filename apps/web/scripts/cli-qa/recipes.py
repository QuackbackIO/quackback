"""Reproduce two issue tracker samples without an account.

Run in a disposable network namespace with only loopback, as in README.md.
Inputs are the public Linear export guide and Octokit's GitHub GraphQL schema.
"""

import argparse
import csv
import hashlib
import json
import socket
import ssl
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import graphql
from bs4 import BeautifulSoup

SAMPLES = Path(__file__).resolve().with_name("recipes")
OCTOKIT = "50f341397d0141b476032a7d33f932a20f51cb65bdd3524e0f5b775a9d5b2bc7"


def check_linear(path):
    doc = BeautifulSoup(path.read_bytes(), "html.parser")
    with (SAMPLES / "linear.csv").open(encoding="utf-8", newline="") as stream:
        header, first, second = csv.reader(stream, strict=True)
    assert len(header) == len(first) == len(second) == 29
    matches = sum(
        e.get_text(strip=True).split(", ") == header for e in doc.select("em")
    )
    assert matches >= 1, (
        "Check the current Linear export instructions and sample header"
    )
    assert header == list(
        json.loads((SAMPLES / "linear.map.json").read_text())["columns"]
    )
    return {"columns": len(header), "headerMatches": matches, "rows": 2}


def issue(number, author, title, body):
    return {
        "id": f"I_synthetic{number}",
        "number": number,
        "url": f"https://example.invalid/synthetic/validation/issues/{number}",
        "state": "OPEN",
        "author": author,
        "createdAt": f"2024-03-0{number}T00:00:00Z",
        "title": title,
        "body": body,
    }


def check_github(path):
    raw = path.read_bytes()
    assert hashlib.sha256(raw).hexdigest() == OCTOKIT, (
        "Expected @octokit/graphql-schema@16.0.0"
    )
    schema = graphql.build_schema(raw.decode())
    graphql.assert_valid_schema(schema)
    user = {"__typename": "User", "name": "Sam", "login": "sam", "id": "U_example"}
    bot = {"__typename": "Bot", "login": "checks"}
    pages = [
        [
            issue(
                4, user, "Remember filters", "Save the date range.\nReuse each Monday."
            ),
            issue(3, bot, "Generated", "Automation"),
            issue(2, None, "Deleted author", "Unknown attribution"),
        ],
        [issue(1, user, "Keyboard navigation", "Press ⏎ to submit")],
    ]
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            assert self.path == "/api/graphql"
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            variables = request["variables"]
            assert (
                variables["owner"] == "synthetic" and variables["repo"] == "validation"
            )
            assert variables["states"] == ["OPEN"]
            cursor = variables.get("endCursor")
            assert cursor in (None, "next")
            page = int(cursor is not None)
            seen.append(page)
            assert len(pages[page]) <= variables["limit"] <= 4
            issues = {
                "totalCount": 4,
                "nodes": pages[page],
                "pageInfo": {
                    "hasNextPage": not page,
                    "endCursor": "done" if page else "next",
                },
            }
            result = graphql.graphql_sync(
                schema,
                request["query"],
                root_value={"repository": {"hasIssuesEnabled": True, "issues": issues}},
                variable_values=variables,
            )
            assert not result.errors, result.errors
            content = json.dumps(result.formatted).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

    with (
        tempfile.TemporaryDirectory() as home,
        HTTPServer(("127.0.0.1", 443), Handler) as server,
    ):
        key, cert = Path(home) / "test.key", Path(home) / "test.pem"
        subprocess.run(
            [
                "openssl",
                "req",
                "-new",
                "-nodes",
                "-x509",
                "-subj",
                "/CN=127.0.0.1",
                "-addext",
                "subjectAltName=IP:127.0.0.1",
                "-keyout",
                key,
                "-out",
                cert,
                "-days",
                "1",
            ],
            check=True,
            stderr=subprocess.DEVNULL,
        )
        ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(cert, key)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def gh(*args):
            return subprocess.check_output(
                ["gh", *args],
                env={
                    "HOME": home,
                    "PATH": "/usr/bin:/bin",
                    "GH_HOST": "127.0.0.1",
                    "GH_CONFIG_DIR": home,
                    "GH_ENTERPRISE_TOKEN": "local-placeholder",
                    "GH_NO_UPDATE_NOTIFIER": "1",
                    "GH_NO_EXTENSION_UPDATE_NOTIFIER": "1",
                    "GH_PROMPT_DISABLED": "1",
                    "SSL_CERT_FILE": str(cert),
                },
                cwd=home,
                stdin=subprocess.DEVNULL,
                timeout=15,
            )

        try:
            version = gh("--version").decode().split()[2]
            args = [
                "issue",
                "list",
                "--repo",
                "synthetic/validation",
                "--state",
                "open",
                "--limit",
                "4",
                "--json",
                "id,number,title,body,author,createdAt,state,url",
            ]
            nested = json.loads(gh(*args))
            selected = json.loads(
                gh(*args, "--jq", (SAMPLES / "github.jq").read_text())
            )
        finally:
            server.shutdown()
            thread.join()
    assert seen == [0, 1, 0, 1]
    assert [i["number"] for i in nested] == [4, 3, 2, 1]
    assert nested[1]["author"]["is_bot"]
    assert [i["id"] for i in selected] == ["I_synthetic4", "I_synthetic1"]
    for name, data in [("github.raw.json", nested), ("github.json", selected)]:
        assert data == json.loads((SAMPLES / name).read_bytes()), name
    return {
        "gh": version,
        "schema": "16.0.0",
        "schemaSha256": OCTOKIT,
        "queries": len(seen),
        "issues": len(nested),
        "selected": len(selected),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("linear", type=Path)
    parser.add_argument("schema", type=Path)
    args = parser.parse_args()
    if not __debug__ or [name for _, name in socket.if_nameindex()] != ["lo"]:
        parser.error("Use normal Python with only loopback available. See README.md.")
    print(
        json.dumps(
            {
                "linear": check_linear(args.linear),
                "github": check_github(args.schema),
                "files": {
                    p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in sorted(SAMPLES.iterdir())
                    if p.is_file()
                },
            },
            indent=2,
        )
    )
