"""Exercise approval, setup lifecycle and voice routing using tiny synthetic assets."""

from dataclasses import replace
from hashlib import sha256
import json
from pathlib import Path
import threading
import time
import wave

import pytest
from fastapi.testclient import TestClient

from chaptercast import narration_setup as setup
from chaptercast.app import create_app
from chaptercast.config import Settings
from chaptercast.jobs import GenerationSettings, PIPER_VOICE


HOST = "http://127.0.0.1"
SPECS = {"cpu": "Fixture CPU", "architecture": "x86_64", "logical_cpus": 8,
         "ram_bytes": 16 * setup.GIB, "free_bytes": 20 * setup.GIB, "gpus": []}
FIXTURE = b"original model fixture"


class FixtureBackend:
    def synthesize(self, text, settings, destination, check, *, max_bytes):
        assert text == "ChapterCast is ready to read."
        check()
        with wave.open(str(destination), "wb") as output:
            output.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
            output.writeframes(b"\x00\x01" * 2400)

    def close(self):
        pass


@pytest.fixture
def setup_fixture(monkeypatch):
    monkeypatch.setattr(setup, "computer_specs", lambda root: SPECS)
    monkeypatch.setattr(setup, "has_runtime", lambda name: True)
    monkeypatch.setattr(setup.shutil, "which", lambda tool: "/usr/bin/" + tool)
    monkeypatch.setattr(setup, "make_backend", lambda model, path, threads: FixtureBackend())
    for name, model in setup.MODELS.copy().items():
        asset = setup.Asset("fixture.bin", len(FIXTURE), sha256(FIXTURE).hexdigest())
        monkeypatch.setitem(setup.MODELS, name, replace(model, assets=(asset,)))


def local_client(app):
    return TestClient(app, base_url=HOST, client=("127.0.0.1", 45001))


def wait_for(client, phase):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        state = client.get("/api/narration/setup").json()
        if state["setup"]["phase"] == phase:
            return state
        time.sleep(0.015)
    pytest.fail(f"Setup never reached {phase}")


def test_hardware_recommends_kokoro_or_piper_and_respects_limits():
    ffmpeg = True
    for hardware, expected in [(SPECS, "kokoro"), ({**SPECS, "ram_bytes": 3 * setup.GIB}, "piper"),
                               ({**SPECS, "logical_cpus": 2}, "piper"), ({**SPECS, "free_bytes": 1}, None)]:
        blockers = {id: setup.model_blocker(model, hardware, ffmpeg) for id, model in setup.MODELS.items()}
        assert setup.recommendation(hardware, blockers)[0] == expected


def test_model_install_activates_without_restarting_and_persists(tmp_path, monkeypatch, setup_fixture):
    download_started, release_download = threading.Event(), threading.Event()

    def download(model, asset, destination, check, advance):
        download_started.set()
        assert release_download.wait(5)
        check()
        (destination / asset.name).write_bytes(FIXTURE)
        advance(asset.size)

    monkeypatch.setattr(setup, "download_asset", download)
    settings = Settings(data_dir=tmp_path)
    with local_client(create_app(settings)) as client:
        status = client.get("/api/narration/setup").json()
        assert status["can_install"]
        assert status["recommended"] == "kokoro"
        assert client.get("/api/jobs/worker").json()["backend_ready"] is False
        response = client.post("/api/narration/setup", json={"model": "piper"})
        assert response.status_code == 202
        try:
            assert download_started.wait(5)
            assert client.post("/api/narration/setup", json={"model": "kokoro"}).status_code == 409
        finally:
            release_download.set()
        result = wait_for(client, "ready")
        assert next(model for model in result["models"] if model["id"] == "piper")["installed"]
        assert client.get("/api/jobs/worker").json()["backend_ready"] is True
        assert client.get("/api/library").json()["worker"]["voices"] == [PIPER_VOICE]
        assert client.post("/api/narration/setup", json={"model": "piper"}).json()["setup"]["phase"] == "ready"
    with local_client(create_app(settings)) as restarted:
        assert restarted.get("/api/library").json()["worker"]["voices"] == [PIPER_VOICE]


def test_invalid_download_stays_unavailable_and_can_retry(tmp_path, monkeypatch, setup_fixture):
    def corrupt(model, asset, destination, check, advance):
        (destination / asset.name).write_bytes(b"bad")

    monkeypatch.setattr(setup, "download_asset", corrupt)
    with local_client(create_app(Settings(data_dir=tmp_path))) as client:
        assert client.post("/api/narration/setup", json={"model": "kokoro"}).status_code == 202
        status = wait_for(client, "error")
        assert "valid sample" in status["setup"]["message"]
        assert not (tmp_path / "models/kokoro").exists()
        assert client.get("/api/jobs/worker").json()["backend_ready"] is False

        def valid(model, asset, destination, check, advance):
            (destination / asset.name).write_bytes(FIXTURE)
            advance(asset.size)

        monkeypatch.setattr(setup, "download_asset", valid)
        assert client.post("/api/narration/setup", json={"model": "kokoro"}).status_code == 202
        wait_for(client, "ready")
        assert client.get("/api/jobs/worker").json()["backend_ready"] is True


