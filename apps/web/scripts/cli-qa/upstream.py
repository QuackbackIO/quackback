# /// script
# requires-python = ">=3.11"
# dependencies = ["beautifulsoup4==4.15.0", "jsonschema==4.26.0", "openapi-schema-validator==0.9.0", "PyYAML==6.0.5", "mkdocs==1.6.1", "markdownify==1.2.2"]
# ///
"""Build a public reference corpus and verify local synthetic formats independently.

Run explicitly with uv run upstream.py NEW_DIRECTORY. No workspace access.
Use --offline-replay with --expanded and a reviewed evidence file for a
local recheck of generated data. This option never refreshes upstream schemas.
The full check needs three local reference ZIPs in --cache. It downloads
missing supplier schemas, templates and public documentation examples.
No downloaded project scripts, plugins, configuration or markup are executed.
"""

import argparse
import csv
import gzip
import hashlib
import io
import json
import re
import tarfile
import tempfile
import urllib.request
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import unquote
from uuid import UUID

import yaml
from bs4 import BeautifulSoup
from jsonschema import Draft7Validator, Draft202012Validator
from markdownify import markdownify
from mkdocs.commands.build import build
from mkdocs.config import load_config
from openapi_schema_validator import OAS30ReadValidator

FIXTURES = Path(__file__).resolve().parent / "fixtures"
# The non-supplier comparison archives stay outside the source tree.
# Check integrity before reading files and also check the source revision.
LOCAL_ARCHIVES = {
    "notion.zip": "fda2dc6c3b96e2fc5826e477d3c66d2816507aa37771b7c48b29f0ddf464dce2",
    "confluence.zip": "f29d1b2449906559df1de7a9ea84aea673fc856557165e46540a0fc80bdef7e7",
    "notion-exports.zip": "49b23b7008fa1fc0ee646a5c22e00c5d9c5128fedb800f8425b61602cb8668f4",
}

# provider, supplier project (None for local samples), revision, subtree
PROJECTS = [
    ("mintlify", "mintlify/starter", "a2a0734226962cc0533d73d90843af25dd725847", ""),
    (
        "gitbook",
        "GitbookIO/demo-docs-gitbook",
        "467a764c30f037f3e25c72d5cf2abf8bea8e19af",
        "",
    ),
    (
        "fern",
        "fern-api/docs-starter",
        "9f48cd3e280dabfba951bd30c991fe316b1ef377",
        "fern/",
    ),
    (
        "readme",
        "readmeio/rdme",
        "a2b5b2f8e2c93ccf228139e70c86f92aacc0571f",
        "test/__fixtures__/docs/existing-docs/",
    ),
    (
        "mkdocs",
        "mkdocs/mkdocs",
        "2862536793b3c67d9d83c33e0dd6d50a791928f8",
        "mkdocs/tests/integration/unicode/",
    ),
    (
        "notion",
        None,
        "ac5b7965d4c67d4e17cbf494b4f22c8e97cd20d9",
        "tests/fixtures/sample_export/",
    ),
    (
        "confluence",
        None,
        "e59e26b69f37eca2ac0025aade5d5313bc877681",
        "test/assets/page1/",
    ),
    (
        "intercom",
        "intercom/Intercom-OpenAPI",
        "466933b97d60b89a5e0376e20f86c4d1b2ad6b12",
        "descriptions/2.18/",
    ),
]
REFERENCE = {
    "gitbook-site.yaml": "https://api.gitbook.com/gitbook-docs.yaml",
    "mint-schema.json": "https://mintlify.com/docs.json",
    "fern-schema.json": "https://schema.buildwithfern.dev/docs-yml.json",
    "docusaurus.tgz": "https://registry.npmjs.org/create-docusaurus/-/create-docusaurus-3.10.2.tgz",
    "mint-status.mdx": "https://raw.githubusercontent.com/mintlify/docs/45c4fc6bf6c89328d03049bbb579a1ec84b2f9d2/status.mdx",
    "hs-get.html": "https://developer.helpscout.com/docs-api/articles/get/",
    "hs-list.html": "https://developer.helpscout.com/docs-api/articles/list/",
    "zd.html": "https://developer.zendesk.com/api-reference/help_center/help-center-api/articles/",
    "zd-trans.html": "https://developer.zendesk.com/api-reference/help_center/help-center-api/translations/",
    "crisp-reference.html": "https://docs.crisp.chat/references/rest-api/v1/",
    "crisp.html": "https://help.crisp.chat/en/article/how-to-migrate-to-the-new-knowledge-base-api-1arno3l/",
    "canny.html": "https://help.canny.io/en/articles/3889198-exporting-feedback",
    "featurebase.html": "https://help.featurebase.app/en/articles/8012244-exporting-requests",
    "uservoice.json": "https://help.uservoice.com/api/v2/help_center/en-us/articles/360035485693.json",
    "productboard.html": "https://support.productboard.com/hc/en-us/articles/360056354854-Exporting-your-feedback-into-a-CSV",
}
PINNED = {
    # GitBook serves a changing schema at a single address. Keep the earlier
    # reviewed snapshot valid for offline replay and check each new digest.
    "gitbook-site.yaml": {
        "02f6c1de955d0fd05e0cbe8fc2e4c803afdc7f3d809ba861679d9c25582c5ebf",
        "7412daa1074a0796a1679f74eec8c33fab349f983c90c9ebde5af3b01a975d1d",
    },
    "mint-status.mdx": {
        "601a19bf129a48d08e25e7b2fe48ad7c625f896a56cbbaeea98c5645ac01b034",
    },
    "docusaurus.tgz": {
        "49c322e8e0a2763948d3390d8074ebb93542baf3d3f39db922dc1050459687c2",
    },
}


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def put(folder, path, raw):
    require(
        all(
            re.fullmatch(r"[^/\\:\x00]+", s) and s not in {".", ".."}
            for s in path.split("/")
        ),
        "Invalid archive path",
    )
    target = folder / path
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as f:
        f.write(raw)


