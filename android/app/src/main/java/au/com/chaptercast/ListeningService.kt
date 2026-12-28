package au.com.chaptercast

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures

val Context.settings get() = getSharedPreferences("listening", Context.MODE_PRIVATE)

class ListeningService : MediaSessionService() {
    private val rewind = SessionCommand("au.com.chaptercast.rewind", Bundle.EMPTY)
    private val advance = SessionCommand("au.com.chaptercast.advance", Bundle.EMPTY)
    private lateinit var session: MediaSession
    private lateinit var player: ExoPlayer
    private var finished = false
    private val handler = Handler(Looper.getMainLooper())

    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    override fun onCreate() {
        super.onCreate()
        player = ExoPlayer.Builder(this)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), true)
            .setHandleAudioBecomingNoisy(true)
            .setSeekBackIncrementMs(15000)
            .setSeekForwardIncrementMs(30000)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        val launch = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val back = CommandButton.Builder(CommandButton.ICON_SKIP_BACK_15)
            .setDisplayName("Back 15 seconds").setSessionCommand(rewind)
            .setSlots(CommandButton.SLOT_BACK).build()
        val forward = CommandButton.Builder(CommandButton.ICON_SKIP_FORWARD_30)
            .setDisplayName("Forward 30 seconds").setSessionCommand(advance)
            .setSlots(CommandButton.SLOT_FORWARD).build()
        session = MediaSession.Builder(this, player).setSessionActivity(launch)
            .setCallback(object : MediaSession.Callback {
                override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
                    if (!session.isMediaNotificationController(controller)) return super.onConnect(session, controller)
                    // Android reserves the skip slots for track navigation when available.
                    val playback = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
                        .remove(Player.COMMAND_SEEK_TO_PREVIOUS)
                        .remove(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                        .remove(Player.COMMAND_SEEK_TO_NEXT)
                        .remove(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                        .build()
                    val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon()
                        .add(rewind).add(advance).build()
                    return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                        .setAvailablePlayerCommands(playback)
                        .setAvailableSessionCommands(commands)
                        .setMediaButtonPreferences(listOf(back, forward))
                        .build()
                }

                override fun onCustomCommand(
                    session: MediaSession, controller: MediaSession.ControllerInfo, command: SessionCommand, args: Bundle
                ) = when (command) {
                    rewind, advance -> {
                        if (command == rewind) player.seekBack() else player.seekForward()
                        Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
                    }
                    else -> super.onCustomCommand(session, controller, command, args)
                }
            }).build()
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) = save()
            override fun onPlaybackStateChanged(playbackState: Int) = save()
            @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
            override fun onPositionDiscontinuity(old: Player.PositionInfo, new: Player.PositionInfo, reason: Int) {
                val previous = old.mediaItem?.mediaId
                if (previous != null && previous != new.mediaItem?.mediaId && !finished) {
                    settings.edit().putLong(previous, old.positionMs).apply()
                }
                save()
            }
        })
        settings.edit().remove("sleep").apply()
        handler.post(tick)
    }

    private val tick = object : Runnable {
        override fun run() {
            if (settings.getLong("sleep", Long.MAX_VALUE) <= SystemClock.elapsedRealtime()) {
                player.pause()
                settings.edit().remove("sleep").apply()
            }
            if (player.isPlaying) save()
            handler.postDelayed(this, 2000)
        }
    }

    private fun save() {
        val id = player.currentMediaItem?.mediaId ?: return
        finished = player.playbackState == Player.STATE_ENDED
        val position = if (finished) 0L else player.currentPosition
        settings.edit().putLong(id, position).apply()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        save()
        session.release()
        player.release()
        super.onDestroy()
    }
}
