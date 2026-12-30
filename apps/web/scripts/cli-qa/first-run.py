"""Rehearse the packaged README in an empty Linux home and npm prefix."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

QA = Path(__file__).resolve().parent
CLI = QA.parents[3] / "packages/cli"
COMMANDS = (
    "quackback --version",
    "quackback help import inspect",
    "quackback commands posts",
    "quackback commands posts list --json",
    "quackback import sources --search feedback",
)
WIDTHS = [40, 80, 120]


def check_install(node, archive, digest, base):
    work = base / "Export – 研究 🦆"
    prefix = base / "Local apps"
    home = base / "Clean profile"
    for directory in (work, prefix, home):
        directory.mkdir(mode=0o700)
    installed = prefix / "lib/node_modules/@quackback/cli"
    # Use npm beside the requested version of Node when available.
    path = [str(prefix / "bin"), str(node.parent), os.environ["PATH"]]
    env = {
        "PATH": os.pathsep.join(path),
        "HOME": str(home),
        "TMPDIR": str(base),
        "NO_COLOR": "1",
        "LANG": "C.UTF-8",
        "TZ": "UTC",
        "npm_config_prefix": str(prefix),
        "npm_config_cache": str(base / "empty cache"),
        "npm_config_update_notifier": "false",
    }

    def run(*args, code=0):
        result = subprocess.run(
            args,
            check=False,
            cwd=work,
            env=env,
            timeout=60,
            text=True,
            input="",
            capture_output=True,
        )
        assert result.returncode == code, (
            args,
            result.returncode,
            result.stderr[-300:],
        )
        return result.stdout

    assert node.samefile(shutil.which("node", path=env["PATH"]))
    shutil.copyfile(archive, work / archive.name)
    shutil.copytree(QA / "fixtures/canny", work / "export")
    runtime = run("node", "-v").strip()
    npm = run("npm", "-v").strip()
    flags = ["--global", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"]
    # Both the explicit prefix and the temporary HOME isolate global installs.
    run("npm", "install", *flags, "--prefix", str(prefix), "./" + archive.name)
    launcher = prefix / "bin/quackback"
    assert launcher.samefile(installed / "dist/quackback.js")
    readme = (installed / "README.md").read_text()
    assert "npm install -g @quackback/cli@next" in readme
    assert "docs/reference.md" in readme
    assert not (installed / "docs/reference.md").exists()
    reference = (CLI / "docs/reference.md").read_text()
    version = json.loads((installed / "package.json").read_text())["version"]
    assert archive.name == "quackback-cli-" + version + ".tgz"
    assert "\n".join(COMMANDS) in reference
    outputs = [run(*command.split()) for command in COMMANDS]
    build = json.loads(run("quackback", "--version", "--json"))["data"]
    assert build["version"] == version
    assert outputs[0].strip() == f"{version} ({build['commit']})"
    assert "Usage: quackback import inspect" in outputs[1]
    assert json.loads(outputs[2])["data"][0]["path"] == ["posts", "list"]
    assert json.loads(outputs[3])["data"]["effect"] == "read"
    assert any(row["id"] == "canny" for row in json.loads(outputs[4])["data"])
    bash = ["bash", "-eo", "pipefail", "-c"]
    search = run(
        *bash,
        "quackback commands --search 'top feature requests' | jq -er '.data[0].path | join(\" \")'",
    )
    assert search.strip() == "posts list"
    run(*bash, "quackback import sources | head -c 1 >/dev/null")
    for width in WIDTHS:
        shell = ["script", "-qefc"]
        resize = f"stty cols {width} rows 24; "
        help_text = run(*shell, resize + COMMANDS[1], "/dev/null")
        assert all(
            s in help_text
            for s in ["Usage: quackback import inspect", "--write-map", "--report"]
        )
        inspection = run(
            *shell,
            resize + "quackback import inspect ./export --from canny",
            "/dev/null",
        )
        assert not inspection.strip().startswith("{")
        assert all(
            s in inspection
            for s in [
                "Quackback · Import inspection",
                "Historical votes",
                "23",
                "--write-map",
            ]
        )
    cmd = "quackback import inspect ./export --from canny --write-map feedback.json --report inspection.json"
    assert cmd in reference
    result = json.loads(run(*cmd.split()))["data"]["inventory"]
    assert (result["posts"], result["historicalVotes"]) == (2, 23)
    files = [work / name for name in ("feedback.json", "inspection.json")]
    saved = [p.read_bytes() for p in files]
    assert all(p.stat().st_mode & 0o777 == 0o600 for p in files)
    error = json.loads(run(*cmd.split(), code=1))["error"]
    assert error["code"] == "file_exists" and saved == [p.read_bytes() for p in files]
    reviewed = json.loads(run(*cmd.split()[:-4], "--map", "feedback.json", "--verbose"))
    assert reviewed["data"]["inventory"]["posts"] == 2
    assert json.loads(run("quackback", "import", "inspec", "--no-input", code=2))[
        "error"
    ]["hint"]
    assert (
        json.loads(run("quackback", "boards", "list", "--no-input", code=3))["error"][
            "code"
        ]
        == "credentials_required"
    )
    run("npm", "uninstall", *flags, "--prefix", str(prefix), "@quackback/cli")
    assert not os.path.lexists(launcher) and not installed.exists()
    print(runtime, npm, "passed", flush=True)
    return {
        "node": runtime,
        "npm": npm,
        "version": version,
        "sha256": digest,
        "terminalWidths": WIDTHS,
        "standaloneCommands": len(COMMANDS),
        "checkedMap": True,
        "checkedPipes": True,
        "removed": True,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--node",
        action="append",
        type=Path,
        help="Node executable to check. Repeat to compare versions.",
    )
    parser.add_argument("--report", type=Path, help="New results file.")
    args = parser.parse_args()
    if not __debug__:
        parser.error("Run without Python optimization so assertions are enabled.")
    if not all(
        shutil.which(name) for name in ("npm", "bash", "jq", "head", "stty", "script")
    ):
        parser.error("Install npm, Bash, jq, coreutils and util-linux script.")
    if not args.node and not shutil.which("node"):
        parser.error("Supply --node or add node to PATH.")
    version = json.loads((CLI / "package.json").read_text())["version"]
    archive = CLI / "out" / f"quackback-cli-{version}.tgz"
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    assert digest == archive.with_suffix(".tgz.sha256").read_text().split()[0]
    results = []
    for node in args.node or [Path(shutil.which("node"))]:
        with tempfile.TemporaryDirectory(prefix="quackback-cli-install-") as tmp:
            results.append(check_install(node.absolute(), archive, digest, Path(tmp)))
    if args.report:
        with open(
            os.open(args.report, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w"
        ) as file:
            json.dump(results, file, indent=2)
            file.write("\n")


if __name__ == "__main__":
    main()