def download(cache, name, url):
    path = cache / name
    if not path.is_file():
        req = urllib.request.Request(
            url, headers={"User-Agent": "Quackback-compatibility-check/1.0"}
        )
        with urllib.request.urlopen(req, timeout=60) as res:
            raw = res.read(50_000_001)
            require(0 < len(raw) <= 50_000_000, "Unexpected archive size")
        put(cache, name, raw)
    raw = path.read_bytes()
    if name in PINNED:
        require(sha(raw) in PINNED[name], "Unexpected source digest for " + name)
    return raw


def json_body(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def document(raw):
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return BeautifulSoup(raw, "html.parser")


def example(raw, key, container):
    for code in document(raw).select("pre"):
        body = code.get_text().removeprefix("// Status 200 OK").strip()
        try:
            value = json.loads(body)
        except ValueError:
            continue
        if (
            isinstance(value, dict)
            and key in value
            and isinstance(value[key], container)
        ):
            return value
    raise ValueError("Missing documented example for " + key)


def project_files(raw, src, commit, prefix):
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        require(archive.comment.decode() == commit, "Upstream revision mismatch")
        require(
            sum(entry.file_size for entry in archive.infolist()) < 250_000_000,
            "Unexpected archive size",
        )
        for entry in archive.infolist():
            name = entry.filename.partition("/")[2]
            if entry.is_dir() or not name.startswith(prefix):
                continue
            name = name[len(prefix) :]
            if name.startswith(".github/") or name in {
                ".gitignore",
                "LICENSE",
                "AGENTS.md",
                "CLAUDE.md",
            }:
                continue
            if src == "mintlify" and name == "README.md":
                continue
            if src == "intercom" and name != "api.intercom.io.yaml":
                continue
            yield name, archive.read(entry)


def article_validator(contract):
    spec = yaml.safe_load(contract)
    response = spec["paths"]["/articles"]["get"]["responses"]["200"]["content"][
        "application/json"
    ]
    validator = OAS30ReadValidator(
        {**response["schema"], "components": spec["components"]}
    )
    sample = response["examples"]["successful"]["value"]
    return validator, sample


def verify_intercom(contract, root):
    validator, sample = article_validator(contract)
    validator.validate(sample)
    require(
        not validator.is_valid({**sample, "data": 42}),
        "Invalid Intercom example was accepted",
    )
    for page in sorted((FIXTURES / "intercom").glob("*.json")):
        data = json.loads(page.read_bytes())
        validator.validate(data)
        require(data["pages"]["page"] > 0 and data["data"], "Empty Intercom page")
    put(root / "intercom", "list.json", json_body(sample))


def local_archive(cache, name):
    source = cache / name
    require(
        source.is_file() and source.stat().st_size <= 50_000_000,
        f"Provide the reviewed {name} in --cache before running the public sample suite.",
    )
    raw = source.read_bytes()
    require(sha(raw) == LOCAL_ARCHIVES[name], f"Unexpected archive digest for {name}")
    return raw


def exported_archives(root, cache, log):
    commit = "fa9444a188459f227b07ec121ad03d26bd6b301a"
    src = local_archive(cache, "notion-exports.zip")
    cases = {
        "Notion.Test.Export.zip": ("notionmarkdown", 281),
        "notion-testspace.zip": ("notionhtml", 10),
    }
    for path, original in project_files(src, "notion-exports", commit, "tests/notion/"):
        if path not in cases:
            continue
        case, count = cases[path]
        log["projects"][case] = {
            "archive": "notion-exports.zip",
            "commit": commit,
            "subtree": "tests/notion/" + path,
            "sha256": sha(original),
        }
        put(root.parent / "archives", case + ".zip", original)
        with zipfile.ZipFile(io.BytesIO(original)) as outer:
            parts = outer.infolist()
            require(
                len(parts) == 1
                and parts[0].filename.endswith("-Part-1.zip")
                and parts[0].file_size < 500000,
                "Unexpected Notion parts",
            )
            archive = outer.read(parts[0])
        put(root.parent / "archives", case + "-inner.zip", archive)
        with zipfile.ZipFile(io.BytesIO(archive)) as entries:
            require(
                len(entries.infolist()) == count
                and sum(e.file_size for e in entries.infolist()) < 1000000,
                "Unexpected Notion export",
            )
            for entry in entries.infolist():
                if not entry.is_dir():
                    put(root / case, entry.filename, entries.read(entry))
    # An explicit, external conversion for ONE reviewed Confluence page.
    # Refuse unexpected attachments and content that cannot be represented.
    source = "JavaScript_9273401.html"
    markup = document((root / "confluence" / source).read_bytes())
    title = markup.select_one("#title-text").get_text(" ", strip=True)
    body = markup.select_one("#main-content")
    require(
        title == "11. My article : JavaScript"
        and {n.name for n in body.find_all()}
        == {"span", "li", "h2", "strong", "p", "ul"},
        "Unexpected Confluence page",
    )
    # The HTML contains an entity-encoded directory placeholder. Preserve
    # it as text when the Markdown consumer parses the result.
    md = (
        markdownify(str(body), heading_style="ATX", bullets="-")
        .strip()
        .replace("<", r"\<")
    )
    require(
        re.findall(r"\w+", body.get_text(" ", strip=True)) == re.findall(r"\w+", md),
        "Lost text in converted page",
    )
    put(
        root / "confluencepage",
        "JavaScript_9273401.md",
        ("# " + title + "\n\n" + md + "\n").encode(),
    )
    log["projects"]["confluencepage"] = {
        **log["projects"]["confluence"],
        "converted": source,
        "using": "markdownify 1.2.2",
    }


def extract(root, cache, log):
    for src, repo, commit, prefix in PROJECTS:
        if repo:
            url = f"https://codeload.github.com/{repo}/zip/{commit}"
            raw = download(cache, src + ".zip", url)
        else:
            raw = local_archive(cache, src + ".zip")
        source = {"repo": repo} if repo else {"archive": src + ".zip"}
        log["projects"][src] = {**source, "commit": commit, "subtree": prefix}
        for name, body in project_files(raw, src, commit, prefix):
            if src == "intercom":
                verify_intercom(body, root)
            else:
                put(root / src, name, body)
    data = {name: download(cache, name, url) for name, url in REFERENCE.items()}
    log["references"] = {
        key: {"url": REFERENCE[key], "sha256": sha(v)} for key, v in data.items()
    }
    with tarfile.open(fileobj=io.BytesIO(data["docusaurus.tgz"])) as tar:
        for entry in tar:
            if entry.isfile() and re.fullmatch(
                r"package/templates/(?:classic/(?:sidebars\.js|docusaurus\.config\.js)|shared/(?:docs|static)/.+)",
                entry.name,
            ):
                put(
                    root / "docusaurus",
                    entry.name.split("/", 3)[3],
                    tar.extractfile(entry).read(),
                )
    put(
        root / "helpscout",
        "detail.json",
        json_body(example(data["hs-get.html"], "article", dict)),
    )
    put(
        root / "zendesk",
        "zd.json",
        json_body(example(data["zd.html"], "articles", list)),
    )
    put(
        root / "zendesk",
        "zd-trans.json",
        json_body(example(data["zd-trans.html"], "translations", list)),
    )
    put(
        root / "crisp",
        "tree.json",
        json_body(example(data["crisp.html"], "tree_path", str)),
    )
    put(root / "mintpage", "status.mdx", data["mint-status.mdx"])
    exported_archives(root, cache, log)
    return data


def verify_contracts(root, refs):
    for src, file in (("mint", "mintlify/docs.json"), ("fern", "fern/docs.yml")):
        schema = json.loads(refs[src + "-schema.json"])
        validator = Draft7Validator(schema)
        candidate = yaml.safe_load((FIXTURES / file).read_bytes())
        validator.validate(candidate)
        # Negative control. This must reject a configuration with invalid navigation.
        require(
            not validator.is_valid({**candidate, "navigation": 42}),
            src + " schema control failed",
        )
    mkdocs = load_config(config_file=str(FIXTURES / "mkdocs/mkdocs.yml"), strict=True)
    require(
        mkdocs.site_name == "Workspace" and len(mkdocs.nav) == 2, "Bad MkDocs config"
    )
    # Compare names with real sample objects, independently of CLI aliases.
    for src, file, key, sample in [
        ("zendesk", "articles.json", "articles", "zd.json"),
        ("zendesk", "translations.json", "translations", "zd-trans.json"),
        ("helpscout", "02-detail.json", "article", "detail.json"),
    ]:
        example_data = json.loads((root / src / sample).read_bytes())[key]
        test_data = json.loads((FIXTURES / src / file).read_bytes())[key]
        if isinstance(example_data, list):
            example_data = example_data[0]
            fields = example_data.keys() - {"user_segment_id"}
        else:
            fields = example_data.keys()
            test_data = [test_data]
        for row in test_data:
            for label in fields:
                require(label in row, f"{src} missing {label}")
                reference = example_data[label]
                if reference is not None and row[label] is not None:
                    require(
                        type(reference) is type(row[label]),
                        f"{src} wrong type for {label}",
                    )
    # The Help Scout list example contains ellipsis placeholders. Compare
    # the complete first reference object and require a matching detail.
    sample = document(refs["hs-list.html"]).select_one("pre").get_text()
    item = json.JSONDecoder().raw_decode(
        sample.split('"items":', 1)[1].split("[", 1)[1].lstrip()
    )[0]
    obj = json.loads((FIXTURES / "helpscout/01-list.json").read_bytes())["articles"]
    require(obj["count"] == len(obj["items"]) == 1, "Bad Help Scout count")
    require(item.keys() == obj["items"][0].keys(), "Help Scout list shape changed")
    require(
        obj["items"][0]["id"]
        == json.loads((FIXTURES / "helpscout/02-detail.json").read_bytes())["article"][
            "id"
        ],
        "Help Scout detail mismatch",
    )
    reference = document(refs["crisp-reference.html"]).get_text(" ", strip=True)
    for term in [
        "tree_path string",
        "content string Content file body",
        "format enum[string] Metadata format",
        "published boolean",
        "hidden boolean",
        "featured boolean",
    ]:
        require(term in reference, "Check Crisp field " + term)
    paths = set()
    for line in (FIXTURES / "crisp/joined.jsonl").read_text().splitlines():
        page = json.loads(line)
        require(re.fullmatch(r"[\w/-]+\.md", page["tree_path"]), "Bad Crisp tree path")
        require(
            page["metadata"]["format"] == "articles"
            and page["metadata"]["title"]
            and page["content"],
            "Incomplete Crisp page",
        )
        require(
            all(
                isinstance(page["metadata"]["state"][k], bool)
                for k in ("published", "hidden", "featured")
            )
            and ("url" not in page or page["metadata"]["state"]["published"]),
            "Invalid saved publication state",
        )
        paths.add((page["tree_path"], page["locale"]))
    require(len(paths) == 2, "Missing Crisp locale")
    docs = {
        key: document(refs[key + ".html"]).get_text(" ", strip=True).casefold()
        for key in ["canny", "featurebase", "productboard"]
    }
    uv_article = json.loads(refs["uservoice.json"])["article"]
    require(uv_article["id"] == 360035485693, "Unexpected UserVoice reference")
    uv = document(uv_article["body"].encode())
    uv_fields = {
        row.get_text(" ", strip=True).split(":", 1)[0].strip()
        for row in uv.select("li")
    }
    require(
        "Ideas & Voters Export" in uv.get_text(" ", strip=True),
        "Missing UserVoice export definitions",
    )
    header_checks = {}
    for src in (
        "canny",
        "canny-ideas",
        "featurebase",
        "productboard",
        "uservoice",
        "csv",
        "intermediate",
        "people",
    ):
        for f in sorted((FIXTURES / src).glob("*.csv")):
            with f.open(newline="", encoding="utf-8-sig") as file:
                header, *rows = csv.reader(file, strict=True)
            require(
                rows
                and len(header) == len(set(header))
                and all(len(r) == len(header) for r in rows),
                src + " CSV mismatch",
            )
            if src in ("canny", "productboard"):
                for name in header:
                    needle = rf"(?<!\w){re.escape(name.casefold())}(?!\w)"
                    require(
                        re.search(needle, docs[src]),
                        f"{src} missing documented field {name}",
                    )
            if src == "uservoice":
                require(
                    set(header) <= uv_fields,
                    "Undocumented UserVoice fields: " + str(set(header) - uv_fields),
                )
                require(
                    all(
                        row[header.index("Moderation State")].lower()
                        in {"approved", "published"}
                        for row in rows
                    ),
                    "Bad UserVoice moderation state",
                )
            if src == "canny-ideas":
                # The chosen view determines headers. Only a semantic field
                # list is published. The two identifiers here are custom fields.
                for name in header:
                    if name in {"External ID", "Submitted By"}:
                        continue
                    label = (
                        "description" if name == "Idea Description" else name.casefold()
                    )
                    require(label in docs["canny"], "Check Canny view " + label)
            if src == "featurebase":
                # The historical feedback export named these columns. Its former
                # URL now redirects to the Requests reference, which describes
                # most column meanings without promising their exact labels.
                fields = {
                    "Post Title": "title",
                    "Post Content": "plain-text description",
                    "Upvote Count": "upvote count",
                    "Creation Date": "creation date",
                    "Author Name": "author details",
                    "Tags": "tags",
                    "Post URL": "link",
                    "Author ID": "id",
                    "Author’s Picture URL": "profile picture url",
                    "Author’s Email": "email",
                    "Board Name": "board name",
                    "Status": "status",
                    "ETA": "eta",
                    "Associated MRR": "associated monthly spend",
                    "Custom Field: Platform": "custom field:",
                }
                require(set(header) == fields.keys(), "Featurebase field change")
                for name, label in fields.items():
                    require(
                        re.search(rf"(?<!\w){re.escape(label)}(?!\w)", docs[src]),
                        "Check Featurebase " + name,
                    )
                require(
                    "requester count" in docs[src], "Verify Featurebase upvote meaning"
                )
            if src in (
                "canny",
                "canny-ideas",
                "featurebase",
                "productboard",
                "uservoice",
            ):
                words = docs.get(src if src != "canny-ideas" else "canny", "")
                extra = [
                    name
                    for name in header
                    if not (
                        name in uv_fields
                        if src == "uservoice"
                        else re.search(
                            rf"(?<!\w){re.escape(name.casefold())}(?!\w)", words
                        )
                    )
                ]
                header_checks[src] = {
                    "fields": len(header),
                    "labelMatches": len(header) - len(extra),
                    "semanticOrCustom": extra,
                }
    # Only structure is claimed for exports without machine-readable contracts.
    for file in (FIXTURES / "notion").rglob("*.md"):
        require(re.search(r" [a-f0-9]{32}$", file.stem), "Unexpected Notion ID suffix")
    notion = {f.stem.split(" ")[-1] for f in (root / "notion").rglob("*.md")}
    require(
        all(re.fullmatch("[a-f0-9]{32}", s) for s in notion), "Notion example mismatch"
    )
    for folder in [root / "confluence", FIXTURES / "confluence", FIXTURES / "html"]:
        index = BeautifulSoup((folder / "index.html").read_text(), "html.parser")
        require(index.title and index.find("a", href=True), "Missing HTML export index")
    for line in (FIXTURES / "json/posts.jsonl").read_text().splitlines():
        require(
            all(isinstance(v, (int, str)) for v in json.loads(line).values()),
            "Not a flat JSON record",
        )

    return header_checks


def rendered_examples(output, cache):
    # Public HTML changes independently of Git revisions. Test document shape
    # and record per-download digests instead of freezing script nonces.
    specs = json.loads(Path(__file__).with_name("public-pages.json").read_bytes())
    report = {}
    for name, spec in specs.items():
        raw = download(cache, "site-" + name + ".html", spec["url"])
        if raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)
        require(
            len(raw) <= 1024 * 1024 and raw.decode("utf-8"),
            "Page exceeds website limits",
        )
        tree = document(raw)
        require(
            tree.select_one(spec["selector"])
            and tree.h1
            and spec["title"] in tree.h1.get_text(" ", strip=True),
            "Check current " + name + " HTML structure",
        )
        body = tree.select_one(spec["selector"])
        code = []
        if spec["status"] == "draft":
            for block in body.select("pre"):
                for hidden in block.select("template, [hidden], [aria-hidden=true]"):
                    hidden.decompose()
                for br in block.select("br"):
                    br.replace_with("\n")
                code.append(sha(block.get_text().removesuffix("\n").encode()))
        report[name] = {
            "url": spec["url"],
            "sha256": sha(raw),
            "bytes": len(raw),
            "code": code,
        }
        put(output / "rendered", name + ".html", raw)
    put(output / "rendered", "manifest.json", json_body(report))
    return report


