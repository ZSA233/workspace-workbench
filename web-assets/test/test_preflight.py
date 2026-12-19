"""Only a source-adapter mismatch may stop retries, never an npm/tool/network failure."""
import importlib.util
import io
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
            transforms = recipe["source_transforms"]
            for index, code in [(0, 78), (1, 78), (1, 1), (len(transforms), 78), (0, 0)]:
                source = root / f"source-{index}-{code}"
                source.mkdir()
                if index == len(transforms) or not code:
                    for dest in recipe["copies"].values():
                        (source / dest).parent.mkdir(parents=True, exist_ok=True)
                with self.subTest(step=index, code=code), patch.object(builder.urllib.request, "urlopen") as response, \
                        patch.object(builder, "extract_source", return_value=source), \
                        patch.object(builder.subprocess, "run") as run, patch.object(builder, "package"), \
                        patch.dict(builder.os.environ, {"GITHUB_ACTIONS": "true"}), \
                        patch("sys.stderr", new_callable=io.StringIO) as errors:
                    response.return_value.__enter__.return_value.read.return_value = b""
                    def result(command, **kwargs):
                        status = code if run.call_count == index + 1 else 0
                        process = subprocess.CompletedProcess(command, status, stderr=b"source.ts: missing hook" if status else b"")
                        if kwargs.get("check"):
                            process.check_returncode()
                        return process
                    run.side_effect = result

                    def build():
                        builder.build(lock, root / f"work-{index}-{code}", root / "out")

                    if code == 78 and index < len(transforms):
                        with self.assertRaises(SystemExit) as failure:
                            build()
                        self.assertEqual(failure.exception.code, 78)
                        self.assertIn(f"::error::{transforms[index]}: source.ts: missing hook", errors.getvalue())
                    elif code:
                        self.assertRaises(subprocess.CalledProcessError, build)
                        self.assertNotIn("::error::", errors.getvalue())
                    else:
                        build()
                        self.assertEqual(run.call_args_list[len(transforms)].args[0][:2], ["npm", "ci"])
                    self.assertEqual(run.call_args_list[0].args[0][0], "node")
                    if code and index < len(transforms):
                        self.assertEqual(run.call_count, index + 1)
                        self.assertEqual(list(source.iterdir()), [])
