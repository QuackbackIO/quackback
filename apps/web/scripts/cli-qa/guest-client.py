"""Prepare a disposable Linux-hosted CLI test client and rehearse npm offline."""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from shlex import quote

CLI = Path(__file__).resolve().parents[4] / "packages/cli"

# Wine maps Z: to the host root. Use files for the guest's standard handles.
# A host pipe can be an unsupported device to Windows Node. Path arguments are
# translated individually, without interpreting shell commands or input data.
WINE = r"""
export WINEPREFIX="$client/prefix" WINEDEBUG=-all WINEDLLOVERRIDES='mscoree,mshtml='
export USERPROFILE="Z:${HOME//\//\\}" HOME="$client/home"
export XDG_CONFIG_HOME="$USERPROFILE\\config"
args=()
for arg in "$@"; do
  if [[ $arg == /* ]]; then arg="Z:${arg//\//\\}"; fi
  args+=("$arg")
done
umask 077
io=$(mktemp -d)
trap 'rm -f -- "$io/in" "$io/out" "$io/err"; rmdir -- "$io"' EXIT
if [[ $runtime == node && ${1:-} != -p && ! -t 0 ]]; then
  cat > "$io/in"
else
  : > "$io/in"
fi
status=0
wine "$entry" "${args[@]}" <"$io/in" >"$io/out" 2>"$io/err" || status=$?
cat "$io/out"
cat "$io/err" >&2
exit "$status"
"""


def launchers(args, client):
    for runtime in ("node", "bun"):
        binary = getattr(args, runtime).resolve(strict=True)
        text = "#!/usr/bin/env bash\nset -eu\n"
        if args.wine:
            text += (
                f"client={quote(str(client))}\nentry={quote(str(binary))}\nruntime={runtime}\n"
                + WINE
            )
        else:
            root = args.sysroot.resolve(strict=True)
            text += f'exec qemu-aarch64-static -L {quote(str(root))} {quote(str(binary))} "$@"\n'
        script = client / runtime
        script.write_text(text)
        script.chmod(0o700)


def wine_path(path):
    return "Z:" + str(path).replace("/", "\\")