def fingerprint(folder):
    digest = hashlib.sha256()
    # Match the CLI's lexical UTF-16 order of slash-separated relative paths.
    # Path objects compare one component at a time, which would put a Notion
    # subdirectory before its parent article when the names share a stem.
    files = (f for f in folder.rglob("*") if f.is_file())
    for file in sorted(
        files, key=lambda f: f.relative_to(folder).as_posix().encode("utf-16be")
    ):
        raw = file.read_bytes()
        name = file.relative_to(folder).as_posix()
        digest.update(
            json.dumps(
                [name, len(raw)], ensure_ascii=False, separators=(",", ":")
            ).encode()
        )
        digest.update(raw)
    return digest.hexdigest()


def build_mkdocs(source):
    # Feed only the static name, files and navigation to MkDocs.
    # Do not run arbitrary source plugins, themes, hooks or configuration.
    body = yaml.safe_load((source / "mkdocs.yml").read_bytes())
    with tempfile.TemporaryDirectory() as directory:
        config = load_config(
            config_file=io.BytesIO(b"{}"),
            docs_dir=str((source / "docs").resolve()),
            site_dir=directory,
            site_name=body["site_name"],
            nav=body["nav"],
            plugins=[],
            strict=True,
        )
        build(config)
        pages = len(list(Path(directory).rglob("topic-*/index.html")))
        require(pages == 500, "MkDocs build did not produce 500 topic pages")
    return pages


