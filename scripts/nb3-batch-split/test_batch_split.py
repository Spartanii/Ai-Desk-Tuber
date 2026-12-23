"""Unit tests for scripts/nb3-batch-split/batch_split.py (Issue #221)."""

import base64
import inspect
import io
import json
import pathlib
import shlex
import subprocess
import sys
import tempfile
import threading
import unittest
import unicodedata
import urllib.error
from unittest import mock

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import batch_split  # noqa: E402

HAS_IMAGING = batch_split.Image is not None and batch_split.np is not None
try:
    import cv2 as _cv2  # noqa: F401
except ModuleNotFoundError:
    HAS_CV2 = False
else:
    HAS_CV2 = True


def _png_b64(size=(16, 16), color=(255, 255, 255, 255)):
    im = batch_split.Image.new("RGBA", size, color)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _fg_png(size=(16, 16), color=(255, 255, 255, 255)):
    im = batch_split.Image.new("RGBA", size, (0, 0, 0, 0))
    im.putpixel((0, 0), color)
    return im


def _fg_png_b64(size=(16, 16), color=(255, 255, 255, 255)):
    buf = io.BytesIO()
    _fg_png(size=size, color=color).save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


class FakeResponse:
    def __init__(self, payload_dict):
        self._buf = io.BytesIO(json.dumps(payload_dict).encode("utf-8"))
        self.closed = False

    def read(self, *args):
        return self._buf.read(*args)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.closed = True
        return False


