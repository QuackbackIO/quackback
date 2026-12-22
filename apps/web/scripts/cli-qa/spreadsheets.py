"""Use LibreOffice Calc to round-trip the ten fixed synthetic CSV files.

Never open user documents. All input comes from the small QA fixtures in this
checkout. Only delimited exports and aggregate results leave the temporary home.
"""

import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

FIXTURES = Path(__file__).resolve().parent / "fixtures"
TYPES = (
    "csv",
    "intermediate",
    "canny",
    "canny-ideas",
    "featurebase",
    "uservoice",
    "productboard",
)
FILTER = "Text - txt - csv (StarCalc)"


def table(filename, delimiter=","):
    with filename.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.reader(stream, delimiter=delimiter, strict=True))


def digest(directory):
    result = hashlib.sha256()
    for filename in sorted(directory.iterdir()):
        raw = filename.read_bytes()
        result.update(
            json.dumps([filename.name, len(raw)], separators=(",", ":")).encode()
        )
        result.update(raw)
    return result.hexdigest()


def generate(work, dest, office):
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(work),
        "TMPDIR": str(work),
        "LANG": "C.UTF-8",
        "SAL_USE_VCLPLUGIN": "svp",
        "TZ": "UTC",
    }

    def calc(*args):
        return subprocess.run(
            [
                office,
                "-env:UserInstallation=" + (work / "profile").as_uri(),
                "--headless",
                "--norestore",
                "--nologo",
                *args,
            ],
            cwd=work,
            env=env,
            check=True,
            capture_output=True,
            text=True,
            timeout=90,
        ).stdout

    version = re.search(r"LibreOffice (\d+(?:\.\d+)+)", calc("--version"))
    assert version, "Need LibreOffice Calc"
    result = {"libreOffice": version.group(1), "inputs": {}, "exports": {}}
    names, original = {}, {}
    files = work / "incoming"
    files.mkdir()
    columns = 0
    for provider in TYPES:
        source = FIXTURES / provider
        count = 0
        for path in sorted(source.glob("*.csv")):
            assert not path.is_symlink() and path.is_file()
            rows = table(path)
            assert len(rows) > 1 and all(len(r) == len(rows[0]) for r in rows)
            columns = max(columns, len(rows[0]))
            # Simulate a different column selection order for both saved views.
            key = provider + "_" + path.stem
            with (files / (key + ".csv")).open(
                "x", newline="", encoding="utf-8"
            ) as out:
                csv.writer(out).writerows(row[::-1] for row in rows)
            names[key] = (provider, path.name)
            original[key] = rows
            count += sum(map(len, rows))
        result["inputs"][provider] = {"sha256": digest(source), "cells": count}
    assert len(names) == 10

    # Force text in every column. Disable formula evaluation during import.
    # https://help.libreoffice.org/latest/en-US/text/shared/guide/csv_params.html
    text = "/".join(f"{c}/2" for c in range(1, columns + 1))
    opts = f"44,34,76,1,{text},1033,false,false,false,false,false,0,false"
    for ext, model, sheet, delim, mark in [
        ("xlsx", "Calc Office Open XML", "xl/worksheets/sheet1.xml", ";", "true"),
        ("ods", "calc8", "content.xml", "\t", "false"),
    ]:
        books, saved = work / ext, work / ("saved-" + ext)
        books.mkdir()
        saved.mkdir()
        calc(
            "--infilter=" + FILTER + ":" + opts,
            "--convert-to",
            ext + ":" + model,
            "--outdir",
            books,
            *sorted(files.glob("*.csv")),
        )
        for name in names:
            with ZipFile(books / (name + "." + ext)) as archive:
                assert sheet in archive.namelist()
        output = (
            f"{ord(delim)},34,76,1,,1033,false,true,true,false,false,0,false,{mark}"
        )
        calc(
            "--convert-to",
            "csv:" + FILTER + ":" + output,
            "--outdir",
            saved,
            *sorted(books.glob("*." + ext)),
        )
        for name, (provider, relative) in names.items():
            file = saved / (name + ".csv")
            raw = file.read_bytes()
            assert raw.startswith(b"\xef\xbb\xbf") == (mark == "true")
            rows = [row[::-1] for row in table(file, delim)]
            assert rows == original[name], f"Calc changed cells in {ext} {name}"
            folder = dest / ext / provider
            folder.mkdir(parents=True, exist_ok=True)
            (folder / relative).write_bytes(raw)
        result["exports"][ext] = {s: digest(dest / ext / s) for s in TYPES}

    # A control saved with numeric inference must differ. The CLI cannot recover
    # leading zeroes once a spreadsheet has replaced the original ID.
    control = work / "control.csv"
    control.write_text("ID,Name\n0007,First\n0008,Second\n")
    unsafe = work / "inferred"
    unsafe.mkdir()
    calc(
        "--infilter="
        + FILTER
        + ":44,34,76,1,,1033,false,true,false,false,false,0,false",
        "--convert-to",
        "csv:" + FILTER + ":44,34,76,1,,1033,false,true,true",
        "--outdir",
        unsafe,
        control,
    )
    assert [r[0] for r in table(unsafe / control.name)[1:]] == ["7", "8"]
    result["inferredIdsChanged"] = 2
    result["files"] = len(names)
    result["cells"] = sum(v["cells"] for v in result["inputs"].values())
    (dest / "checked.json").write_text(json.dumps(result, indent=2) + "\n")
    print(
        "LibreOffice",
        result["libreOffice"],
        "checked",
        result["files"],
        "tables and",
        result["cells"],
        "cells per format. Numeric control dropped leading zeroes.",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="New private output directory")
    args = parser.parse_args()
    if not __debug__:
        parser.error("Run without Python optimization so assertions are enabled.")
    office = shutil.which("soffice")
    if not office:
        parser.error("Install LibreOffice Calc for this optional test.")
    os.umask(0o077)
    dest = args.directory.resolve()
    dest.mkdir()
    with tempfile.TemporaryDirectory(prefix="qb-sheet-") as tmp:
        generate(Path(tmp), dest, office)


if __name__ == "__main__":
    main()