def check_projects(path, refs):
    """Check the same mixed-repository selections as the installed CLI."""
    book = path / "gitbook-project"
    site = yaml.safe_load((book / "gitbook-docs.yaml").read_bytes())
    spec = yaml.safe_load(refs["gitbook-site.yaml"])
    Draft202012Validator.check_schema(spec)
    validator = Draft202012Validator(spec)
    validator.validate(site)
    (space,) = site["site"]["structure"]
    require(space["type"] == "space", "Missing default GitBook space")
    invalid = {**space, "content": {"directory": 17}}
    require(
        not validator.is_valid({"site": {**site["site"], "structure": [invalid]}}),
        "Invalid GitBook directory passed validation",
    )
    directory = book / space["content"]["directory"]
    require(directory == book / "space", "Unexpected GitBook directory")
    config = yaml.safe_load((directory / ".gitbook.yaml").read_bytes())
    root = directory / config["root"]
    require(root == directory / "manual", "Unexpected GitBook content root")
    structure = config["structure"]
    require(
        structure["summary"] == "guide.md", "Expected a custom GitBook navigation file"
    )
    paths = re.findall(r"\]\(([^)]+)\)", (root / "guide.md").read_text())
    require(
        paths == [structure["readme"], "details.md"]
        and paths[0] == "overview.md"
        and all((root / item).is_file() for item in paths),
        "GitBook project navigation mismatch",
    )
    handbook = path / "mkdocs-project"
    settings = yaml.safe_load((handbook / "mkdocs.yml").read_bytes())
    require(settings["docs_dir"] == "manual", "Unexpected MkDocs content root")
    with tempfile.TemporaryDirectory() as tmp:
        # Only pass the known static keys. No project plugins, templates or hooks.
        config = load_config(
            config_file=io.BytesIO(b"{}"),
            docs_dir=str((handbook / "manual").resolve()),
            site_dir=tmp,
            plugins=[],
            strict=True,
            **{
                key: settings[key]
                for key in ("site_name", "nav", "exclude_docs", "draft_docs")
            },
        )
        build(config)
        pages = {
            file.relative_to(tmp).as_posix(): file.read_bytes()
            for file in Path(tmp).rglob("*.html")
        }
        require(
            set(pages) - {"404.html"} == {"index.html", "details.tmp/index.html"}
            and all(b"EXCLUDED_BODY" not in page for page in pages.values()),
            "Unexpected MkDocs pages",
        )
    return {
        "gitbook": {
            "pages": len(paths),
            "sha256": fingerprint(book),
            "invalidDirectoryRejected": True,
        },
        "mkdocs": {
            "pages": len(pages.keys() - {"404.html"}),
            "sha256": fingerprint(handbook),
            "strictBuild": True,
        },
    }