def rehearse(args, client, tmp):
    package = json.loads((CLI / "package.json").read_text())
    version = package["version"]
    archive = CLI / "out" / f"quackback-cli-{version}.tgz"
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    assert digest == archive.with_suffix(".tgz.sha256").read_text().split()[0]
    node = client / "node"
    prefix, work, home, scratch = [
        tmp / name for name in ("Local apps", "lab with spaces", "home", "tmp")
    ]
    for path in (work, prefix, home, scratch):
        path.mkdir()
    shutil.copyfile(archive, work / archive.name)
    env = {
        "HOME": str(home),
        "TMPDIR": str(scratch),
        "LANG": "C.UTF-8",
        "PATH": os.environ["PATH"],
        "CI": "true",
        "NO_COLOR": "1",
        "npm_config_update_notifier": "false",
        "npm_config_offline": "true",
    }
    if args.wine:
        env.update(
            WINEPREFIX=str(client / "prefix"),
            WINEDLLOVERRIDES="mscoree,mshtml=",
            WINEDEBUG="-all",
            WINEPATH=wine_path(prefix) + ";" + wine_path(args.node.resolve().parent),
        )
    else:
        env["PATH"] = os.pathsep.join((str(client), str(prefix / "bin"), env["PATH"]))

    def run(*cmd, code=0):
        # Keep Wine's Windows shell off host pipes, too.
        with (
            tempfile.TemporaryFile() as stdin,
            tempfile.TemporaryFile() as out,
            tempfile.TemporaryFile() as err,
        ):
            res = subprocess.run(
                cmd,
                env=env,
                cwd=work,
                stdin=stdin,
                stdout=out,
                stderr=err,
                timeout=150,
                check=False,
            )
            assert res.returncode == code, (Path(cmd[0]).name, res.returncode, code)
            out.seek(0)
            return out.read().decode("utf-8").strip()

    v, system, arch = json.loads(
        run(
            node,
            "-p",
            "JSON.stringify([process.version,process.platform,process.arch])",
        )
    )
    assert (system, arch) == (("win32", "x64") if args.wine else ("linux", "arm64"))
    bun = json.loads(
        run(
            client / "bun",
            "--no-env-file",
            "-e",
            "console.log(JSON.stringify([process.platform,process.arch]))",
        )
    )
    assert bun == [system, arch]
    npm = args.npm_cli.resolve(strict=True)
    options = [
        "--global",
        "--offline",
        "--ignore-scripts",
        "--no-fund",
        "--no-audit",
        "--cache",
        tmp / "cache",
        "--prefix",
        prefix,
    ]
    manager = run(node, npm, "--version")
    print(system, arch, v, "npm", manager, flush=True)
    run(node, npm, "install", "./" + archive.name, *options)
    installed = (
        prefix
        / ("node_modules" if args.wine else "lib/node_modules")
        / "@quackback/cli"
    )
    shim = prefix / ("quackback.cmd" if args.wine else "bin/quackback")
    assert (
        shim.is_file()
        and json.loads((installed / "package.json").read_text())["version"] == version
    )
    shutil.copytree(installed / "examples", work / "examples")
    launcher = (
        ["wine", "cmd.exe", "/d", "/c", "quackback.cmd"] if args.wine else ["quackback"]
    )
    assert re.fullmatch(
        re.escape(version) + r" \(([0-9a-f]{12}|unknown)\)", run(*launcher, "--version")
    )

    def check(*argv, code=0):
        doc = json.loads(run(*launcher, *argv, "--json", "--no-input", code=code))
        assert doc["schemaVersion"] == 1
        if code:
            return doc["error"]
        assert doc["error"] is None
        return doc["data"]

    assert len(check("import", "sources")) == 89
    feedback = ("import", "inspect", "examples/feedback", "--report", "report.json")
    inventory = check(*feedback)["inventory"]
    assert (inventory["posts"], inventory["historicalVotes"]) == (2, 34)
    data = (work / "report.json").read_bytes()
    assert check(*feedback, code=1)["code"] == "file_exists"
    assert data == (work / "report.json").read_bytes()
    docs = check("import", "inspect", "examples/docs")["inventory"]
    assert (docs["articles"], docs["internalLinks"]) == (2, 2)
    assert check("import", "inspec", code=2)["code"] == "invalid_usage"
    assert check("boards", "list", code=3)["code"] == "credentials_required"
    if args.wine:
        (work / "receiver.cjs").write_text(
            "const r=JSON.parse(require('node:fs').readFileSync(0,'utf-8'));"
            "if(r.error || r.data.length!==89)process.exit(1); console.log('ok:'+r.data.length)"
        )
        (work / "check.cmd").write_bytes(
            b"@echo off\r\nquackback.cmd import sources --json --no-input | node.exe receiver.cjs\r\n"
        )
        assert run("wine", "cmd.exe", "/d", "/c", "check.cmd") == "ok:89"
    else:
        assert (
            run(
                "bash",
                "-eo",
                "pipefail",
                "-c",
                'quackback import sources --json --no-input | jq -er ".data|length"',
            )
            == "89"
        )
    run(node, npm, "uninstall", "@quackback/cli", *options)
    assert not os.path.lexists(shim) and not installed.exists()
    return {
        "node": v,
        "platform": system,
        "arch": arch,
        "npm": manager,
        "version": version,
        "sha256": digest,
        "shim": shim.name,
        "commands": 8,
        "verifiedPipeline": True,
        "uninstalled": True,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument(
        "--wine", action="store_true", help="Run Windows x64 binaries with Wine"
    )
    group.add_argument(
        "--sysroot", type=Path, help="ARM64 Linux runtime for qemu-aarch64-static"
    )
    for key in ("node", "bun", "npm-cli"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--report", type=Path, help="New JSON results file")
    parser.add_argument(
        "directory", type=Path, help="New private directory for the client wrappers"
    )
    args = parser.parse_args()
    if not __debug__:
        parser.error("Run without Python optimization so assertions are enabled.")
    if args.wine and args.node.name.lower() != "node.exe":
        parser.error("Supply the Windows node.exe executable.")
    os.umask(0o077)
    client = args.directory.resolve()
    client.mkdir()
    (client / "home").mkdir()
    launchers(args, client)
    with tempfile.TemporaryDirectory(prefix="install-", dir=client) as d:
        result = rehearse(args, client, Path(d))
    if args.report:
        with args.report.open("x") as f:
            json.dump(result, f, indent=2)
            f.write("\n")
    print("Install, examples, shell pipeline and uninstall passed.")


if __name__ == "__main__":
    main()
