"""Run from the helper folder: python -m unittest discover tests"""
import importlib.util
import io
import json
import os
import struct
import tempfile
import time
import unittest
from pathlib import Path

HOME = tempfile.mkdtemp(prefix="sakuga-test-")
os.environ["SAKUGA_UPSCALER_HOME"] = HOME

from sakuga_helper import __main__ as cli, browsers, host, store, system, worker  # noqa: E402
_hm_spec = importlib.util.spec_from_file_location("host_manifest", Path(__file__).resolve().parents[1] / "packaging" / "host_manifest.py")
host_manifest = importlib.util.module_from_spec(_hm_spec)
_hm_spec.loader.exec_module(host_manifest)
from upscaler.pipeline import PipelineError  # noqa: E402


FIRST_CODEC = "libx264" if system.MAC else "h264_nvenc"


def packed(*messages):
    out = b""
    for m in messages:
        data = json.dumps(m).encode()
        out += struct.pack("=I", len(data)) + data
    return io.BytesIO(out)


def unpacked(stream):
    stream.seek(0)
    out = []
    while (m := host.read_message(stream)) is not None:
        out.append(m)
    return out


class HelperTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="clips-", dir=HOME))
        self.clip = self.dir / "clip #1 100%.mp4"
        self.clip.write_bytes(b"x")
        for job in store.all_jobs():
            store.write({**job, "state": "done"})

    def talk(self, *messages):
        out, launched = io.BytesIO(), []
        host.Host(packed(*messages), out, launch=lambda: launched.append(1)).run()
        return unpacked(out), launched

    def test_add_queues_and_starts_worker(self):
        replies, launched = self.talk({"type": "add", "id": "a1", "path": str(self.clip), "scale": 2})
        self.assertEqual(replies[0]["type"], "hello")
        self.assertEqual([r["state"] for r in replies if r.get("id") == "a1"], ["queued"])
        self.assertEqual(len(launched), 1)
        self.assertEqual(store.read("a1")["source"], str(self.clip))

    def test_bad_requests_are_refused(self):
        text = self.dir / "notes.txt"
        text.write_text("hi")
        for n, (path, scale) in enumerate([(text, 2), (self.dir / "missing.mp4", 2), ("clip.mp4", 2), (self.clip, 9)]):
            replies, launched = self.talk({"type": "add", "id": f"bad{n}", "path": str(path), "scale": scale})
            self.assertEqual([r["state"] for r in replies if r.get("id") == f"bad{n}"], ["failed"])
            self.assertIsNone(store.read(f"bad{n}"))
            self.assertFalse(launched)
        self.talk({"type": "add", "id": "../evil", "path": str(self.clip), "scale": 2}, {"type": "cancel", "id": "..\\x"}, {"type": "nope"}, {})
        self.assertFalse((Path(HOME) / "evil.json").exists())

    def test_asking_again_does_not_repeat_the_work(self):
        store.write({"id": "d1", "source": "gone.mp4", "output": "x (2x).mp4", "scale": 2, "state": "done", "created": time.time()})
        replies, launched = self.talk({"type": "add", "id": "d1", "path": "gone.mp4", "scale": 2})
        self.assertEqual({r["state"] for r in replies if r.get("id") == "d1"}, {"done"})
        self.assertFalse(launched)

    def test_output_never_replaces_a_file(self):
        first = worker.output_for(self.clip, 2)
        self.assertEqual(first.name, "clip #1 100% (2x).mp4")
        first.write_bytes(b"")
        self.assertEqual(worker.output_for(self.clip, 2).name, "clip #1 100% (2x) 2.mp4")

    def run_with(self, fails):
        """Runs one job where each attempt fails with the next message in `fails`."""
        tried = []

        class FakeJob:
            def __init__(self, source, output, settings, **_):
                self.output, self.settings = output, settings

            def cancel(self):
                pass

            def run(self):
                tried.append((type(self).__name__, self.settings.codec, self.settings.tile))
                if len(tried) <= len(fails):
                    fail = fails[len(tried) - 1]
                    raise fail if isinstance(fail, Exception) else PipelineError(fail)
                return self.output

        class Info:
            width, height = 854, 480

        class FakeFast(FakeJob):
            pass

        real = worker.Job, worker.FastJob, worker.probe
        worker.Job, worker.FastJob, worker.probe = FakeJob, FakeFast, lambda *a, **k: Info
        try:
            job = {"id": f"r{time.time_ns()}", "source": str(self.clip), "output": "", "scale": 2, "state": "queued", "created": time.time()}
            worker.run_job(job)
            return tried, store.read(job["id"])
        finally:
            worker.Job, worker.FastJob, worker.probe = real

    @unittest.skipIf(system.MAC, "Macs never try NVIDIA")
    def test_falls_back_without_nvidia(self):
        tried, job = self.run_with([worker.EncoderFailed("h264_nvenc is not available on this PC")])
        self.assertEqual(tried, [("FakeFast", "h264_nvenc", 0), ("FakeFast", "libx264", 0)])
        self.assertEqual(job["state"], "done")

    def test_tries_again_after_one_crash(self):
        tried, job = self.run_with([worker.EngineCrashed("exit code 3: error: crash 0xC0000005")])
        self.assertEqual([t[0] for t in tried], ["FakeFast", "FakeFast"])
        self.assertEqual(job["state"], "done")
        tried, job = self.run_with([worker.EngineCrashed("crash"), worker.EngineCrashed("crash")])
        self.assertEqual([t[0] for t in tried], ["FakeFast", "FakeFast", "FakeJob"])
        self.assertEqual(job["state"], "done")

    def test_tells_mac_browsers(self):
        support, app = self.dir / "Application Support", self.dir / "app" / "SakugaUpscaler"
        (support / "Microsoft Edge").mkdir(parents=True)
        manifest = self.dir / "m.json"
        ff_manifest = self.dir / "m.firefox.json"
        manifest.write_text(json.dumps({"name": browsers.NAME, "path": "SakugaUpscaler.exe", "allowed_origins": ["chrome-extension://x/"]}))
        ff_manifest.write_text(json.dumps({"name": browsers.NAME, "path": "SakugaUpscaler.exe", "allowed_extensions": ["ext@test"]}))
        files = browsers.register(manifest, app, support)
        self.assertEqual([f.relative_to(support).parts[0] for f in files], ["Google", "Microsoft Edge", "Mozilla"])
        for f in files:
            self.assertEqual(f.name, "com.bettersearch.upscaler.json")
            data = json.loads(f.read_text())
            self.assertEqual(data["path"], str(app))
            if f.relative_to(support).parts[0] == "Mozilla":
                self.assertEqual(data["allowed_extensions"], ["ext@test"])
                self.assertNotIn("allowed_origins", data)
            else:
                self.assertEqual(data["allowed_origins"], ["chrome-extension://x/"])
                self.assertNotIn("allowed_extensions", data)
        browsers.unregister(support)
        self.assertFalse(any(f.exists() for f in files))

    def test_host_manifest_writes_chrome_and_firefox(self):
        ext_manifest = Path(__file__).resolve().parents[2] / "manifest.json"
        out = self.dir / f"{browsers.NAME}.json"
        host_manifest.main(str(ext_manifest), str(out))
        chrome_data = json.loads(out.read_text(encoding="utf-8"))
        ff_data = json.loads(out.with_suffix(".firefox.json").read_text(encoding="utf-8"))
        self.assertEqual(chrome_data["name"], browsers.NAME)
        self.assertIn("allowed_origins", chrome_data)
        self.assertNotIn("allowed_extensions", chrome_data)
        self.assertEqual(ff_data["name"], browsers.NAME)
        self.assertEqual(ff_data["allowed_extensions"], ["better-search-sakugabooru@akira-mp4"])
        self.assertNotIn("allowed_origins", ff_data)

    def test_recognizes_chrome_and_firefox_launch_args(self):
        self.assertTrue(cli._from_browser(["chrome-extension://abcdef/"]))
        self.assertTrue(cli._from_browser([r"C:\App\com.bettersearch.upscaler.firefox.json", "better-search-sakugabooru@akira-mp4"]))
        self.assertTrue(cli._from_browser(["/Users/me/Library/Application Support/Mozilla/NativeMessagingHosts/com.bettersearch.upscaler.json", "better-search-sakugabooru@akira-mp4"]))
        self.assertFalse(cli._from_browser([]))
        self.assertFalse(cli._from_browser(["--register"]))

    def test_falls_back_to_small_tiles(self):
        tried, job = self.run_with([worker.EngineFailed("no DirectX 12 graphics card"), "Real-ESRGAN wrote 3 of 9 frames"])
        self.assertEqual(tried, [("FakeFast", FIRST_CODEC, 0), ("FakeJob", FIRST_CODEC, 0), ("FakeJob", FIRST_CODEC, worker.SMALL_TILE)])
        self.assertEqual(job["state"], "done")

    def test_gives_up_with_plain_words(self):
        tried, job = self.run_with([worker.EngineFailed("no DirectX 12 graphics card")] + ["Real-ESRGAN failed: vkCreateInstance failed -9"] * 5)
        self.assertEqual(len(tried), 3)
        self.assertEqual(job["state"], "failed")
        self.assertIn("graphics card", job["error"])

    def test_cancel_before_start(self):
        store.write({"id": "c1", "source": str(self.clip), "output": "", "scale": 2, "state": "queued", "created": time.time()})
        store.request_cancel("c1")
        real, worker.probe = worker.probe, lambda *a, **k: type("I", (), {"width": 854, "height": 480})
        try:
            worker.run_job(store.read("c1"))
        finally:
            worker.probe = real
        self.assertEqual(store.read("c1")["state"], "cancelled")
        self.assertFalse(store.cancel_requested("c1"))

    def test_only_one_worker(self):
        lock = store.Lock()
        self.assertTrue(lock.acquire())
        self.assertTrue(store.worker_running())
        lock.release()
        self.assertFalse(store.worker_running())


if __name__ == "__main__":
    unittest.main()