def read_lines(path):
    with path.open(encoding="utf8") as stream:
        for line in stream:
            yield json.loads(line)


def check_navigation(src, folder, pages):
    # Compare generated sidebar membership with real files, without evaluating JS.
    if src == "docusaurus":
        module = (folder / "sidebars.js").read_text().removeprefix("export default ")
        entries = json.loads(module)["guide"]
    elif src == "readme":
        categories = yaml.safe_load((folder / "_order.yaml").read_bytes())
        require(categories == ["Synthetic"], "Missing ReadMe category")
        category = folder / categories[0]
        entries = yaml.safe_load((category / "_order.yaml").read_bytes())
        for page in pages:
            require(page.parent == category, "ReadMe page outside the category")
            raw = page.read_text()
            require(raw.startswith("---\n"), "Missing ReadMe front matter")
            front, body = raw.removeprefix("---\n").split("\n---\n", 1)
            title = yaml.safe_load(front).get("title")
            require(
                isinstance(title, str)
                and title
                and body.startswith("# " + title + "\n"),
                "ReadMe front matter needs a title matching the generated article",
            )
    elif src == "mintlify":
        entries = json.loads((folder / "docs.json").read_bytes())["navigation"][
            "pages"
        ][0]["pages"]
    elif src == "fern":
        section = yaml.safe_load((folder / "docs.yml").read_bytes())["navigation"][0]
        entries = [Path(item["path"]).stem for item in section["contents"]]
        require(
            all((folder / item["path"]).is_file() for item in section["contents"]),
            "Broken Fern page path",
        )
    elif src == "gitbook":
        paths = re.findall(r"\]\(([^)]+)\)", (folder / "SUMMARY.md").read_text())
        config_path = folder / ".gitbook.yaml"
        config = (
            yaml.safe_load(config_path.read_bytes()) if config_path.exists() else {}
        )
        first = config.get("structure", {}).get("readme", "README.md")
        require(paths and paths[0] == first, "Missing GitBook first page")
        require(
            all((folder / href).is_file() for href in paths), "Broken GitBook page path"
        )
        entries = [Path(href).stem for href in paths]
    elif src == "mkdocs":
        config = yaml.safe_load((folder / "mkdocs.yml").read_bytes())
        entries = [Path(next(iter(item.values()))).stem for item in config["nav"]]
    else:
        return 0
    require(
        entries == sorted(p.stem for p in pages),
        "Unexpected sidebar order or omissions for " + src,
    )
    return len(entries)


