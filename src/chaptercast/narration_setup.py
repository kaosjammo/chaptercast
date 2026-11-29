"""Server-side hardware guidance and an explicit, bounded model installation."""

from dataclasses import dataclass
import csv
import fcntl
import hashlib
from importlib.metadata import PackageNotFoundError, version
import json
import logging
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
from urllib.request import HTTPRedirectHandler, Request, build_opener

from chaptercast.audio_validation import validate_chunk
from chaptercast.jobs import GenerationSettings, JobFailure, KOKORO_VOICES, PIPER_VOICE
from chaptercast.piper import PIPER_FILE, PiperBackend
from chaptercast.tts import MODEL_REPO, MODEL_REVISION, KokoroBackend

log = logging.getLogger(__name__)
MIB = 1024 ** 2
GIB = 1024 * MIB
PIPER_REPO = "rhasspy/piper-voices"
PIPER_REVISION = "5512791644e2148e4be301d4c7fc2a4bf51a5057"
PIPER_PATH = "en/en_GB/northern_english_male/medium/"
PIPER_VERSION = "1.8.0"
RUNTIME_STAMP = ".chaptercast-runtime.json"
KOKORO_PACKAGES = ("kokoro==0.9.4", "misaki[en]==0.9.4", "torch==2.6.0+cpu", "transformers==4.51.3",
                   "en-core-web-sm @ https://github.com/explosion/spacy-models/releases/download/"
                   "en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl")


@dataclass(frozen=True)
class Asset:
    name: str
    size: int
    sha256: str


@dataclass(frozen=True)
class Model:
    name: str
    label: str
    description: str
    repository: str
    revision: str
    voices: tuple[str, ...]
    assets: tuple[Asset, ...]
    runtime_space: int

    @property
    def size(self):
        return sum(asset.size for asset in self.assets)


MODELS = {
    "kokoro": Model(
        "kokoro", "Kokoro", "Expressive UK English narration with four voices.",
        MODEL_REPO, MODEL_REVISION, tuple(KOKORO_VOICES),
        (
            Asset("config.json", 2351, "5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f"),
            Asset("kokoro-v1_0.pth", 327212226, "496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4"),
            Asset("voices/bf_emma.pt", 523420, "d0a423deabf4a52b4f49318c51742c54e21bb89bbbe9a12141e7758ddb5da701"),
            Asset("voices/bf_isabella.pt", 523440, "cdd4c37003805104d1d08fb1e05855c8fb2c68de24ca6e71f264a30aaa59eefd"),
            Asset("voices/bm_george.pt", 523430, "f1bc812213dc59774769e5c80004b13eeb79bd78130b11b2d7f934542dab811b"),
            Asset("voices/bm_lewis.pt", 523425, "b5204750dcba01029d2ac9cec17aec3b20a6d64073c579d694a23cb40effbd0e"),
        ), 4 * GIB,
    ),
    "piper": Model(
        "piper", "Piper", "A smaller model with one Northern English voice.",
        PIPER_REPO, PIPER_REVISION, (PIPER_VOICE,),
        (
            Asset(PIPER_FILE, 63201294, "57a219ae8e638873db7d18893304be5069c42868f392bb95c3ff17f0690d0689"),
            Asset(PIPER_FILE + ".json", 4847, "69557ed3d974463453e9b0c09dd99a7ed0e52b8b87b64b357dbeeb2540a97d47"),
        ), 700 * MIB,
    ),
}


def read_limit(path):
    try:
        return Path(path).read_text().split()
    except OSError:
        return []


