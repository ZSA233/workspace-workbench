"""Only a source-adapter mismatch may stop retries, never an npm/tool/network failure."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("builder", Path(__file__).resolve().parents[1] / "src/build-release.py")
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)


class PreflightTests(unittest.TestCase):
    def test_before_install_and_only_for_structural_mismatch(self):
        recipe_dir = builder.ROOT / "web-assets/recipes/paseo"
        recipe = json.loads((recipe_dir / "recipe.json").read_text())
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lock = root / "lock.json"
            commit = "a" * 40
            lock.write_text(json.dumps(dict(
                recipe="paseo", upstream_version="1.0.0", version="1.0.0-" + recipe["recipe_version"],
                source_commit=commit, source_url=f"https://codeload.github.com/getpaseo/paseo/tar.gz/{commit}",
                recipe_files={str(p.relative_to(recipe_dir)): builder.sha(p.read_bytes())
                              for p in recipe_dir.rglob("*") if p.is_file()},
            )))
            source = root / "source"
            source.mkdir()
            for code in (78, 1, 0):
                with self.subTest(code=code), patch.object(builder.urllib.request, "urlopen") as response, \
                        patch.object(builder, "extract_source", return_value=source), \
                        patch.object(builder.subprocess, "run") as run, patch.object(builder, "package"):
                    response.return_value.__enter__.return_value.read.return_value = b""
                    run.return_value = subprocess.CompletedProcess(["node"], code)

                    def build():
                        builder.build(lock, root / f"work-{code}", root / "out")

                    if code == 78:
                        with self.assertRaises(SystemExit) as failure:
                            build()
                        self.assertEqual(failure.exception.code, 78)
                    elif code:
                        self.assertRaises(subprocess.CalledProcessError, build)
                    else:
                        for dest in recipe["copies"].values():
                            (source / dest).parent.mkdir(parents=True, exist_ok=True)
                        build()
                        self.assertEqual(run.call_args_list[len(recipe['source_transforms'])].args[0][:2], ["npm", "ci"])
                    self.assertEqual(run.call_args_list[0].args[0][0], "node")
                    if code:
                        self.assertEqual(run.call_count, 1)
                        self.assertEqual(list(source.iterdir()), [])