def check_bulk(path, refs):
    # These are article detail extracts or joins. They do not purport to be
    # single vendor responses when multiple pages or locales are combined.
    zendesk = path / "zendesk"
    parents = json.loads((zendesk / "articles.json").read_bytes())
    ids = {r["id"] for r in parents}
    require(
        len(parents) == len(ids) == 2500
        and all(
            isinstance(r["id"], int) and r["body"] and r["user_segment_ids"]
            for r in parents
        ),
        "Bad Zendesk article join",
    )
    children = list(read_lines(zendesk / "translations.jsonl"))
    require(
        len(children) == len({r["id"] for r in children}) == 5000,
        "Duplicate Zendesk translations",
    )
    require(
        {(r["source_id"], r["locale"]) for r in children}
        == {(i, k) for i in ids for k in ("en-us", "fr")}
        and all(r["source_type"] == "Article" and r["body"] for r in children),
        "Missing Zendesk locale",
    )
    hs = path / "helpscout"
    pages = set()
    listed = {}
    require(
        "Max pageSize is 100"
        in document(refs["hs-list.html"]).get_text(" ", strip=True),
        "Review Help Scout page limits",
    )
    for file in hs.glob("list-*.json"):
        group = json.loads(file.read_bytes())["articles"]
        require(
            len(group["items"]) == 100
            and group["pages"] == 25
            and group["count"] == 2500,
            "Unexpected Help Scout page size",
        )
        pages.add(group["page"])
        for row in group["items"]:
            require(
                row["id"] not in listed and re.fullmatch("[a-f0-9]{24}", row["id"]),
                "Bad Help Scout ID",
            )
            listed[row["id"]] = row
    require(
        pages == set(range(1, 26)) and len(listed) == 2500, "Missing Help Scout pages"
    )
    for obj in read_lines(hs / "z-details.jsonl"):
        row = obj["article"]
        expected = listed.pop(row["id"])
        require(
            all(row[k] == expected[k] for k in row.keys() & expected.keys())
            and row["text"],
            "Mismatched Help Scout detail",
        )
    require(not listed, "Missing Help Scout details")
    crisp = set()
    for item in read_lines(path / "crisp/joined.jsonl"):
        key = (item["tree_path"], item["locale"])
        require(
            key not in crisp
            and key[0].endswith(".md")
            and item["content"]
            and item["metadata"]["format"] == "articles",
            "Bad Crisp join",
        )
        crisp.add(key)
        if item["metadata"]["state"]["published"]:
            require(
                UUID(item["entity_id"]).version == 4
                and item["url"].startswith("https://"),
                "Missing Crisp article ID or URL",
            )
    require(
        len(crisp) == 5000
        and {p for p, k in crisp if k == "en"} == {p for p, k in crisp if k == "fr"},
        "Crisp locale mismatch",
    )

    def table(name):
        with (path / "people" / (name + ".csv")).open(
            encoding="utf8", newline=""
        ) as file:
            return list(csv.DictReader(file, strict=True))

    people = table("people")
    companies = table("companies")
    links = table("memberships")
    require(
        len(people)
        == len({p["email"] for p in people})
        == len({p["id"] for p in people})
        == 40000,
        "Invalid people",
    )
    require(
        len(companies)
        == len({c["domain"] for c in companies})
        == len({c["id"] for c in companies})
        == 10000,
        "Invalid companies",
    )
    require(
        len(links) == len({(r["person_id"], r["company_id"]) for r in links}) == 50000
        and {r["person_id"] for r in links} == {p["id"] for p in people}
        and {r["company_id"] for r in links} == {c["id"] for c in companies},
        "Invalid memberships",
    )
    html = {}
    for file in (path / "html").glob("*.html"):
        page = document(file.read_bytes())
        require(
            page.h1 and page.title and page.article.p.get_text() == "Café & tea.",
            "Invalid HTML fixture",
        )
        html[file.name] = page.article.a["href"]
    current = "0.html"
    seen = set()
    while current not in seen:
        seen.add(current)
        current = html[current]
    require(
        current == "0.html" and len(seen) == len(html) == 5000, "Invalid HTML links"
    )
    return {
        "zendeskArticles": len(ids),
        "zendeskTranslations": len(children),
        "helpScoutDetailPairs": 2500,
        "crispLocalePairs": len(crisp) // 2,
        "people": len(people),
        "companies": len(companies),
        "memberships": len(links),
        "htmlLinks": len(seen),
    }