def test_setup_is_local_only_and_rejects_unrecognised_models(tmp_path, setup_fixture):
    app = create_app(Settings(data_dir=tmp_path, trusted_hosts=("private.example",)))
    with local_client(app) as client:
        assert client.post("/api/narration/setup", json={"model": "../other"}).status_code == 400
        assert client.post("/api/narration/setup", json={"model": "kokoro"},
                           headers={"Host": "private.example"}).status_code == 403
        assert client.post("/api/narration/setup", json={"model": "kokoro"},
                           headers={"Origin": "https://other.example"}).status_code == 403
        assert client.post("/api/narration/setup", json={"model": "kokoro"},
                           headers={"X-Forwarded-For": "100.64.0.2"}).status_code == 403
    with TestClient(app, base_url=HOST, client=("10.0.0.2", 45001)) as client:
        assert client.get("/api/narration/setup").json()["can_install"] is False
        assert client.post("/api/narration/setup", json={"model": "kokoro"}).status_code == 403


def test_setup_accepts_configured_loopback_address(tmp_path, setup_fixture):
    app = create_app(Settings(host="127.0.0.2", data_dir=tmp_path))
    with TestClient(app, base_url="http://127.0.0.2", client=("127.0.0.1", 45001)) as client:
        assert client.get("/api/narration/setup").json()["can_install"] is True
        assert client.post("/api/narration/setup", json={"model": "unknown"}).status_code == 400
        assert client.post("/api/narration/setup", json={"model": "unknown"},
                           headers={"Forwarded": "for=100.64.0.2"}).status_code == 403


def test_incompatible_private_runtime_needs_reinstall_and_safe_replacement(tmp_path, monkeypatch):
    asset = setup.Asset("fixture.bin", len(FIXTURE), sha256(FIXTURE).hexdigest())
    model = replace(setup.MODELS["piper"], assets=(asset,))
    monkeypatch.setitem(setup.MODELS, "piper", model)
    monkeypatch.setattr(setup, "computer_specs", lambda root: SPECS)
    monkeypatch.setattr(setup, "has_runtime", lambda name: False)
    monkeypatch.setattr(setup.shutil, "which", lambda tool: "/usr/bin/" + tool)
    monkeypatch.setattr(setup, "PiperBackend", lambda *args, **options: FixtureBackend())

    directory = tmp_path / "models/piper"
    dependencies = directory / "packages"
    dependencies.mkdir(parents=True)
    (directory / ".ready").touch()
    (directory / asset.name).write_bytes(FIXTURE)
    stamp = dependencies / setup.RUNTIME_STAMP
    stamp.write_text(json.dumps({**setup.runtime_identity(), "python": "cpython-310"}))

    def install(selected, staging, check):
        path = staging / "packages"
        path.mkdir()
        (path / setup.RUNTIME_STAMP).write_text(json.dumps(setup.runtime_identity()))

    def download(selected, item, staging, check, advance):
        (staging / item.name).write_bytes(FIXTURE)

    monkeypatch.setattr(setup, "install_runtime", install)
    monkeypatch.setattr(setup, "download_asset", download)
    settings = Settings(data_dir=tmp_path)
    with local_client(create_app(settings)) as client:
        chapter = client.post("/api/import/text", json={"text": "Original runtime upgrade fixture."}).json()
        model_status = client.get("/api/narration/setup").json()["models"][1]
        assert model_status["reinstall"] and not model_status["installed"]
        assert client.get("/api/jobs/worker").json()["backend_ready"] is False
        assert client.post("/api/narration/setup", json={"model": model.name}).status_code == 202
        model_status = wait_for(client, "ready")["models"][1]
        assert model_status["installed"] and not model_status["reinstall"]
        assert json.loads(stamp.read_text()) == setup.runtime_identity()
    with local_client(create_app(settings)) as restarted:
        assert restarted.get("/api/jobs/worker").json()["backend_ready"] is True
        assert restarted.get("/api/library").json()["chapters"][0]["id"] == chapter["id"]


def test_piper_voice_has_an_independent_pipeline_and_preserves_old_settings():
    kokoro = GenerationSettings()
    piper = GenerationSettings(voice=PIPER_VOICE)
    assert "kokoro-0.9.4" in kokoro.serialise()
    assert "piper-1.8.0" in piper.serialise()
    assert GenerationSettings.restore(kokoro.serialise()) == kokoro
    assert GenerationSettings.restore(piper.serialise()) == piper
