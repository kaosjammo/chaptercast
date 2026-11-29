"use strict";

let chapterCastSessionAudio = null;
function updateChapterCastMediaSession(audio) {
  if (!("mediaSession" in navigator) || audio !== chapterCastSessionAudio) return;
  const session = navigator.mediaSession;
  session.playbackState = audio.ended || audio.error ? "none" : audio.paused ? "paused" : "playing";
  if (!session.setPositionState) return;
  try {
    if (!audio.error && Number.isFinite(audio.duration) && audio.duration > 0) {
      session.setPositionState({duration: audio.duration, playbackRate: audio.playbackRate,
        position: Math.max(0, Math.min(audio.duration, audio.currentTime))});
    } else session.setPositionState({});
  } catch { /* Individual browser implementations may omit position support. */ }
}
function setChapterCastMediaSession(audio, title, onPlayFailure, canStream = () => true, play = () => audio.play()) {
  if (!("mediaSession" in navigator)) return;
  chapterCastSessionAudio = audio;
  const session = navigator.mediaSession;
  if (typeof MediaMetadata !== "undefined") session.metadata = new MediaMetadata({title, artist: "ChapterCast"});
  const active = () => audio === chapterCastSessionAudio;
  const seekTo = seconds => {
    if (active() && canStream() && Number.isFinite(seconds) && Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = Math.max(0, Math.min(audio.duration, seconds));
      updateChapterCastMediaSession(audio);
    }
  };
  const pause = () => { if (active()) audio.pause(); };
  const handlers = {
    play: async () => {
      if (!active() || !canStream()) return;
      try { await play(); }
      catch { if (active() && canStream()) onPlayFailure(); }
    },
    pause,
    stop: () => { pause(); seekTo(0); },
    seekbackward: details => seekTo(audio.currentTime - (details.seekOffset ?? 15)),
    seekforward: details => seekTo(audio.currentTime + (details.seekOffset ?? 15)),
    seekto: details => seekTo(details.seekTime),
  };
  for (const [name, handler] of Object.entries(handlers)) {
    try { session.setActionHandler(name, handler); }
    catch { /* Unsupported actions must not prevent ordinary playback. */ }
  }
  updateChapterCastMediaSession(audio);
}

function clearChapterCastMediaSession(audio) {
  if (!("mediaSession" in navigator) || audio !== chapterCastSessionAudio) return;
  chapterCastSessionAudio = null;
  const session = navigator.mediaSession;
  session.metadata = null;
  session.playbackState = "none";
  try { session.setPositionState?.({}); } catch { /* Optional browser support. */ }
  for (const name of ["play", "pause", "stop", "seekbackward", "seekforward", "seekto"]) {
    try { session.setActionHandler(name, null); } catch { /* Optional action. */ }
  }
}