def computer_specs(root):
    cores = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 1)
    quota = read_limit("/sys/fs/cgroup/cpu.max")
    if len(quota) == 2 and all(value.isdigit() and int(value) > 0 for value in quota):
        cores = min(cores, max(1, int(quota[0]) // int(quota[1])))
    try:
        ram = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
        if ram <= 0:
            ram = None
    except (AttributeError, OSError, ValueError):
        ram = None
    for limit in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        value = read_limit(limit)
        if value and value[0].isdigit() and 0 < int(value[0]) < 2**60:
            ram = min(ram, int(value[0])) if ram is not None else int(value[0])
    cpu = platform.processor() or platform.machine()
    try:
        with open("/proc/cpuinfo", encoding="utf-8") as info:
            cpu = next((line.split(":", 1)[1].strip() for line in info if line.startswith("model name") and ":" in line), cpu)
    except OSError:
        pass
    gpus = []
    if shutil.which("nvidia-smi"):
        try:
            result = subprocess.run(
                ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, check=True, timeout=2,
            )
            for row in csv.reader(result.stdout.splitlines()):
                if len(row) == 2:
                    name, memory = (value.strip() for value in row)
                    gpus.append({"name": name[:120], "memory_mib": int(memory) if memory.isdigit() else None})
        except (OSError, subprocess.SubprocessError, UnicodeError):
            pass
    return {"cpu": cpu, "architecture": platform.machine().lower(), "logical_cpus": cores,
            "ram_bytes": ram, "free_bytes": shutil.disk_usage(root).free, "gpus": gpus}


def has_runtime(name):
    expected = (("kokoro", "0.9.4"), ("misaki", "0.9.4"), ("en-core-web-sm", "3.8.0"),
                ("transformers", "4.51.3"), ("torch", "2.6.0")) if name == "kokoro" else (("piper-tts", PIPER_VERSION), ("onnxruntime", None))
    try:
        return all(version(package).split("+")[0] == required if required else bool(version(package))
                   for package, required in expected)
    except PackageNotFoundError:
        return False


def minimum_space(model):
    return model.size + 100 * MIB + (0 if has_runtime(model.name) else model.runtime_space)


def model_blocker(model, specs, ffmpeg):
    if not ffmpeg:
        return "Install FFmpeg and ffprobe on this computer, then reopen setup."
    if specs["architecture"] not in {"x86_64", "amd64", "aarch64", "arm64"} and not has_runtime(model.name):
        return "The bundled runtime is unavailable for this processor."
    if model.name == "kokoro" and specs["ram_bytes"] is not None and specs["ram_bytes"] < 4 * GIB:
        return "Kokoro needs at least 4 GB of RAM. Choose Piper."
    if specs["free_bytes"] < minimum_space(model):
        return "Free up disk space before installing this model."
    return None


def recommendation(specs, blockers):
    if not blockers["kokoro"] and specs["logical_cpus"] >= 4 and (specs["ram_bytes"] or 0) >= 8 * GIB:
        return "kokoro", "Your computer has enough memory and CPU capacity for Kokoro."
    if not blockers["piper"]:
        return "piper", "Piper is the lighter choice for this computer’s detected resources."
    if not blockers["kokoro"]:
        return "kokoro", "Kokoro is the model available for this computer."
    return None, ""


def verify_assets(model, directory):
    for asset in model.assets:
        file = directory / asset.name
        if file.is_symlink() or file.stat().st_size != asset.size:
            raise ValueError("Incorrect model file size")
        with file.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != asset.sha256:
                raise ValueError("Model file checksum mismatch")


class RuntimeNeedsReinstall(ValueError):
    pass


def runtime_identity():
    return {"python": sys.implementation.cache_tag, "os": sys.platform,
            "architecture": platform.machine().lower()}


def compatible_runtime(dependencies):
    stamp = dependencies / RUNTIME_STAMP
    try:
        return json.loads(stamp.read_text(encoding="utf-8")) == runtime_identity()
    except (OSError, ValueError):
        return False


def make_backend(model, directory, threads):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise ValueError("FFmpeg is missing")
    dependencies = directory / "packages"
    if not compatible_runtime(dependencies):
        if not has_runtime(model.name):
            if dependencies.is_dir():
                raise RuntimeNeedsReinstall("Narration runtime requires reinstallation")
            raise ValueError("Narration runtime is missing")
        dependencies = None
    adapter = KokoroBackend if model.name == "kokoro" else PiperBackend
    return adapter(directory, threads=threads, dependencies=dependencies)


class HTTPSRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        if not newurl.startswith("https://"):
            raise ValueError("Model downloads require HTTPS")
        return super().redirect_request(request, fp, code, msg, headers, newurl)


def download_asset(model, asset, directory, check, advance):
    path = directory / asset.name
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    remote = asset.name if model.name == "kokoro" else PIPER_PATH + asset.name
    url = f"https://huggingface.co/{model.repository}/resolve/{model.revision}/{remote}?download=true"
    request = Request(url, headers={"User-Agent": "ChapterCast/0.1", "Accept-Encoding": "identity", "Cache-Control": "no-cache"})
    downloaded = 0
    with build_opener(HTTPSRedirects()).open(request, timeout=20) as response, path.open("xb") as output:
        path.chmod(0o600)
        while chunk := response.read(256 * 1024):
            check()
            downloaded += len(chunk)
            if downloaded > asset.size:
                raise ValueError("Model file exceeds its published size")
            output.write(chunk)
            advance(len(chunk))


def install_runtime(model, directory, check):
    if has_runtime(model.name):
        return
    packages = KOKORO_PACKAGES if model.name == "kokoro" else (f"piper-tts=={PIPER_VERSION}", "onnxruntime==1.23.2")
    # On ARM Linux the corresponding CPU wheel uses the unsuffixed version on PyPI.
    indexes = ["--extra-index-url", "https://download.pytorch.org/whl/cpu"] if model.name == "kokoro" else []
    if model.name == "kokoro" and platform.machine().lower() in {"aarch64", "arm64"}:
        packages = tuple("torch==2.6.0" if item.startswith("torch==") else item for item in packages)
        indexes = []
    with TemporaryDirectory(prefix=".pip-", dir=directory) as bootstrap:
        run_install([sys.executable, "-m", "venv", bootstrap], check)
        python = Path(bootstrap) / "bin" / "python"
        run_install([str(python), "-m", "pip", "--isolated", "install", "--no-compile", "--disable-pip-version-check",
                     "--no-input", "--no-cache-dir", "--only-binary=:all:", "--index-url", "https://pypi.org/simple",
                     "--target", str(directory / "packages"), *indexes, *packages], check)
    (directory / "packages" / RUNTIME_STAMP).write_text(json.dumps(runtime_identity()), encoding="utf-8")


def run_install(command, check):
    with subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        try:
            while True:
                check()
                if process.poll() is not None:
                    if process.returncode:
                        raise ValueError("Narration dependency installation failed")
                    return
                time.sleep(0.15)
        finally:
            if process.poll() is None:
                process.kill()


class NarrationSetup:
    def __init__(self, worker, root, threads):
        self.worker = worker
        self.root = root
        self.threads = threads
        self.hardware = computer_specs(root)
        self._guard = threading.Lock()
        self._thread = None
        self._stop = threading.Event()
        self._state = {"phase": "idle", "model": None, "bytes": 0, "message": ""}
        self._installed = set()
        self._reinstall = set()
        # Manually installed Kokoro lives in the original model directory.
        if worker.backend is not None:
            self._installed.add("kokoro")
        for model in MODELS.values():
            path = self.root / model.name
            if not (path / ".ready").is_file():
                continue
            try:
                verify_assets(model, path)
                worker.install_model(model.name, make_backend(model, path, threads))
                self._installed.add(model.name)
            except RuntimeNeedsReinstall:
                if model.name not in self._installed:
                    self._reinstall.add(model.name)
            except (OSError, ValueError):
                log.warning("ChapterCast could not verify the installed %s model", model.label)

    def status(self, allowed):
        with self._guard:
            return self._status(allowed)

    def _status(self, allowed):
        hardware = {**self.hardware, "free_bytes": shutil.disk_usage(self.root).free}
        ffmpeg = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
        blockers = {name: model_blocker(model, hardware, ffmpeg) for name, model in MODELS.items()}
        best, reason = recommendation(hardware, blockers)
        return {"hardware": hardware, "recommended": best, "reason": reason,
                "can_install": allowed and self.worker.owns_lock,
                "models": [{"id": model.name, "label": model.label, "description": model.description,
                            "bytes": model.size, "space_bytes": minimum_space(model), "installed": model.name in self._installed,
                            "reinstall": model.name in self._reinstall,
                            "blocker": blockers[model.name], "voices": list(model.voices)} for model in MODELS.values()],
                "setup": dict(self._state)}

    def start(self, name):
        with self._guard:
            if name not in MODELS:
                raise JobFailure("invalid_model", "Choose a supported local narration model.")
            if not self.worker.owns_lock or self._stop.is_set() or self._state["phase"] in {"runtime", "download", "verify"}:
                raise JobFailure("setup_busy", "Narration setup is already running or this server does not own the worker.", 409)
            if name in self._installed:
                self._state = {"phase": "ready", "model": name, "bytes": MODELS[name].size, "message": ""}
                return self._status(True)
            entry = next(model for model in self._status(True)["models"] if model["id"] == name)
            if entry["blocker"]:
                raise JobFailure("setup_unavailable", entry["blocker"], 409)
            self._state = {"phase": "runtime", "model": name, "bytes": 0, "message": "Preparing the local narration runtime…"}
            self._thread = threading.Thread(target=self._install, args=(MODELS[name],), name="narration-setup", daemon=True)
            self._thread.start()
            return self._status(True)

    def _progress(self, **values):
        with self._guard:
            self._state.update(values)

    def _install(self, model):
        deadline = time.monotonic() + 30 * 60
        def check():
            if self._stop.is_set() or time.monotonic() > deadline:
                raise TimeoutError("Narration setup stopped or timed out")

        def advance(count):
            with self._guard:
                self._state["bytes"] += count

        try:
            lock_path = self.root / ".setup.lock"
            with lock_path.open("a+b") as lock, TemporaryDirectory(prefix=".setup-", dir=self.root) as temporary:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                staging = Path(temporary) / "model"
                staging.mkdir(mode=0o700)
                install_runtime(model, staging, check)
                self._progress(phase="download", message=f"Downloading {model.label}…")
                for asset in model.assets:
                    check()
                    download_asset(model, asset, staging, check, advance)
                self._progress(phase="verify", message="Verifying the model and generating a test sample…")
                verify_assets(model, staging)
                backend = make_backend(model, staging, self.threads)
                sample = Path(temporary) / "setup-sample.wav"
                try:
                    budget = 4 * MIB
                    backend.synthesize("ChapterCast is ready to read.", GenerationSettings(voice=model.voices[0]),
                                       sample, check, max_bytes=budget)
                    validate_chunk(sample, budget)
                finally:
                    backend.close()
                check()
                (staging / ".ready").touch(mode=0o600)
                target = self.root / model.name
                previous = Path(temporary) / "previous"
                if target.exists():
                    target.rename(previous)
                try:
                    staging.rename(target)
                    self.worker.install_model(model.name, make_backend(model, target, self.threads))
                except Exception:
                    if target.exists():
                        target.rename(staging)
                    if previous.exists():
                        previous.rename(target)
                    raise
                with self._guard:
                    self._installed.add(model.name)
                    self._reinstall.discard(model.name)
                    self._state.update(phase="ready", message=f"{model.label} is ready. You can generate audio now.")
        except Exception as error:
            log.warning("ChapterCast narration setup for %s failed at %s (%s)",
                        model.name, self._state["phase"], type(error).__name__)
            messages = {"runtime": "The narration runtime could not be installed. Check the connection and try again.",
                        "download": "The model download did not complete. Check the connection and try again.",
                        "verify": "The downloaded model could not generate a valid sample. Try setup again."}
            self._progress(phase="error", message=messages.get(self._state["phase"], "Narration setup failed. Try again."))

    def close(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=3)