class CollectAndCliTests(unittest.TestCase):
    def test_cjk_and_unicode_filenames_do_not_collide(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            for fname in ("墨铃.png", "语核酱.png", "モーリン.png", "모링.png"):
                (root / fname).write_bytes(b"fake")
            items = batch_split.collect(root)
            names = [n for _, n in items]
            self.assertEqual(len(names), 4)
            self.assertEqual(len(set(names)), 4)
            self.assertEqual(set(names), {"墨铃", "语核酱", "モーリン", "모링"})

    def test_colliding_extensions_subpaths_and_punctuation_deduplicate(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            (root / "a").mkdir()
            for rel in (
                "foo.png",
                "foo.jpg",
                "foo-2.png",
                "a/b.png",
                "a-b.png",
                "!!!.png",
                "@@@.png",
            ):
                (root / rel).write_bytes(b"fake")
            items = batch_split.collect(root)
            names = [n for _, n in items]
            self.assertEqual(len(names), 7)
            self.assertEqual(len(set(names)), 7)
            self.assertIn("image", names)
            self.assertIn("image-2", names)

    def test_sanitize_names_that_windows_cannot_create(self):
        for stem, expected in (("???", "image"), ("CON", "_con"), ("CON.v1", "_con.v1")):
            with self.subTest(stem=stem):
                self.assertEqual(batch_split.sanitize_name([stem]), expected)

    def test_collect_skips_nested_out_root_on_reruns(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            (root / "hero.png").write_bytes(b"fake")
            out_dir = root / "out" / "split"
            (out_dir / "hero" / "raw" / "p1_body").mkdir(parents=True)
            (out_dir / "hero" / "parts").mkdir(parents=True)
            (out_dir / "hero" / "raw" / "p1_body" / "layer_0.png").write_bytes(b"fake")
            (out_dir / "hero" / "parts" / "00_background.png").write_bytes(b"fake")
            (out_dir / "hero" / "compare.jpg").write_bytes(b"fake")

            items = batch_split.collect(root, out_root=out_dir)
            self.assertEqual([n for _, n in items], ["hero"])

    def test_collect_keeps_inputs_when_chars_is_inside_out_root(self):
        with tempfile.TemporaryDirectory() as td:
            out_root = pathlib.Path(td)
            chars = out_root / "inputs"
            chars.mkdir()
            (chars / "alice.png").write_bytes(b"fake")
            items = batch_split.collect(chars, out_root=out_root)
            self.assertEqual([n for _, n in items], ["alice"])

    def test_collect_ignores_empty_exclude_tokens_and_handles_nfd(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            nfd = unicodedata.normalize("NFD", "café.png")
            (root / nfd).write_bytes(b"fake")
            (root / "hero_turnaround.png").write_bytes(b"fake")

            items = batch_split.collect(root, exclude=("turnaround", "", "   "))
            self.assertEqual([n for _, n in items], ["café"])

    def test_parse_args_flags_ordering_and_normalization(self):
        args = batch_split.parse_args(
            ["--workers", "4", "chars", "out", "--only", "MyChar, 墨铃 ", "--exclude", "turnaround,"]
        )
        self.assertEqual(args.chars, pathlib.Path("chars"))
        self.assertEqual(args.out_root, pathlib.Path("out"))
        self.assertEqual(args.workers, 4)
        self.assertEqual(args.only, {"mychar", "墨铃"})
        self.assertEqual(args.exclude, ["turnaround"])

    def test_parse_args_empty_only_matches_nothing_and_empty_exclude_skips_nothing(self):
        args = batch_split.parse_args(["chars", "out", "--only", "", "--exclude", ""])
        self.assertEqual(args.only, set())
        self.assertEqual(args.exclude, [])

    def test_parse_args_rejects_non_positive_workers_and_missing_args(self):
        for bad_argv in ([], ["only_one"], ["chars", "out", "--workers", "0"], ["chars", "out", "--workers", "-2"]):
            with self.assertRaises(SystemExit) as ctx:
                with mock.patch("sys.stderr", new_callable=io.StringIO):
                    batch_split.parse_args(bad_argv)
            self.assertEqual(ctx.exception.code, 2, f"Expected exit 2 for {bad_argv}")

    def test_cli_help_exits_cleanly_zero(self):
        proc = subprocess.run(
            [sys.executable, "-B", str(SCRIPT_DIR / "batch_split.py"), "--help"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("--workers", proc.stdout)

    def test_pass_label_extracts_tag_from_sha256_dir_and_preserves_direct_tag(self):
        sha = "a" * 64
        self.assertEqual(batch_split._pass_label(pathlib.Path("out/hero/raw/p1_body") / sha), "p1_body")
        self.assertEqual(batch_split._pass_label(pathlib.Path("/tmp/test/p2_face")), "p2_face")
        self.assertEqual(batch_split._pass_label(pathlib.Path("/") / sha), sha)
        self.assertEqual(batch_split._pass_label(pathlib.Path(sha)), sha)

    def test_parse_args_supports_out_alias_part_flags_and_rejects_removed_rear_hair(self):
        ns = batch_split.parse_args(
            ["master.png", "--out", "out_dir", "--part", "back_hair", "--prompt", "fill hidden nape"]
        )
        self.assertEqual(ns.chars, pathlib.Path("master.png"))
        self.assertEqual(ns.out_root, pathlib.Path("out_dir"))
        self.assertEqual(ns.part, "back_hair")
        self.assertEqual(ns.prompt, "fill hidden nape")
        self.assertIsNone(ns.box)
        self.assertIsNone(ns.layer)

        ns2 = batch_split.parse_args(
            ["master.png", "out_dir", "--part", "mouth_cavity", "--box", "10,20,30,40", "--layer", "gen.png"]
        )
        self.assertEqual(ns2.box, (10.0, 20.0, 30.0, 40.0))
        self.assertEqual(ns2.layer, pathlib.Path("gen.png"))

        self.assertNotIn("corrected", inspect.signature(batch_split.process).parameters)
        self.assertIn("part", batch_split.PROMPTS)
        self.assertIn("{part_id}", batch_split.PROMPTS["part"])
        self.assertIn("{instruction}", batch_split.PROMPTS["part"])

        bad_argvs = [
            ["master.png", "out_dir", "--rear-hair", "corrected.png"],
            ["master.png", "out_dir", "--out", "out_dir2"],
            ["master.png", "out_dir", "--prompt", "orphan"],
            ["master.png", "out_dir", "--box", "1,2,3,4"],
            ["master.png", "out_dir", "--layer", "gen.png"],
            ["master.png", "out_dir", "--part", "back_hair"],
            ["master.png", "out_dir", "--part", "back_hair", "--prompt", "   "],
            ["master.png", "out_dir", "--part", "../escape", "--prompt", "x"],
            ["master.png", "out_dir", "--part", "mouth", "--box", "1,2,0,4", "--prompt", "x"],
            ["master.png", "out_dir", "--part", "mouth", "--box", "1,2,3", "--prompt", "x"],
        ]
        for bad in bad_argvs:
            with self.subTest(bad=bad):
                with self.assertRaises(SystemExit) as ctx:
                    with mock.patch("sys.stderr", new_callable=io.StringIO):
                        batch_split.parse_args(bad)
                self.assertEqual(ctx.exception.code, 2)


@unittest.skipUnless(HAS_IMAGING, "Pillow and NumPy are required for imaging tests")
class ApiCacheAndEdgeCaseTests(unittest.TestCase):
    def test_call_api_releases_semaphore_before_retry_sleep_and_closes_response(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p1_body"
            src = batch_split.Image.new("RGB", (8, 8), (120, 130, 140))
            sem = threading.Semaphore(1)
            ok_resp = FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _fg_png_b64()}]})
            calls = []

            def fake_urlopen(req, timeout=1200):
                calls.append(timeout)
                if len(calls) == 1:
                    raise urllib.error.HTTPError(
                        batch_split.URL, 429, "Too Many Requests", {}, io.BytesIO(b"rate limited")
                    )
                if len(calls) == 2:
                    raise TimeoutError("simulated timeout")
                return ok_resp

            sleep_checks = []

            def fake_sleep(seconds):
                acquired = sem.acquire(blocking=False)
                if acquired:
                    sem.release()
                sleep_checks.append((seconds, acquired))

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=fake_sleep):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")

            self.assertEqual(len(layers), 2)
            self.assertTrue(ok_resp.closed)
            self.assertEqual(sleep_checks, [(30, True), (40, True)])
            self.assertTrue((raw_dir / "layer_0.png").is_file())
            self.assertTrue((raw_dir / "layer_1.png").is_file())
            self.assertEqual(list(raw_dir.glob("*.tmp")), [])

    def test_call_api_retries_corrupt_payload_without_partial_cache_files(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p2_face"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            sem = threading.Semaphore(1)
            bad_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64()},
                    {"type": "image", "data": base64.b64encode(b"not-a-png").decode("ascii")},
                ]
            })
            good_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64(color=(10, 20, 30, 255))},
                    {"type": "image", "data": _fg_png_b64(color=(40, 50, 60, 255))},
                ]
            })
            resps = [bad_resp, good_resp]

            def fake_urlopen(req, timeout=1200):
                # On retry 2, no partial layer_0.png should have been committed from attempt 1
                if len(resps) == 1:
                    self.assertFalse((raw_dir / "layer_0.png").exists())
                return resps.pop(0)

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep"):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")

            self.assertEqual(len(layers), 2)
            self.assertEqual(layers[0].getpixel((0, 0)), (10, 20, 30, 255))
            self.assertEqual(layers[1].getpixel((0, 0)), (40, 50, 60, 255))

    def test_call_api_skips_sleep_after_final_failed_attempt(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p1_body"
            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            sleeps = []
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=TimeoutError("net down")), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=sleeps.append):
                with self.assertRaises(RuntimeError):
                    batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")
            # 5 attempts -> sleeps only between attempts (4 sleeps, not 5)
            self.assertEqual(sleeps, [20, 40, 60, 80])

    def test_main_runs_cjk_files_in_parallel_without_summary_collision(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            chars = root / "chars"
            out_root = root / "out"
            chars.mkdir()
            for fname in ("墨铃.png", "语核酱.png"):
                batch_split.Image.new("RGB", (8, 8), (10, 20, 30)).save(chars / fname)

            seen = []

            def fake_process(src_path, name, out_dir, sem, key):
                seen.append((src_path.name, name))
                return {"name": name, "restack_diff_character": 1.2, "seconds": 1}

            with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}), \
                 mock.patch.object(batch_split, "process", side_effect=fake_process):
                batch_split.main([str(chars), str(out_root), "--workers", "2"])

            summary = json.loads((out_root / "summary.json").read_text(encoding="utf-8"))
            self.assertEqual({entry["name"] for entry in summary}, {"墨铃", "语核酱"})
            self.assertEqual(len(seen), 2)

    def test_call_api_cache_ignores_stray_files_slices_exact_indices_and_heals_corrupt_cache(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p3_hair"
            raw_dir.mkdir(parents=True)
            (raw_dir / "layer_tmp.png").write_bytes(b"stray non-numeric")
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(raw_dir / "layer_0.png")
            _fg_png((8, 8), (4, 5, 6, 255)).save(raw_dir / "layer_1.png")
            _fg_png((8, 8), (7, 8, 9, 255)).save(raw_dir / "layer_2.png")

            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=AssertionError("should use cache")):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")
            self.assertEqual(len(layers), 2)
            self.assertEqual(layers[1].getpixel((0, 0)), (4, 5, 6, 255))

            # Corrupt one cached file -> should purge stale siblings before refetching
            (raw_dir / "layer_1.png").write_bytes(b"truncated")
            ok_resp = FakeResponse({
                "usage": None,
                "outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _fg_png_b64()}],
            })

            def check_purged_then_respond(req, timeout=1200):
                self.assertFalse((raw_dir / "layer_0.png").exists())
                self.assertFalse((raw_dir / "layer_1.png").exists())
                return ok_resp

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=check_purged_then_respond):
                healed = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")
            self.assertEqual(len(healed), 2)

    def test_call_api_retries_non_dict_json_payload(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p4_eyes"
            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            resps = [
                FakeResponse(None),
                FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}]}),
            ]
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=lambda *a, **k: resps.pop(0)), \
                 mock.patch.object(batch_split.time, "sleep"):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 1, "test", sem, "fake-key")
            self.assertEqual(len(layers), 1)

    def test_split_pass_retries_opaque_foreground_without_poisoning_cache(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            sem = threading.Semaphore(1)
            opaque_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64(color=(10, 20, 30, 255))},
                    {"type": "image", "data": _png_b64(color=(200, 100, 50, 255))},
                ]
            })
            valid_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64(color=(10, 20, 30, 255))},
                    {"type": "image", "data": _fg_png_b64(color=(40, 50, 60, 255))},
                ]
            })
            resps = [opaque_resp, valid_resp]
            sleep_checks = []

            def fake_sleep(seconds):
                acquired = sem.acquire(blocking=False)
                if acquired:
                    sem.release()
                sleep_checks.append((seconds, acquired))

            def fake_urlopen(req, timeout=1200):
                if len(resps) == 1:
                    # Attempt 1's opaque foreground must never have been committed to cache
                    self.assertEqual(list(raw_root.rglob("layer_*.png")), [])
                return resps.pop(0)

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=fake_sleep):
                layers = batch_split.split_pass(src, "p2_face", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertEqual(len(layers), 2)
            self.assertEqual(sleep_checks, [(20, True)])
            self.assertEqual(layers[1].getpixel((0, 0)), (40, 50, 60, 255))
            self.assertEqual(layers[1].getchannel("A").getextrema()[0], 0)

            # Subsequent call must hit the validated cache without touching the network
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=AssertionError("should use cache")):
                cached = batch_split.split_pass(src, "p2_face", "1:1", raw_root, 2, "hero", sem, "fake-key")
            self.assertEqual(cached[1].getpixel((0, 0)), (40, 50, 60, 255))

    def test_split_pass_leaves_no_cache_when_all_attempts_return_opaque_foreground(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            sem = threading.Semaphore(1)
            sleeps = []

            def fake_urlopen(req, timeout=1200):
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64()},
                        {"type": "image", "data": _png_b64(color=(255, 0, 0, 255))},
                    ]
                })

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=sleeps.append):
                with self.assertRaises(RuntimeError) as ctx:
                    batch_split.split_pass(src, "p1_body", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertIn("p1_body gave up", str(ctx.exception))
            self.assertEqual(sleeps, [20, 40, 60, 80])
            self.assertEqual(list(raw_root.rglob("layer_*.png")), [])

    def test_split_pass_heals_already_poisoned_opaque_foreground_cache(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            encoded = io.BytesIO()
            src.save(encoded, "PNG")
            folder = batch_split.request_dir(raw_root / "p3_hair", encoded.getvalue(), batch_split.PROMPTS["p3_hair"], "1:1", 2)
            folder.mkdir(parents=True)
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(folder / "layer_0.png")
            batch_split.Image.new("RGBA", (8, 8), (9, 9, 9, 255)).save(folder / "layer_1.png")

            sem = threading.Semaphore(1)

            def check_purged_then_respond(req, timeout=1200):
                self.assertFalse((folder / "layer_0.png").exists())
                self.assertFalse((folder / "layer_1.png").exists())
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64(color=(1, 2, 3, 255))},
                        {"type": "image", "data": _fg_png_b64(color=(8, 9, 10, 255))},
                    ]
                })

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=check_purged_then_respond):
                healed = batch_split.split_pass(src, "p3_hair", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertEqual(healed[1].getpixel((0, 0)), (8, 9, 10, 255))
            self.assertEqual(healed[1].getchannel("A").getextrema()[0], 0)

    def test_split_pass_offline_invalid_cache_preserves_files_and_reports_reason(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            encoded = io.BytesIO()
            src.save(encoded, "PNG")
            folder = batch_split.request_dir(raw_root / "p3_hair", encoded.getvalue(), batch_split.PROMPTS["p3_hair"], "1:1", 2)
            folder.mkdir(parents=True)
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(folder / "layer_0.png")
            # RGB PNG foreground (no alpha channel at all)
            batch_split.Image.new("RGB", (8, 8), (9, 9, 9)).save(folder / "layer_1.png")

            sem = threading.Semaphore(1)
            logs = []
            with mock.patch.object(batch_split, "log", side_effect=lambda name, msg: logs.append(msg)):
                with self.assertRaises(RuntimeError) as ctx:
                    batch_split.split_pass(src, "p3_hair", "1:1", raw_root, 2, "hero", sem, None)

            self.assertIn("p3_hair: cached layer invalid", str(ctx.exception))
            self.assertIn("GEMINI_API_KEY", str(ctx.exception))
            self.assertEqual(logs, [])
            self.assertTrue((folder / "layer_0.png").is_file())
            self.assertTrue((folder / "layer_1.png").is_file())

    def test_call_api_rejects_rgb_foreground_payload_and_retries(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p2_face" / ("c" * 64)
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            rgb_buf = io.BytesIO()
            batch_split.Image.new("RGB", (8, 8), (50, 60, 70)).save(rgb_buf, "PNG")
            rgb_b64 = base64.b64encode(rgb_buf.getvalue()).decode("ascii")
            resps = [
                FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": rgb_b64}]}),
                FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _fg_png_b64(color=(7, 8, 9, 255))}]}),
            ]
            sem = threading.Semaphore(1)
            sleeps = []
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=lambda *a, **k: resps.pop(0)), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=sleeps.append):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "hero", sem, "fake-key")

            self.assertEqual(sleeps, [20])
            self.assertEqual(layers[1].getpixel((0, 0)), (7, 8, 9, 255))

    def test_call_api_backs_off_on_layer_count_mismatch_and_skips_final_sleep(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p4_eyes" / ("b" * 64)
            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            sleep_checks = []
            logs = []

            def fake_sleep(seconds):
                acquired = sem.acquire(blocking=False)
                if acquired:
                    sem.release()
                sleep_checks.append((seconds, acquired))

            def fake_urlopen(req, timeout=1200):
                return FakeResponse({"status": "completed", "outputs": [{"type": "image", "data": _png_b64()}]})

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=fake_sleep), \
                 mock.patch.object(batch_split, "log", side_effect=lambda name, msg: logs.append(msg)):
                with self.assertRaises(RuntimeError) as ctx:
                    batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "hero", sem, "fake-key")

            self.assertEqual(sleep_checks, [(20, True), (40, True), (60, True), (80, True)])
            self.assertIn("p4_eyes gave up", str(ctx.exception))
            self.assertEqual(len(logs), 5)
            for idx, msg in enumerate(logs):
                self.assertIn("p4_eyes", msg)
                self.assertNotIn("b" * 64, msg)
                if idx < 4:
                    self.assertIn("retrying", msg)
                else:
                    self.assertIn("failed:", msg)
                    self.assertNotIn("retrying", msg)

    def test_split_pass_logs_pass_tag_instead_of_sha256_hash(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (15, 25, 35))
            encoded = io.BytesIO()
            src.save(encoded, "PNG")
            folder = batch_split.request_dir(raw_root / "p2_face", encoded.getvalue(), batch_split.PROMPTS["p2_face"], "1:1", 2)
            sha_name = folder.name
            # Seed a poisoned opaque cache so cache-invalid log is exercised too
            folder.mkdir(parents=True)
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(folder / "layer_0.png")
            batch_split.Image.new("RGBA", (8, 8), (4, 5, 6, 255)).save(folder / "layer_1.png")

            sem = threading.Semaphore(1)
            logs = []
            calls = [0]

            def fake_urlopen(req, timeout=1200):
                calls[0] += 1
                if calls[0] == 1:
                    raise urllib.error.HTTPError(batch_split.URL, 503, "Unavailable", {}, io.BytesIO(b"busy"))
                if calls[0] == 2:
                    raise TimeoutError("transient timeout")
                if calls[0] == 3:
                    return FakeResponse(None)
                if calls[0] == 4:
                    return FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _png_b64()}]})
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64()},
                        {"type": "image", "data": _fg_png_b64()},
                    ]
                })

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep"), \
                 mock.patch.object(batch_split, "log", side_effect=lambda name, msg: logs.append(msg)):
                batch_split.split_pass(src, "p2_face", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertEqual(len(logs), 6)
            for msg in logs:
                self.assertIn("p2_face", msg)
                self.assertNotIn(sha_name, msg)

    def test_main_rejects_same_input_and_output_dir_and_preserves_summary_on_empty_match(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            chars = root / "chars"
            out_root = root / "out"
            chars.mkdir()
            out_root.mkdir()
            (chars / "alice.png").write_bytes(b"fake")
            summary_path = out_root / "summary.json"
            summary_path.write_text('[{"name": "existing"}]', encoding="utf-8")

            with self.assertRaises(SystemExit) as same_ctx:
                batch_split.main([str(chars), str(chars)])
            self.assertIn("same", str(same_ctx.exception.code).lower())

            with self.assertRaises(SystemExit) as file_ctx:
                batch_split.main([str(chars), str(summary_path)])
            self.assertIn("not a directory", str(file_ctx.exception.code).lower())

            # 0 matched items should return early without requiring GEMINI_API_KEY or wiping summary.json
            with mock.patch.dict("os.environ", {}, clear=True):
                batch_split.main([str(chars), str(out_root), "--only", "nonexistent"])
            self.assertEqual(summary_path.read_text(encoding="utf-8"), '[{"name": "existing"}]')

    def test_degenerate_crop_square_place_and_empty_magenta_sheet(self):
        with tempfile.TemporaryDirectory() as td:
            src = batch_split.Image.new("RGB", (32, 32), (100, 110, 120))
            crop, box = batch_split.crop_square(src, 16.0, 16.0, 0.0, 64, (0, 0, 0))
            self.assertEqual(crop.size, (64, 64))
            self.assertEqual(box[2], 1)

            placed = batch_split.place(batch_split.Image.new("RGBA", (16, 16), (255, 0, 0, 255)), (5, 5, 0), (32, 32))
            self.assertEqual(placed.size, (32, 32))

            sheet_path = pathlib.Path(td) / "contact.jpg"
            batch_split.magenta_sheet([], sheet_path)
            self.assertTrue(sheet_path.is_file())
            with batch_split.Image.open(sheet_path) as sheet_im:
                self.assertGreater(sheet_im.width, 0)
                self.assertGreater(sheet_im.height, 0)

    def test_process_handles_zero_span_eye_bbox_without_zerodivision(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "tiny.png"
            batch_split.Image.new("RGB", (64, 64), (200, 210, 220)).save(src_path)
            out_root = root / "out"

            def fake_call_api(img, prompt, aspect, raw_dir, n_layers, name, sem, key):
                return [batch_split.Image.new("RGBA", (64, 64), (0, 0, 0, 0)) for _ in range(n_layers)]

            def fake_register(layers, ref_img, name, tag, use_layer0):
                return layers, []

            bbox_seq = [
                (16.0, 8.0, 48.0, 32.0),  # head bbox
                (30.0, 20.0, 30.0, 20.0),  # 0-span degenerate eye bbox
            ]

            def fake_bbox(layer, lo=0.5, hi=99.5):
                return bbox_seq.pop(0) if bbox_seq else None

            with mock.patch.object(batch_split, "call_api", side_effect=fake_call_api), \
                 mock.patch.object(batch_split, "register_layers", side_effect=fake_register), \
                 mock.patch.object(batch_split, "robust_bbox", side_effect=fake_bbox):
                # The all-transparent eye-box fixture has no face or hair by design.
                status = batch_split.process(src_path, "tiny", out_root, threading.Semaphore(1), "fake-key", rear_required=False)

            self.assertEqual(status["eye_box"][2], 1)
            self.assertEqual(status["eye_width_px_in_input"], 0)
            self.assertTrue((out_root / "tiny" / "contact.jpg").is_file())
            self.assertTrue((out_root / "tiny" / "manifest.json").is_file())

    def test_extract_native_part_preserves_high_res_crop_and_logical_bounds(self):
        # Simulate a 1536x1536 local eye pass covering a 300x300 box on a 1752x2336 master -> 1152x1536 canvas
        layer = batch_split.Image.new("RGBA", (1536, 1536), (0, 0, 0, 0))
        arr = batch_split.np.asarray(layer).copy()
        arr[512:896, 256:640] = (120, 180, 255, 255)
        arr[512:896, 896:1280] = (255, 120, 180, 255)
        layer = batch_split.Image.fromarray(arr, "RGBA")

        eye_box = (726, 300, 300)  # center x = 876 in 1752x2336 master
        im_r, b_r = batch_split.extract_native_part(
            layer, eye_box, (1752, 2336), (1152, 1536), src_x_clip=(None, 876)
        )
        im_l, b_l = batch_split.extract_native_part(
            layer, eye_box, (1752, 2336), (1152, 1536), src_x_clip=(876, None)
        )
        self.assertIsNotNone(im_r)
        self.assertIsNotNone(im_l)
        self.assertGreaterEqual(im_r.width, 380)
        self.assertGreaterEqual(im_l.width, 380)
        self.assertGreater(im_r.width / b_r["w"], 6.0)
        self.assertAlmostEqual(b_r["x"], 510.2, delta=1.5)
        self.assertAlmostEqual(b_l["x"], 592.3, delta=1.5)
        self.assertEqual(int(batch_split.np.asarray(im_r)[0, :, 3].max()), 0)

        # Empty layer returns (None, None) cleanly
        empty = batch_split.Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        self.assertEqual(batch_split.extract_native_part(empty, (0, 0, 64), (64, 64), (64, 64)), (None, None))

    def test_extract_native_part_caps_oversized_texture_at_max_dim(self):
        layer = batch_split.Image.new("RGBA", (3000, 1200), (80, 90, 100, 255))
        im, b = batch_split.extract_native_part(layer, (0, 0, 1752, 2336), (1752, 2336), (1152, 1536), max_dim=2048)
        self.assertIsNotNone(im)
        self.assertLessEqual(max(im.width, im.height), 2048)
        self.assertAlmostEqual(b["w"], 1152.0, delta=1.0)

    def test_process_exports_parts_native_and_manifest_bounds_without_breaking_legacy_parts(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            out_root = root / "out"
            batch_split.Image.new("RGB", (600, 800), (245, 245, 245)).save(src_path)

            def solid_box(size, rect, rgba):
                im = batch_split.Image.new("RGBA", size, (0, 0, 0, 0))
                arr = batch_split.np.asarray(im).copy()
                x0, y0, x1, y1 = rect
                arr[y0:y1, x0:x1] = rgba
                return batch_split.Image.fromarray(arr, "RGBA")

            def fake_split(img, tag, aspect, raw, n_layers, name, sem, key):
                w, h = img.size
                bg = batch_split.Image.new("RGBA", (w, h), (245, 245, 245, 255))
                if tag == "p1_body":
                    head = solid_box((w, h), (int(w * 0.30), int(h * 0.10), int(w * 0.70), int(h * 0.42)), (220, 190, 170, 255))
                    body = solid_box((w, h), (int(w * 0.25), int(h * 0.40), int(w * 0.75), int(h * 0.90)), (90, 100, 140, 255))
                    empty = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                    return [bg, empty, body, empty, head, empty]
                if tag == "p2_face":
                    eyes = solid_box((w, h), (int(w * 0.25), int(h * 0.35), int(w * 0.75), int(h * 0.55)), (30, 120, 240, 255))
                    face = solid_box((w, h), (int(w * 0.20), int(h * 0.20), int(w * 0.80), int(h * 0.80)), (235, 210, 195, 255))
                    empty = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                    return [bg, face, empty, eyes, empty]
                if tag == "p3_hair":
                    bangs = solid_box((w, h), (int(w * 0.22), int(h * 0.12), int(w * 0.78), int(h * 0.40)), (80, 90, 110, 255))
                    empty = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                    return [bg, bangs, empty, empty, empty]
                if tag == "p4_eyes":
                    # Two separated iris blobs on native 1536x1536 P4 canvas
                    iris = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                    arr = batch_split.np.asarray(iris).copy()
                    arr[650:880, 320:560] = (10, 130, 250, 255)
                    arr[650:880, 976:1216] = (10, 130, 250, 255)
                    iris_im = batch_split.Image.fromarray(arr, "RGBA")
                    empty = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                    return [bg, empty, iris_im, empty, empty, empty]
                raise AssertionError(f"Unexpected tag {tag}")

            with mock.patch.object(batch_split, "split_pass", side_effect=fake_split), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])):
                status = batch_split.process(
                    src_path, "hero", out_root, threading.Semaphore(1), "fake-key", rear_required=False
                )

            by_part = {p["part"]: p for p in status["parts"]}
            self.assertIn("07_eye_R_iris", by_part)
            self.assertIn("07_eye_L_iris", by_part)
            iris_r = by_part["07_eye_R_iris"]
            # Legacy full-canvas part still exists at 600x800
            self.assertTrue((out_root / "hero" / iris_r["file"]).is_file())
            # Native Retina tight crop exists with >4x scale and exact bounds metadata
            self.assertTrue((out_root / "hero" / iris_r["native_file"]).is_file())
            self.assertGreater(iris_r["native_scale"], 4.0)
            self.assertIn("bounds", iris_r)
            with batch_split.Image.open(out_root / "hero" / iris_r["native_file"]) as nat_im:
                self.assertEqual(iris_r["native_size"], [nat_im.width, nat_im.height])

    def test_part_repaint_uses_manifest_bounds_preserves_raw_cache_and_rechecks_back_hair(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            out_root = root / "out"
            char_dir = out_root / "hero"
            (char_dir / "parts").mkdir(parents=True)
            (char_dir / "parts_native").mkdir(parents=True)
            prior_raw = char_dir / "raw" / "p1_body" / ("0" * 64)
            prior_raw.mkdir(parents=True)
            (prior_raw / "layer_0.png").write_bytes(b"keep-old-raw")

            batch_split.Image.new("RGB", (600, 800), (240, 240, 245)).save(src_path)
            old_back = batch_split.Image.new("RGBA", (600, 800), (0, 0, 0, 0))
            old_arr = batch_split.np.asarray(old_back).copy()
            old_arr[80:520, 120:480] = (40, 50, 70, 255)
            batch_split.Image.fromarray(old_arr, "RGBA").save(char_dir / "parts" / "01_back_hair.png")
            batch_split.Image.new("RGBA", (360, 440), (40, 50, 70, 255)).save(char_dir / "parts_native" / "01_back_hair.png")

            face = batch_split.Image.new("RGBA", (600, 800), (0, 0, 0, 0))
            f_arr = batch_split.np.asarray(face).copy()
            f_arr[140:340, 220:380] = (240, 215, 200, 255)
            batch_split.Image.fromarray(f_arr, "RGBA").save(char_dir / "parts" / "04_face_base.png")

            manifest = {
                "name": "hero",
                "source": str(src_path),
                "size": [600, 800],
                "passes": {},
                "parts": [
                    {
                        "file": "parts/01_back_hair.png",
                        "part": "01_back_hair",
                        "pass": "p1_body",
                        "layer": 1,
                        "bounds": {"x": 120.0, "y": 80.0, "w": 360.0, "h": 440.0},
                    },
                    {
                        "file": "parts/04_face_base.png",
                        "part": "04_face_base",
                        "pass": "p2_face",
                        "layer": 1,
                        "bounds": {"x": 220.0, "y": 140.0, "w": 160.0, "h": 200.0},
                    },
                ],
            }
            (char_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

            # 1) Pre-populate cache for prompt v1 -> must run completely offline without API key
            prompt_v1 = "fill shadowed nape hair"
            src_rgb = batch_split._load_src(src_path)
            cx, cy, side = batch_split._square_box_for_part((120.0, 80.0, 360.0, 440.0), (600, 800), (600, 800))
            crop_im, _ = batch_split.crop_square(src_rgb, cx, cy, side, 1536, batch_split.bg_color(src_rgb))
            enc = io.BytesIO()
            crop_im.save(enc, "PNG")
            full_p1 = batch_split.PROMPTS["part"].replace("{part_id}", "back_hair").replace("{instruction}", prompt_v1)
            cache_dir_1 = batch_split.request_dir(char_dir / "raw" / "part_back_hair", enc.getvalue(), full_p1, "1:1", 2)
            cache_dir_1.mkdir(parents=True)
            batch_split.Image.new("RGBA", (128, 128), (240, 240, 245, 255)).save(cache_dir_1 / "layer_0.png")
            cached_back = batch_split.Image.new("RGBA", (128, 128), (0, 0, 0, 0))
            c_arr = batch_split.np.asarray(cached_back).copy()
            c_arr[16:112, 24:104] = (30, 40, 90, 255)
            batch_split.Image.fromarray(c_arr, "RGBA").save(cache_dir_1 / "layer_1.png")

            recheck_calls = []

            def fake_inspect(back, face_im, out_dir, insert=None):
                recheck_calls.append((back.size, face_im.size, out_dir))
                return back, {"status": "review", "missing_pixels": 0, "behind_jaw_luma": 42.0, "nearby_luma": 44.0}

            reg_calls = []

            def fake_register(layers, ref_img, name, tag, use_layer0):
                reg_calls.append((tag, use_layer0, len(layers)))
                return layers, [{"layer": 1, "fix": "aligned", "inliers": 20}]

            with mock.patch.dict("os.environ", {}, clear=True), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=AssertionError("should hit cache")), \
                 mock.patch.object(batch_split, "register_layers", side_effect=fake_register), \
                 mock.patch.object(batch_split, "_inspect_rear_hair", side_effect=fake_inspect):
                batch_split.main([str(src_path), "--out", str(out_root), "--part", "back_hair", "--prompt", prompt_v1])

            self.assertEqual(reg_calls[-1], ("part_back_hair", True, 2))
            self.assertEqual(len(recheck_calls), 1)
            self.assertEqual(recheck_calls[0][2], char_dir)
            self.assertTrue((char_dir / "compare.jpg").is_file())
            self.assertTrue((char_dir / "contact.jpg").is_file())
            updated = json.loads((char_dir / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(updated["rear_hair"]["status"], "review")
            self.assertEqual(len(updated["parts"]), 2)
            with batch_split.Image.open(char_dir / "parts" / "01_back_hair.png") as p_im:
                self.assertEqual(p_im.size, (600, 800))
                self.assertEqual(p_im.getpixel((300, 300)), (30, 40, 90, 255))

            # 2) Repaint with a new prompt via mocked API -> writes second raw hash dir, preserves first & p1_body
            new_layer = batch_split.Image.new("RGBA", (128, 128), (0, 0, 0, 0))
            n_arr = batch_split.np.asarray(new_layer).copy()
            n_arr[20:108, 28:100] = (90, 45, 130, 255)
            buf = io.BytesIO()
            batch_split.Image.fromarray(n_arr, "RGBA").save(buf, "PNG")
            seen_prompts = []

            def fake_urlopen(req, timeout=1200):
                body = json.loads(req.data.decode("utf-8"))
                seen_prompts.append(body["input"][1]["text"])
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64((128, 128), (240, 240, 245, 255))},
                        {"type": "image", "data": base64.b64encode(buf.getvalue()).decode("ascii")},
                    ]
                })

            with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split, "register_layers", side_effect=fake_register), \
                 mock.patch.object(batch_split, "_inspect_rear_hair", side_effect=fake_inspect):
                batch_split.main([str(src_path), "--out", str(char_dir), "--part", "back_hair", "--prompt", "darker purple nape"])

            self.assertEqual(len(seen_prompts), 1)
            self.assertIn("Target part: back_hair", seen_prompts[0])
            self.assertIn("Instruction: darker purple nape", seen_prompts[0])
            self.assertTrue((prior_raw / "layer_0.png").is_file())
            self.assertTrue((cache_dir_1 / "layer_1.png").is_file())
            self.assertEqual(len(list((char_dir / "raw" / "part_back_hair").iterdir())), 2)
            with batch_split.Image.open(char_dir / "parts" / "01_back_hair.png") as p_im:
                self.assertEqual(p_im.getpixel((300, 300)), (90, 45, 130, 255))
            self.assertEqual(len(recheck_calls), 2)

    def test_part_new_part_with_box_and_clear_error_without_box(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            out_root = root / "out"
            batch_split.Image.new("RGB", (600, 800), (245, 245, 245)).save(src_path)

            with self.assertRaises(ValueError) as err:
                batch_split.repaint_part(
                    src_path, "hero", out_root, "mouth_cavity", threading.Semaphore(1), "fake-key",
                    prompt="dark red open mouth interior",
                )
            self.assertIn("--box", str(err.exception))

            mouth_layer = batch_split.Image.new("RGBA", (256, 256), (0, 0, 0, 0))
            m_arr = batch_split.np.asarray(mouth_layer).copy()
            m_arr[96:160, 80:176] = (150, 40, 60, 255)
            buf = io.BytesIO()
            batch_split.Image.fromarray(m_arr, "RGBA").save(buf, "PNG")

            def fake_urlopen(req, timeout=1200):
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64((256, 256), (245, 245, 245, 255))},
                        {"type": "image", "data": base64.b64encode(buf.getvalue()).decode("ascii")},
                    ]
                })

            with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])):
                batch_split.main([
                    str(src_path), "--out", str(out_root),
                    "--part", "mouth_cavity", "--box", "240,300,120,80", "--prompt", "dark red open mouth interior",
                ])

            char_dir = out_root / "hero"
            self.assertTrue((char_dir / "parts" / "mouth_cavity.png").is_file())
            self.assertTrue((char_dir / "parts_native" / "mouth_cavity.png").is_file())
            self.assertTrue((char_dir / "compare.jpg").is_file())
            self.assertTrue((char_dir / "contact.jpg").is_file())
            manifest = json.loads((char_dir / "manifest.json").read_text(encoding="utf-8"))
            entry = next(p for p in manifest["parts"] if p["part"] == "mouth_cavity")
            self.assertGreater(entry["bounds"]["w"], 40.0)
            self.assertAlmostEqual(entry["bounds"]["x"] + entry["bounds"]["w"] / 2, 300.0, delta=6.0)
            self.assertAlmostEqual(entry["bounds"]["y"] + entry["bounds"]["h"] / 2, 340.0, delta=6.0)

    def test_part_external_layer_full_canvas_and_boxed_offline(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            out_root = root / "out"
            batch_split.Image.new("RGB", (600, 800), (245, 245, 245)).save(src_path)

            # Full-canvas external PNG (matches 600x800 aspect, no --box needed, no API key needed)
            full_layer = batch_split.Image.new("RGBA", (600, 800), (0, 0, 0, 0))
            fl_arr = batch_split.np.asarray(full_layer).copy()
            fl_arr[280:340, 250:350] = (170, 50, 70, 255)
            full_layer_path = root / "gen_mouth.png"
            batch_split.Image.fromarray(fl_arr, "RGBA").save(full_layer_path)

            with mock.patch.dict("os.environ", {}, clear=True), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=AssertionError("offline --layer")), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])):
                batch_split.main([
                    str(src_path), "--out", str(out_root), "--part", "mouth_cavity", "--layer", str(full_layer_path),
                ])

            char_dir = out_root / "hero"
            manifest = json.loads((char_dir / "manifest.json").read_text(encoding="utf-8"))
            mouth = next(p for p in manifest["parts"] if p["part"] == "mouth_cavity")
            self.assertEqual(mouth["layer_source"], "gen_mouth.png")
            self.assertAlmostEqual(mouth["bounds"]["x"], 248.0, delta=4.0)
            self.assertAlmostEqual(mouth["bounds"]["y"], 278.0, delta=4.0)
            self.assertAlmostEqual(mouth["bounds"]["w"], 104.0, delta=6.0)

            # Cropped 2x native-res external PNG with explicit --box
            box_layer = batch_split.Image.new("RGBA", (320, 240), (0, 0, 0, 0))
            bl_arr = batch_split.np.asarray(box_layer).copy()
            bl_arr[40:200, 60:260] = (90, 70, 80, 200)
            box_layer_path = root / "gen_shadow.png"
            batch_split.Image.fromarray(bl_arr, "RGBA").save(box_layer_path)

            with mock.patch.dict("os.environ", {}, clear=True), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=AssertionError("offline --layer")), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])):
                batch_split.main([
                    str(src_path), "--out", str(char_dir),
                    "--part", "neck_shadow", "--box", "200,360,160,120", "--layer", str(box_layer_path),
                ])

            manifest = json.loads((char_dir / "manifest.json").read_text(encoding="utf-8"))
            shadow = next(p for p in manifest["parts"] if p["part"] == "neck_shadow")
            self.assertGreaterEqual(shadow["native_scale"], 1.9)
            self.assertAlmostEqual(shadow["bounds"]["x"], 230.0, delta=4.0)
            self.assertAlmostEqual(shadow["bounds"]["y"], 380.0, delta=4.0)

            # Opaque external PNG without alpha transparency is rejected
            opaque_path = root / "opaque.png"
            batch_split.Image.new("RGBA", (600, 800), (200, 200, 200, 255)).save(opaque_path)
            with self.assertRaises(ValueError):
                batch_split.repaint_part(
                    src_path, "hero", char_dir, "neck_shadow", threading.Semaphore(1), None, layer_path=opaque_path,
                )

    def test_rear_hair_failure_prints_runnable_part_back_hair_command(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            out_root = root / "out"
            batch_split.Image.new("RGB", (600, 800), (245, 245, 245)).save(src_path)

            def solid_box(size, rect, rgba):
                im = batch_split.Image.new("RGBA", size, (0, 0, 0, 0))
                arr = batch_split.np.asarray(im).copy()
                x0, y0, x1, y1 = rect
                arr[y0:y1, x0:x1] = rgba
                return batch_split.Image.fromarray(arr, "RGBA")

            called_passes = []

            def fake_split(img, tag, aspect, raw, n_layers, name, sem, key):
                called_passes.append(tag)
                w, h = img.size
                bg = batch_split.Image.new("RGBA", (w, h), (245, 245, 245, 255))
                empty = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                if tag == "p1_body":
                    back = solid_box((w, h), (int(w * 0.2), int(h * 0.1), int(w * 0.8), int(h * 0.7)), (40, 45, 65, 255))
                    head = solid_box((w, h), (int(w * 0.3), int(h * 0.1), int(w * 0.7), int(h * 0.4)), (220, 190, 170, 255))
                    return [bg, back, empty, empty, head, empty]
                if tag == "p2_face":
                    face = solid_box((w, h), (int(w * 0.2), int(h * 0.2), int(w * 0.8), int(h * 0.8)), (235, 210, 195, 255))
                    eyes = solid_box((w, h), (int(w * 0.25), int(h * 0.35), int(w * 0.75), int(h * 0.55)), (30, 120, 240, 255))
                    return [bg, face, empty, eyes, empty]
                if tag == "p3_hair":
                    return [bg, empty, empty, empty, empty]
                if tag == "p4_eyes":
                    sclera = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                    s_arr = batch_split.np.asarray(sclera).copy()
                    s_arr[int(h * 0.42):int(h * 0.58), int(w * 0.20):int(w * 0.36)] = (250, 250, 255, 255)
                    s_arr[int(h * 0.42):int(h * 0.58), int(w * 0.64):int(w * 0.80)] = (250, 250, 255, 255)
                    iris = batch_split.Image.new("RGBA", (w, h), (0, 0, 0, 0))
                    i_arr = batch_split.np.asarray(iris).copy()
                    i_arr[int(h * 0.44):int(h * 0.56), int(w * 0.24):int(w * 0.32)] = (30, 120, 240, 255)
                    i_arr[int(h * 0.44):int(h * 0.56), int(w * 0.68):int(w * 0.76)] = (30, 120, 240, 255)
                    return [
                        bg,
                        batch_split.Image.fromarray(s_arr, "RGBA"),
                        batch_split.Image.fromarray(i_arr, "RGBA"),
                        empty,
                        empty,
                        empty,
                    ]
                raise AssertionError(tag)

            def fail_rear(back, face, out, insert=None):
                return back, {"status": "repair", "missing_pixels": 512, "behind_jaw_luma": None, "nearby_luma": 50.0}

            with mock.patch.object(batch_split, "split_pass", side_effect=fake_split), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])), \
                 mock.patch.object(batch_split, "_inspect_rear_hair", side_effect=fail_rear):
                with self.assertRaises(ValueError) as ctx:
                    batch_split.process(src_path, "hero", out_root, threading.Semaphore(1), "fake-key", rear_required=True)

            # All 4 passes (including p4_eyes) wrote their parts + manifest before raising, so --part back_hair finishes recovery in place
            self.assertIn("p4_eyes", called_passes)
            for req_part in ("01_back_hair.png", "04_face_base.png", "06_eye_R_sclera.png", "06_eye_L_sclera.png", "07_eye_R_iris.png", "07_eye_L_iris.png"):
                self.assertTrue((out_root / "hero" / "parts" / req_part).is_file(), f"missing {req_part}")
            self.assertTrue((out_root / "hero" / "manifest.json").is_file())

            msg = str(ctx.exception)
            self.assertIn("--part back_hair", msg)
            self.assertIn("Imagine the face lifted off", msg)
            run_line = next(line.split("Run: ", 1)[1] for line in msg.splitlines() if line.startswith("Run: "))
            argv = shlex.split(run_line)
            self.assertEqual(argv[:3], ["uv", "run", "scripts/nb3-batch-split/batch_split.py"])
            parsed = batch_split.parse_args(argv[3:])
            self.assertEqual(parsed.part, "back_hair")
            self.assertEqual(parsed.out_root, out_root / "hero")
            self.assertEqual(parsed.prompt, batch_split.REAR_HAIR_PROMPT)

            # If --part back_hair recheck still returns repair, CLI must exit non-zero
            repaired_back = batch_split.Image.new("RGBA", (128, 128), (0, 0, 0, 0))
            rb_arr = batch_split.np.asarray(repaired_back).copy()
            rb_arr[12:116, 16:112] = (35, 42, 68, 255)
            buf = io.BytesIO()
            batch_split.Image.fromarray(rb_arr, "RGBA").save(buf, "PNG")

            def fake_urlopen(req, timeout=1200):
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64((128, 128), (245, 245, 245, 255))},
                        {"type": "image", "data": base64.b64encode(buf.getvalue()).decode("ascii")},
                    ]
                })

            with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])), \
                 mock.patch.object(batch_split, "_inspect_rear_hair", side_effect=fail_rear):
                with self.assertRaises(SystemExit) as fail_exit:
                    batch_split.main(argv[3:])
                self.assertEqual(fail_exit.exception.code, 1)

            still_bad = json.loads((out_root / "hero" / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(still_bad["rear_hair"]["status"], "repair")

            # Executing the printed command when coverage passes exits 0, flips rear_hair to review, and preserves all P4 eye parts
            def pass_rear(back, face, out, insert=None):
                return back, {"status": "review", "missing_pixels": 0, "behind_jaw_luma": 45.0, "nearby_luma": 47.0}

            with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])), \
                 mock.patch.object(batch_split, "_inspect_rear_hair", side_effect=pass_rear):
                batch_split.main(argv[3:])

            final_manifest = json.loads((out_root / "hero" / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(final_manifest["rear_hair"]["status"], "review")
            final_parts = {p["part"]: p for p in final_manifest["parts"] if p.get("file")}
            for expected_id in ("01_back_hair", "04_face_base", "06_eye_R_sclera", "06_eye_L_sclera", "07_eye_R_iris", "07_eye_L_iris"):
                self.assertIn(expected_id, final_parts)
                self.assertTrue((out_root / "hero" / final_parts[expected_id]["file"]).is_file())

    def test_part_layer_rejects_mismatched_aspect_without_mutating_files(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            out_root = root / "out"
            char_dir = out_root / "hero"
            (char_dir / "parts").mkdir(parents=True)
            batch_split.Image.new("RGB", (600, 800), (245, 245, 245)).save(src_path)

            orig_part_path = char_dir / "parts" / "02_body_inner.png"
            orig_part = batch_split.Image.new("RGBA", (600, 800), (0, 0, 0, 0))
            orig_part.save(orig_part_path)
            orig_part_bytes = orig_part_path.read_bytes()
            manifest_path = char_dir / "manifest.json"
            manifest_text = json.dumps({
                "name": "hero",
                "size": [600, 800],
                "passes": {},
                "parts": [{
                    "file": "parts/02_body_inner.png",
                    "part": "02_body_inner",
                    "bounds": {"x": 150.0, "y": 300.0, "w": 300.0, "h": 400.0},
                }],
            })
            manifest_path.write_text(manifest_text, encoding="utf-8")

            # 1:1 external layer on 3:4 master without --box must raise (never silently fall back to 1.4x square)
            square_layer = batch_split.Image.new("RGBA", (512, 512), (0, 0, 0, 0))
            sq_arr = batch_split.np.asarray(square_layer).copy()
            sq_arr[64:448, 128:384] = (100, 120, 180, 255)
            sq_path = root / "gen_square.png"
            batch_split.Image.fromarray(sq_arr, "RGBA").save(sq_path)

            with self.assertRaises(ValueError) as no_box_err:
                batch_split.repaint_part(
                    src_path, "hero", char_dir, "body_inner", threading.Semaphore(1), None, layer_path=sq_path,
                )
            self.assertIn("--box", str(no_box_err.exception))
            self.assertEqual(orig_part_path.read_bytes(), orig_part_bytes)
            self.assertEqual(manifest_path.read_text(encoding="utf-8"), manifest_text)

            # Explicit --box whose aspect ratio disagrees with --layer must also raise without mutating files
            with self.assertRaises(ValueError) as bad_box_err:
                batch_split.repaint_part(
                    src_path, "hero", char_dir, "body_inner", threading.Semaphore(1), None,
                    box=(100.0, 200.0, 400.0, 100.0), layer_path=sq_path,
                )
            self.assertIn("--box", str(bad_box_err.exception))
            self.assertEqual(orig_part_path.read_bytes(), orig_part_bytes)
            self.assertEqual(manifest_path.read_text(encoding="utf-8"), manifest_text)

    def test_part_ref_attaches_reference_images_and_updates_cache_key(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            out_root = root / "out"
            batch_split.Image.new("RGB", (600, 800), (245, 245, 245)).save(src_path)

            ref_a = root / "open_mouth_v1.png"
            ref_b = root / "open_mouth_v2.png"
            batch_split.Image.new("RGB", (128, 128), (180, 70, 90)).save(ref_a)
            batch_split.Image.new("RGB", (128, 128), (120, 30, 50)).save(ref_b)

            # Cache key must differ when extra reference bytes differ (and stay unchanged when omitted)
            raw_root = root / "raw"
            key_plain = batch_split.request_dir(raw_root, b"in", "p", "1:1", 2)
            key_a = batch_split.request_dir(raw_root, b"in", "p", "1:1", 2, extra_bytes=[ref_a.read_bytes()])
            key_b = batch_split.request_dir(raw_root, b"in", "p", "1:1", 2, extra_bytes=[ref_b.read_bytes()])
            self.assertNotEqual(key_plain, key_a)
            self.assertNotEqual(key_a, key_b)

            mouth_layer = batch_split.Image.new("RGBA", (128, 128), (0, 0, 0, 0))
            m_arr = batch_split.np.asarray(mouth_layer).copy()
            m_arr[40:88, 36:92] = (150, 40, 60, 255)
            buf = io.BytesIO()
            batch_split.Image.fromarray(m_arr, "RGBA").save(buf, "PNG")
            seen_bodies = []

            def fake_urlopen(req, timeout=1200):
                seen_bodies.append(json.loads(req.data.decode("utf-8")))
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64((128, 128), (245, 245, 245, 255))},
                        {"type": "image", "data": base64.b64encode(buf.getvalue()).decode("ascii")},
                    ]
                })

            with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}), \
                 mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split, "register_layers", side_effect=lambda layers, *a, **kw: (layers, [])):
                batch_split.main([
                    str(src_path), "--out", str(out_root), "--part", "mouth_cavity",
                    "--box", "240,300,120,80", "--ref", str(ref_a), "--prompt", "open mouth cavity",
                ])
                batch_split.main([
                    str(src_path), "--out", str(out_root), "--part", "mouth_cavity",
                    "--box", "240,300,120,80", "--ref", str(ref_b), "--prompt", "open mouth cavity",
                ])

            # Two distinct API calls (cache did not collide between ref_a and ref_b), each with 2 images + text
            self.assertEqual(len(seen_bodies), 2)
            for body in seen_bodies:
                self.assertEqual([item["type"] for item in body["input"]], ["image", "image", "text"])
                self.assertIn("Additional attached reference image", body["input"][2]["text"])
            raw_dirs = list((out_root / "hero" / "raw" / "part_mouth_cavity").iterdir())
            self.assertEqual(len(raw_dirs), 2)
            self.assertTrue(all((d / "ref_0.png").is_file() for d in raw_dirs))

            # --ref requires --part and cannot be combined with --layer
            with self.assertRaises(SystemExit):
                batch_split.parse_args([str(src_path), str(out_root), "--ref", str(ref_a)])
            with self.assertRaises(SystemExit):
                batch_split.parse_args([
                    str(src_path), "--out", str(out_root), "--part", "mouth_cavity",
                    "--layer", str(ref_a), "--ref", str(ref_b),
                ])


