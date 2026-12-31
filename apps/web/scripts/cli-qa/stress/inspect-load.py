"""Benchmark offline import inspect on Linux with the installed CLI and synthetic inputs."""

import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import time
import zipfile

PACKAGE = Path(__file__).resolve().parents[5] / "packages/cli"


def check(ok, label):
    if not ok:
        raise ValueError(label)


def table(path, size, lines=False):
    header = ("source_id", "title", "content", "author_name", "vote_count")
    with path.open("w", encoding="utf-8", newline="") as f:
        if not lines:
            writer = csv.writer(f)
            writer.writerow(header)
        for i in range(size):
            row = (f"{i:010}", f"Request {i}", 'A, "B"\n第二行', "Synthetic", i % 20)
            if lines:
                record = dict(zip(header, row, strict=True))
                f.write(json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n")
            else:
                writer.writerow(row)


def write_docs(path, size):
    # Fix the timestamp so repeated measurements have identical ZIP bytes.
    with zipfile.ZipFile(path, mode="x", compression=zipfile.ZIP_DEFLATED) as archive:
        for i in range(size):
            name = f"guides/{i}.md"
            text = (
                f"# Guide {i}\n\nAfter **step {i}**, see [next](./{(i + 1) % size}.md) "
                f"and [previous](./{(i - 1) % size}.md).\n\nUse \x60value-{i}\x60 in the address field.\n"
            )
            info = zipfile.ZipInfo(name, date_time=(2025, 1, 1, 0, 0, 0))
            archive.writestr(info, text.encode(), compress_type=zipfile.ZIP_DEFLATED)


def generate(folder):
    cases = []
    for kind, sizes in [
        ("csv", (100, 10000, 100000, 100001)),
        ("jsonl", (100000, 100001)),
        ("zip", (100, 1000, 10000, 10001)),
    ]:
        limit = 10000 if kind == "zip" else 100000
        for size in sizes:
            path = folder / f"input-{size}.{kind}"
            if kind == "zip":
                write_docs(path, size)
            else:
                table(path, size, kind == "jsonl")
            cases.append(
                dict(
                    kind=kind, size=size, over=size > limit, file=path.name,
                    bytes=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                    samples=[],
                )
            )
    return cases


def launch(args, env, home):
    # wait4 gives the peak resident set for this child only. Avoid the shared
    # high water mark of getrusage(RUSAGE_CHILDREN), which includes npm.
    with tempfile.TemporaryFile(dir=home) as out, tempfile.TemporaryFile(dir=home) as err:
        start = time.monotonic()
        with subprocess.Popen(
            args, env=env, cwd=home, stdin=subprocess.DEVNULL, stdout=out, stderr=err
        ) as child:
            try:
                while True:
                    pid, status, usage = os.wait4(child.pid, os.WNOHANG)
                    if pid == child.pid:
                        child.returncode = os.waitstatus_to_exitcode(status)
                        break
                    if time.monotonic() - start > 180:
                        raise TimeoutError("inspection exceeded 180 seconds")
                    time.sleep(0.001)
            except BaseException:
                child.kill()
                raise
            measurement = {
                "wallMs": round((time.monotonic() - start) * 1000, 2),
                "cpuMs": round((usage.ru_utime + usage.ru_stime) * 1000, 2),
                "peakKiB": usage.ru_maxrss,
            }
        check(err.tell() == 0, "unexpected stderr")
        out.seek(0)
        lines = out.readlines()
        check(len(lines) == 1, "expected exactly one JSON line")
        return child.returncode, json.loads(lines[0]), measurement


def measure(case, home, cli, env):
    kind = case["kind"]
    size = case["size"]
    label = f"{kind} {size}"
    reader = {"csv": "csv", "jsonl": "json", "zip": "markdown"}[kind]
    status, result, measurement = launch(
        ["node", cli, "import", "inspect", home / case["file"], "--from", reader,
         "--no-input", "--json"], env, home,
    )
    check(result["schemaVersion"] == 1, label + " envelope")
    if case["over"]:
        check(status == 11 and result["error"]["code"] == "incomplete_scan", label + " limit")
        check(result["data"] is None, label + " partial data")
    else:
        check(status == 0 and result["error"] is None and result["meta"]["offline"], label + " exit")
        data = result["data"]
        unit = "articles" if kind == "zip" else "posts"
        inv = data["inventory"]
        check(inv[unit] == size, label + " row count")
        check(data["readiness"] == dict(unit=unit, ready=size, review=0, blocked=0), label + " readiness")
        if kind == "zip":
            check(inv["internalLinks"] == 2 * size and inv["categories"] == 1, label + " links")
        else:
            check(inv["historicalVotes"] == (size // 20) * 190, label + " votes")
    case["samples"].append(measurement)


def run(home, rounds, seed):
    env = {
        "PATH": os.environ["PATH"], "HOME": str(home), "TMPDIR": str(home),
        "XDG_CONFIG_HOME": str(home / "config"), "TZ": "UTC", "LANG": "C.UTF-8", "CI": "true",
    }
    version = json.loads((PACKAGE / "package.json").read_bytes())["version"]
    archive = PACKAGE / "out" / f"quackback-cli-{version}.tgz"
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    check(digest == Path(str(archive) + ".sha256").read_text().split()[0], "CLI digest mismatch")
    subprocess.run(
        ["npm", "install", "--offline", "--no-update-notifier", "--ignore-scripts",
         "--no-audit", "--no-fund", "--cache", home / "npm", "--prefix", home / "client", archive],
        env=env, cwd=home, timeout=60, check=True, stdout=subprocess.DEVNULL,
    )
    cli = home / "client/node_modules/@quackback/cli/dist/quackback.js"
    node = subprocess.check_output(["node", "--version"], cwd=home, env=env, text=True).strip()
    cases = generate(home)
    rng = random.Random(seed)
    for i in range(rounds):
        for case in rng.sample(cases, len(cases)):
            measure(case, home, cli, env)
        print(f"Passed round {i + 1} of {rounds}", flush=True)
    return dict(version=version, sha256=digest, node=node, seed=seed, rounds=rounds, cases=cases)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--seed", type=int, default=141)
    parser.add_argument("--report", type=Path, required=True)
    opts = parser.parse_args()
    check(1 <= opts.rounds <= 100, "expected 1 to 100 rounds")
    check(sys.platform == "linux", "requires Linux wait4 RSS measurements")
    check(not opts.report.exists(), "new report path required")
    with tempfile.TemporaryDirectory(prefix="qb-inspect-") as folder:
        report = run(Path(folder), opts.rounds, opts.seed)
    fd = os.open(opts.report, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as dest:
        json.dump(report, dest, indent=2)
        dest.write("\n")