def check_selections(path, shapes):
    # Cross-check data generated for the installed CLI with separate parsers.
    # Compare these digests with the actual --scale and --platforms reports.
    batches = json.loads((path / "selections.json").read_bytes())
    require(len(batches) == 223, "Expected 220 full selections and 3 replays")
    stats = {
        "digests": [],
        "postRows": 0,
        "postIds": 0,
        "dates": 0,
        "links": 0,
        "articles": 0,
        "built": 0,
        "navEntries": 0,
    }
    supported = {
        "csv": ("source_id", "created_at"),
        "intermediate": ("id", "created_at"),
        "canny": ("Post URL", "Date created"),
        "canny-ideas": ("External ID", "Created Date"),
        "featurebase": ("Post URL", "Creation Date"),
        "uservoice": ("Idea ID", "Created Timestamp"),
        "productboard": ("uuid", "created_at"),
        "json": ("source_id", "created_at"),
    }
    # Derive the expected totals from the actual source columns, independently
    # of the JS generator, CLI mappings and stored rows. Only the five formats
    # with a vote field contribute to the historical vote total.
    vote_field = {
        "csv": "vote_count",
        "json": "vote_count",
        "intermediate": "vote_count",
        "uservoice": "Votes",
        "canny": "Score (Total Votes)",
    }
    email_field = {
        "csv": "author_email",
        "json": "author_email",
        "intermediate": "author_email",
        "uservoice": "Idea Creator Email Address",
        "featurebase": "Author’s Email",
        "productboard": "user_email",
    }
    status_field = {
        "csv": "status",
        "json": "status",
        "intermediate": "status",
        "uservoice": "Public Status Name",
        "featurebase": "Status",
        "canny": "Post Status",
        "canny-ideas": "Status",
    }
    stats.update(historicalVotes=0, historicalProfiles=0, plannedInWeekOne=0)
    records = {}
    documents = {}
    for index, batch in enumerate(batches):
        src = batch["type"]
        require(
            batch["path"] == f"{src}-{index}" and re.fullmatch("[a-z-]+", src),
            "Unexpected selection name",
        )
        folder = path / batch["path"]
        stats["digests"].append(fingerprint(folder))
        if batch["kind"] == "post":
            file = next(folder.iterdir())
            if file.suffix == ".json":
                posts = json.loads(file.read_bytes())
            elif file.suffix == ".jsonl":
                posts = [json.loads(line) for line in file.read_text().splitlines()]
            else:
                with file.open(encoding="utf-8-sig", newline="") as rows:
                    posts = list(csv.DictReader(rows, strict=True))
                require(
                    all(None not in p and None not in p.values() for p in posts),
                    "Ragged CSV",
                )
                if src not in ("csv", "intermediate"):
                    with next((FIXTURES / src).glob("*.csv")).open(
                        encoding="utf8"
                    ) as sample:
                        require(
                            list(posts[0]) == next(csv.reader(sample)),
                            src + " label drift",
                        )
            identity, timestamp = supported[src]
            unique = {p[identity] for p in posts}
            require(len(unique) == 500 and all(unique), "Expected 500 stable IDs")
            stats["postRows"] += len(posts)
            if src == "uservoice":
                require(
                    len(posts) == 625
                    and len(
                        {(r["Idea ID"], r["User ID"], r["Account ID"]) for r in posts}
                    )
                    == 625,
                    "Missing supporter accounts",
                )
            if src == "productboard":
                require(
                    all(UUID(record["uuid"]).version == 4 for record in posts),
                    "Bad note UUID",
                )
            authors = set()
            for row in posts:
                value = datetime.fromisoformat(row[timestamp])
                require(value.tzinfo is not None and value.year == 2024, "Bad time")
                stats["dates"] += 1
                key = (src, row[identity])
                votes = int(row[vote_field[src]]) if src in vote_field else 0
                require(votes >= 0, "Negative vote count")
                # Email-based historical identities are scoped to a selection.
                # Name-only sources use the post key to avoid merging namesakes.
                author = row[email_field[src]].casefold() if src in email_field else key
                status = (
                    row[status_field[src]].casefold() if src in status_field else "open"
                )
                signature = (author, status, votes, value)
                if key in records:
                    require(
                        records[key] == signature, "Conflicting replay or account row"
                    )
                    continue
                records[key] = signature
                authors.add(author)
                stats["historicalVotes"] += votes
                if (
                    status == "planned"
                    and "2024-02-01"
                    <= value.astimezone(UTC).date().isoformat()
                    <= "2024-02-07"
                ):
                    stats["plannedInWeekOne"] += 1
            stats["historicalProfiles"] += len(authors)
        else:
            pages = [
                f
                for f in folder.rglob("*")
                if f.suffix in {".md", ".mdx"} and f.name != "SUMMARY.md"
            ]
            require(len(pages) == 500, "Expected 500 articles")
            stats["navEntries"] += check_navigation(src, folder, pages)
            for file in pages:
                # Paths identify static pages within one source namespace.
                # Notion uses its exported page ID even when a page moves.
                stem = file.relative_to(folder).with_suffix("").as_posix()
                key = (src, file.stem[-32:] if src == "notion" else stem)
                digest = sha(file.read_bytes())
                if key in documents:
                    require(documents[key] == digest, "Conflicting document identity")
                documents[key] = digest
                destinations = re.findall(r"\]\(([^)]+)\)", file.read_text())
                if src == "mintlify":
                    require(
                        all(
                            re.fullmatch("/topic-[0-9]{6}", url) for url in destinations
                        ),
                        "Mintlify needs extensionless routes",
                    )
                    destinations = [url[1:] + ".mdx" for url in destinations]
                require(
                    len(destinations) == 2
                    and all(
                        (file.parent / unquote(dest)).is_file() for dest in destinations
                    ),
                    "Missing linked page",
                )
                stats["links"] += len(destinations)
                stats["articles"] += 1
                if src == "notion":
                    require(
                        re.search(r" [a-f0-9]{32}$", file.stem), "Wrong Notion suffix"
                    )
            if src in shapes:
                config = "docs.yml" if src == "fern" else "docs.json"
                shapes[src].validate(yaml.safe_load((folder / config).read_bytes()))
            if src == "mkdocs":
                stats["built"] += build_mkdocs(folder)
    stats["postIds"] = len(records)
    stats["articleIds"] = len(documents)
    require(len(documents) == 10000, "Expected 10,000 unique article identities")
    require(
        len(records) == 100001 and stats["articles"] == 10500,
        "Batch population changed",
    )
    stats["bulk"] = {
        s: fingerprint(path / s)
        for s in ("intercom", "zendesk", "helpscout", "crisp", "people", "html")
    }
    return stats


