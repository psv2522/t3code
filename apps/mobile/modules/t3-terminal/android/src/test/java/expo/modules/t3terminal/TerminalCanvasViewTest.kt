package expo.modules.t3terminal

import android.app.Activity
import android.graphics.Color
import android.os.Looper
import android.view.View
import android.widget.FrameLayout
import java.time.Duration
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], manifest = Config.NONE)
class TerminalCanvasViewTest {
  private fun blinkingFrame() = TerminalFrame(
    cols = 2,
    rows = 1,
    cursorX = 0,
    cursorY = 0,
    cursorVisible = true,
    cursorStyle = 1,
    cursorBlinking = true,
    foreground = Color.WHITE,
    background = Color.BLACK,
    cursorColor = Color.CYAN,
    cellForegrounds = IntArray(2) { Color.WHITE },
    cellBackgrounds = IntArray(2) { Color.BLACK },
    cellFlags = IntArray(2),
    cellText = arrayOf("a", " "),
  )

  @Test
  fun cursorBlinkPausesWhenHiddenOrBackgroundedAndResumesWhenVisible() {
    val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    val container = FrameLayout(activity)
    activity.setContentView(container)
    val looper = shadowOf(Looper.getMainLooper())
    val canvas = TerminalCanvasView(activity)

    // Detached views do not schedule cursor blinking.
    canvas.setFrame(blinkingFrame())
    shadowOf(canvas).clearWasInvalidated()
    looper.idleFor(Duration.ofMillis(1000))
    assertFalse(shadowOf(canvas).wasInvalidated())

    // Attaching to a visible window starts the 500ms blink loop.
    container.addView(canvas)
    canvas.dispatchWindowVisibilityChanged(View.VISIBLE)
    shadowOf(canvas).clearWasInvalidated()
    looper.idleFor(Duration.ofMillis(500))
    assertTrue(shadowOf(canvas).wasInvalidated())

    // Backgrounding the window stops blinking even if new frames arrive.
    canvas.dispatchWindowVisibilityChanged(View.GONE)
    shadowOf(canvas).clearWasInvalidated()
    looper.idleFor(Duration.ofMillis(1500))
    assertFalse(shadowOf(canvas).wasInvalidated())

    canvas.setFrame(blinkingFrame())
    shadowOf(canvas).clearWasInvalidated()
    looper.idleFor(Duration.ofMillis(1000))
    assertFalse(shadowOf(canvas).wasInvalidated())

    // Returning to foreground invalidates immediately and resumes blinking.
    canvas.dispatchWindowVisibilityChanged(View.VISIBLE)
    assertTrue(shadowOf(canvas).wasInvalidated())
    shadowOf(canvas).clearWasInvalidated()
    looper.idleFor(Duration.ofMillis(500))
    assertTrue(shadowOf(canvas).wasInvalidated())

    // Hiding an ancestor view pauses blinking; unhiding resumes it.
    container.visibility = View.GONE
    shadowOf(canvas).clearWasInvalidated()
    looper.idleFor(Duration.ofMillis(1500))
    assertFalse(shadowOf(canvas).wasInvalidated())

    container.visibility = View.VISIBLE
    assertTrue(shadowOf(canvas).wasInvalidated())
    shadowOf(canvas).clearWasInvalidated()
    looper.idleFor(Duration.ofMillis(500))
    assertTrue(shadowOf(canvas).wasInvalidated())
  }
}
