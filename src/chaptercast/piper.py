"""Piper adapter sharing the bounded narration worker and FFmpeg exporter."""

import json
import os
import sys
import wave

from chaptercast.tts import KokoroBackend

PIPER_FILE = "en_GB-northern_english_male-medium.onnx"


def _engine(connection, model_dir, threads, dependencies=None):
    try:
        os.environ.update(OMP_NUM_THREADS=str(threads), OPENBLAS_NUM_THREADS=str(threads))
        if dependencies is not None:
            sys.path.insert(0, str(dependencies))
        import onnxruntime
        from piper import PiperVoice, SynthesisConfig
        from piper.config import PiperConfig

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        config = PiperConfig.from_dict(json.loads((model_dir / f"{PIPER_FILE}.json").read_text()))
        voice = PiperVoice(
            session=onnxruntime.InferenceSession(str(model_dir / PIPER_FILE), sess_options=options,
                                                 providers=["CPUExecutionProvider"]),
            config=config,
            download_dir=model_dir,
        )
        while True:
            text, settings, destination, max_bytes = connection.recv()
            frames = 0
            rate = voice.config.sample_rate
            with wave.open(str(destination), "wb") as output:
                output.setparams((1, 2, rate, 0, "NONE", "not compressed"))
                for block in voice.synthesize(text, syn_config=SynthesisConfig(length_scale=1 / settings.speed)):
                    pcm = block.audio_int16_bytes
                    if block.sample_channels != 1 or block.sample_width != 2 or block.sample_rate != rate or len(pcm) % 2:
                        raise ValueError("Invalid Piper audio")
                    frames += len(pcm) // 2
                    if 44 + 2 * frames > max_bytes or frames > rate * 300:
                        raise ValueError("Piper chunk exceeds its budget")
                    output.writeframesraw(pcm)
            if not frames:
                raise ValueError("Piper returned no audio")
            connection.send({"ok": True, "frames": frames, "duration_seconds": frames / rate, "device": "cpu"})
    except EOFError:
        pass
    except BaseException:
        try:
            connection.send({"ok": False})
        except (OSError, EOFError):
            pass
    finally:
        connection.close()


class PiperBackend(KokoroBackend):
    engine = staticmethod(_engine)