def verify_expanded(path, refs, cache):
    shapes = {
        k: Draft7Validator(json.loads(refs[t + "-schema.json"]))
        for k, t in [("mintlify", "mint"), ("fern", "fern")]
    }
    stats = check_selections(path, shapes)
    stats["projects"] = check_projects(path, refs)
    commit = next(commit for name, _, commit, _ in PROJECTS if name == "intercom")
    files = project_files(
        (cache / "intercom.zip").read_bytes(), "intercom", commit, "descriptions/2.18/"
    )
    _, source = next(files)
    validator, _ = article_validator(source)
    pages = set()
    ids = set()
    for file in (path / "intercom").glob("*.json"):
        payload = json.loads(file.read_bytes())
        validator.validate(payload)
        require(
            payload["total_count"] == 2500 and payload["pages"]["total_pages"] == 25,
            "Bad total",
        )
        pages.add(payload["pages"]["page"])
        ids.update(row["id"] for row in payload["data"])
    require(pages == set(range(1, 26)) and len(ids) == 2500, "Missing bulk data")
    stats["intercomArticles"] = len(ids)
    stats["inventoryChecks"] = check_bulk(path, refs)
    return stats


def replay_generated(path, reviewed):
    """Compare the regenerated mixed inputs with an independently reviewed set."""
    raw = reviewed.read_bytes()
    evidence = json.loads(raw)
    require(isinstance(evidence, dict), "Expected a JSON evidence object")
    proof = evidence.get("proof", evidence)
    require(
        isinstance(proof, dict) and "fixtureDigests" in proof and "expanded" in proof,
        "Supply a reviewed report bundle or provenance.json generated with --expanded",
    )
    expected = proof["expanded"]
    fixtures = {
        d.name: fingerprint(d) for d in sorted(FIXTURES.iterdir()) if d.is_dir()
    }
    require(fixtures == proof["fixtureDigests"], "The source fixtures have changed")
    # Reparse the local selections, including sidebars, dates and links. Build
    # generated MkDocs projects. The remote schema checks belong to the
    # reviewed evidence and are deliberately absent from this local result.
    actual = check_selections(path, shapes={})
    for name, value in actual.items():
        require(value == expected[name], "Independent replay mismatch for " + name)
    return {
        "mode": "offline-replay",
        "reviewedSha256": sha(raw),
        "schemaRefresh": False,
        "fixtureCount": len(fixtures),
        "expanded": actual,
    }


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--expanded", type=Path)
    parser.add_argument(
        "--offline-replay", type=Path, metavar="REVIEWED_EVIDENCE",
        help="Recheck previously reviewed synthetic inputs without downloading sources.",
    )
    args = parser.parse_args()
    if args.offline_replay and (args.cache or not args.expanded):
        parser.error("--offline-replay needs --expanded and does not use --cache")
    if not args.offline_replay:
        if not args.cache:
            parser.error(
                "Supply --cache with the local comparison archives: "
                + ", ".join(LOCAL_ARCHIVES)
            )
        try:
            for name in LOCAL_ARCHIVES:
                local_archive(args.cache, name)
        except (OSError, ValueError, AssertionError) as error:
            parser.error(str(error))
    output = args.output
    output.mkdir(parents=True, exist_ok=False)
    if args.offline_replay:
        result = replay_generated(args.expanded, args.offline_replay)
        (output / "offline.json").write_text(json.dumps(result, indent=2) + "\n")
        print("Rechecked", len(result["expanded"]["digests"]), "synthetic selections.")
        return
    cache = args.cache
    root = output / "projects"
    log = {"projects": {}}
    refs = extract(root, cache, log)
    log["headers"] = verify_contracts(root, refs)
    log["fixtureDigests"] = {
        d.name: fingerprint(d) for d in sorted(FIXTURES.iterdir()) if d.is_dir()
    }
    log["rendered"] = rendered_examples(output, cache)
    if args.expanded:
        log["expanded"] = verify_expanded(args.expanded, refs, cache)
    for key, folder in (("samples", root), ("fixtures", FIXTURES)):
        log[key] = {
            p.relative_to(folder).as_posix(): sha(p.read_bytes())
            for p in sorted(folder.rglob("*"))
            if p.is_file()
        }
    locked = json.loads(Path(__file__).with_name("upstream-lock.json").read_bytes())
    require(
        {p.split("/")[0] for p in log["samples"]} == set(locked),
        "Missing public reference",
    )
    for name, expected in locked.items():
        digest = sha(
            "".join(
                v + "  " + k.split("/", 1)[1] + "\n"
                for k, v in sorted(log["samples"].items())
                if k.startswith(name + "/")
            ).encode()
        )
        require(digest == expected, "Review changes in public sample " + name)
    (output / "provenance.json").write_bytes(json_body(log))
    print(
        "Checked",
        len(log["fixtures"]),
        "local fixture files against reference material.",
    )
    print("Prepared", len(log["samples"]), "public example files for local testing.")


if __name__ == "__main__":
    run()