@unittest.skipUnless(HAS_IMAGING and HAS_CV2, "OpenCV, Pillow, and NumPy are required for warp tests")
class RegistrationAndWarpTests(unittest.TestCase):
    def test_warp_rgba_resizes_cross_size_layer_before_applying_matrix(self):
        # Reference canvas is 120x120; layer is returned at half size (60x60) with a bright box at [10:20, 10:20]
        # -> in 120x120 coordinates the box is at [20:40, 20:40]. Shift by (+30, +20) -> expected at [50:70, 40:60].
        layer = batch_split.Image.new("RGBA", (60, 60), (0, 0, 0, 0))
        arr = batch_split.np.asarray(layer).copy()
        arr[10:20, 10:20] = (240, 80, 120, 255)
        layer = batch_split.Image.fromarray(arr, "RGBA")

        M = batch_split.np.array([[1.0, 0.0, 30.0], [0.0, 1.0, 20.0]], dtype=batch_split.np.float32)
        warped = batch_split.warp_rgba(layer, M, (120, 120))
        out = batch_split.np.asarray(warped)
        ys, xs = batch_split.np.nonzero(out[..., 3] > 200)
        self.assertGreater(len(xs), 0)
        self.assertAlmostEqual(float(xs.mean()), 59.5, delta=1.5)
        self.assertAlmostEqual(float(ys.mean()), 49.5, delta=1.5)

    def test_warp_rgba_premultiplied_prevents_dark_halos_on_transparent_edges(self):
        layer = batch_split.Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        arr = batch_split.np.asarray(layer).copy()
        arr[16:48, 16:48] = (255, 255, 255, 255)
        layer = batch_split.Image.fromarray(arr, "RGBA")

        # Half-pixel translation forces interpolation along all 4 edges against transparent (0,0,0,0)
        M = batch_split.np.array([[1.0, 0.0, 0.5], [0.0, 1.0, 0.5]], dtype=batch_split.np.float32)
        warped = batch_split.warp_rgba(layer, M, (64, 64))
        out = batch_split.np.asarray(warped)
        edge_mask = (out[..., 3] >= 16) & (out[..., 3] <= 240)
        self.assertTrue(edge_mask.any())
        edge_rgb_min = int(out[edge_mask, :3].min())
        self.assertGreaterEqual(edge_rgb_min, 250, f"Dark edge fringe detected: min RGB {edge_rgb_min}")
        transparent_mask = out[..., 3] == 0
        self.assertTrue(transparent_mask.any())
        self.assertEqual(int(out[transparent_mask, :3].max()), 0)

    def test_register_layers_sift_aligns_half_resolution_shifted_layer(self):
        rng = batch_split.np.random.default_rng(42)
        # Build a rich high-contrast 256x256 pattern so SIFT finds abundant stable keypoints
        ref_arr = batch_split.np.zeros((256, 256, 3), dtype=batch_split.np.uint8)
        ref_arr[:, :] = (30, 35, 45)
        for _ in range(120):
            x = int(rng.integers(56, 184))
            y = int(rng.integers(56, 184))
            w = int(rng.integers(6, 18))
            h = int(rng.integers(6, 18))
            col = rng.integers(80, 255, size=3, dtype=batch_split.np.uint8)
            ref_arr[y:y + h, x:x + w] = col
        ref_img = batch_split.Image.fromarray(ref_arr, "RGB")
        layer0 = ref_img.convert("RGBA")

        # Create layer1 with the foreground shifted by (-24, -18) and returned at HALF resolution (128x128)
        shifted = batch_split.np.zeros((256, 256, 4), dtype=batch_split.np.uint8)
        shifted[38:182, 32:176, :3] = ref_arr[56:200, 56:200]
        shifted[38:182, 32:176, 3] = 255
        layer1_half = batch_split.Image.fromarray(shifted, "RGBA").resize((128, 128), batch_split.Image.LANCZOS)

        out_layers, report = batch_split.register_layers([layer0, layer1_half], ref_img, "test", "p1_body", use_layer0=False)
        self.assertEqual(report[0]["fix"], "match")
        aligned = batch_split.np.asarray(out_layers[1])
        self.assertEqual(aligned.shape[:2], (256, 256))
        ys, xs = batch_split.np.nonzero(aligned[..., 3] > 200)
        # Shifted foreground should be snapped back to [56:200, 56:200] -> center ~ (127.5, 127.5)
        self.assertAlmostEqual(float(xs.mean()), 127.5, delta=3.0)
        self.assertAlmostEqual(float(ys.mean()), 127.5, delta=3.0)

    def test_part_back_hair_unmocked_rear_hair_check_raises_on_hole_and_passes_when_solid(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "hero.png"
            char_dir = root / "out" / "hero"
            (char_dir / "parts").mkdir(parents=True)
            batch_split.Image.new("RGB", (300, 400), (245, 245, 245)).save(src_path)

            face = batch_split.Image.new("RGBA", (300, 400), (0, 0, 0, 0))
            f_arr = batch_split.np.asarray(face).copy()
            f_arr[80:200, 100:200] = (240, 215, 200, 255)
            batch_split.Image.fromarray(f_arr, "RGBA").save(char_dir / "parts" / "04_face_base.png")
            (char_dir / "manifest.json").write_text(json.dumps({
                "name": "hero",
                "size": [300, 400],
                "passes": {},
                "parts": [{"file": "parts/04_face_base.png", "part": "04_face_base", "bounds": {"x": 100, "y": 80, "w": 100, "h": 120}}],
            }), encoding="utf-8")

            # Layer with a face-sized hole -> real inspect_rear_hair returns repair -> repaint_part raises ValueError
            hole_layer = batch_split.Image.new("RGBA", (300, 400), (0, 0, 0, 0))
            h_arr = batch_split.np.asarray(hole_layer).copy()
            h_arr[40:320, 60:240] = (40, 48, 70, 255)
            h_arr[95:185, 115:185] = (0, 0, 0, 0)
            hole_path = root / "hole.png"
            batch_split.Image.fromarray(h_arr, "RGBA").save(hole_path)
            with self.assertRaises(ValueError):
                batch_split.repaint_part(src_path, "hero", char_dir, "back_hair", threading.Semaphore(1), None, layer_path=hole_path)

            # Solid layer covering the face -> real inspect_rear_hair returns review
            solid_layer = batch_split.Image.new("RGBA", (300, 400), (0, 0, 0, 0))
            s_arr = batch_split.np.asarray(solid_layer).copy()
            s_arr[40:320, 60:240] = (40, 48, 70, 255)
            solid_path = root / "solid.png"
            batch_split.Image.fromarray(s_arr, "RGBA").save(solid_path)
            status = batch_split.repaint_part(src_path, "hero", char_dir, "back_hair", threading.Semaphore(1), None, layer_path=solid_path)
            self.assertEqual(status["rear_hair"]["status"], "review")
            self.assertEqual(status["rear_hair"]["missing_pixels"], 0)


if __name__ == "__main__":
    unittest.main()
