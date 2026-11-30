#!/usr/bin/env python3
"""Transcribe each speaker's ogg in a session dir and merge into a timeline transcript.

Usage: python3 transcribe.py <session_dir>
Writes: transcript.txt (merged timeline), transcript-<speaker>.txt (per speaker),
and transcript.log (progress).
"""
import json
import os
import sys
import time

# Must be set before huggingface_hub is imported (via faster_whisper).
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")


def log(msg, fh):
    fh.write(f"[{time.strftime('%H:%M:%S')}] {msg}\n")
    fh.flush()


def fmt_ts(seconds):
    seconds = max(0, int(seconds))
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}"


def main():
    session_dir = sys.argv[1]
    log_path = os.path.join(session_dir, "transcript.log")
    with open(log_path, "w") as fh:
        meta_path = os.path.join(session_dir, ".meta.json")
        if not os.path.exists(meta_path):
            log(f"no .meta.json in {session_dir} — nothing to transcribe", fh)
            return
        with open(meta_path, "r") as mf:
            meta = json.load(mf)

        speakers = meta.get("speakers", {})
        if not speakers:
            log("no speakers recorded", fh)
            return

        try:
            from faster_whisper import WhisperModel
        except ImportError:
            log("faster-whisper not installed (pip install faster-whisper in ~/whisper-env)", fh)
            return

        log("loading whisper 'medium' model...", fh)
        try:
            # Use the cached model without touching the network.
            model = WhisperModel("medium", device="cpu", compute_type="int8", local_files_only=True)
        except Exception:
            # Not cached yet: download (~1.5 GB) over plain HTTPS; hf-xet downloads can hang forever.
            log("model not cached, downloading (~1.5 GB)...", fh)
            model = WhisperModel("medium", device="cpu", compute_type="int8")
        log("model loaded", fh)

        all_segments = []
        for speaker, info in speakers.items():
            ogg = os.path.join(session_dir, info.get("ogg", ""))
            if not os.path.exists(ogg):
                log(f"missing {ogg}", fh)
                continue
            anchor = float(info.get("anchorSeconds", 0))
            log(f"transcribing {speaker} ({ogg})...", fh)
            try:
                segments, _info = model.transcribe(
                    ogg, vad_filter=True, beam_size=5, condition_on_previous_text=True
                )
                lines = []
                for seg in segments:
                    since_start = anchor + float(seg.start)
                    ts = fmt_ts(since_start)
                    text = seg.text.strip()
                    lines.append(f"[{ts}] {text}")
                    all_segments.append((since_start, speaker, text))
                with open(os.path.join(session_dir, f"transcript-{speaker}.txt"), "w", encoding="utf-8") as f:
                    f.write("\n".join(lines) + "\n")
                log(f"done {speaker}: {len(lines)} lines", fh)
            except Exception as exc:
                log(f"FAILED {speaker}: {exc}", fh)

        all_segments.sort(key=lambda x: x[0])
        with open(os.path.join(session_dir, "transcript.txt"), "w", encoding="utf-8") as f:
            for wall, speaker, text in all_segments:
                f.write(f"[{fmt_ts(wall)}] {speaker}: {text}\n")
        log(f"transcript.txt written ({len(all_segments)} segments)", fh)


if __name__ == "__main__":
    main()