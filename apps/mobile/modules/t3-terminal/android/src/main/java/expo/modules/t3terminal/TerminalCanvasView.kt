package expo.modules.t3terminal

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.view.ActionMode
import android.view.GestureDetector
import android.view.HapticFeedbackConstants
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.widget.OverScroller
import com.facebook.react.common.assets.ReactFontManager
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

private class TerminalTypefaces(context: Context, family: String) {
  private val fonts = ReactFontManager.getInstance()
  val regular: Typeface = fonts.getTypeface(family, Typeface.NORMAL, context.assets)
  val bold: Typeface = fonts.getTypeface(family, Typeface.BOLD, context.assets)
  val italic: Typeface = fonts.getTypeface(family, Typeface.ITALIC, context.assets)
  val boldItalic: Typeface = fonts.getTypeface(family, Typeface.BOLD_ITALIC, context.assets)
}

/**
 * Selection operations backed by the native terminal. The terminal owns the
 * selection state; the canvas only drives gestures and renders the result.
 */
internal interface TerminalSelectionDelegate {
  fun selectWordAt(col: Int, row: Int): Boolean

  fun extendSelection(anchorCol: Int, anchorRow: Int, col: Int, row: Int)

  fun selectAll(): Boolean

  fun clearSelection()

  fun selectionText(): String?
}

internal class TerminalCanvasView(context: Context) : View(context) {
  companion object {
    const val FLAG_BOLD = 1 shl 0
    const val FLAG_ITALIC = 1 shl 1
    const val FLAG_INVISIBLE = 1 shl 4
    const val FLAG_STRIKETHROUGH = 1 shl 5
    const val FLAG_OVERLINE = 1 shl 6
    const val FLAG_UNDERLINE = 1 shl 7
    const val FLAG_SELECTED = 1 shl 8
    private const val TEXT_STYLE_FLAGS = FLAG_BOLD or FLAG_ITALIC or FLAG_UNDERLINE or FLAG_STRIKETHROUGH
    private const val TYPEFACE_FLAGS = FLAG_BOLD or FLAG_ITALIC
    private const val DECORATION_FLAGS = FLAG_UNDERLINE or FLAG_STRIKETHROUGH
    private const val CALIBRATION_TEXT_SIZE = 100f
    private val PRINTABLE_ASCII = CharArray(0x7F - 0x20) { (0x20 + it).toChar() }

    private const val MENU_COPY = 1
    private const val MENU_SELECT_ALL = 2
    private const val HANDLE_COLOR = 0xFF7AA2F7.toInt()
    private const val CURSOR_BLINK_INTERVAL_MS = 500L
  }

  private val density = resources.displayMetrics.density
  private val scaledDensity = density * resources.configuration.fontScale
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)

  private var typefaces = TerminalTypefaces(context, "monospace")
  private val gestureDetector = GestureDetector(context, TerminalGestureListener())
  private val contentPadding = 8f * density
  private var frame: TerminalFrame? = null
  private var scrollRemainder = 0f
  private val scroller = OverScroller(context)
  private var flingLastY = 0
  private val flingRunnable = object : Runnable {
    override fun run() {
      if (!windowVisible || !isAttachedToWindow) return
      if (!scroller.computeScrollOffset()) return
      val currentY = scroller.currY
      val deltaPx = (currentY - flingLastY).toFloat()
      flingLastY = currentY
      scrollRemainder += -deltaPx / cellHeightPx
      val rows = scrollRemainder.toInt()
      if (rows != 0) {
        scrollRemainder -= rows
        onScrollRows?.invoke(rows)
      }
      postOnAnimation(this)
    }
  }
  private var windowVisible = false
  private var cursorOn = true
  private val cursorBlink = object : Runnable {
    override fun run() {
      if (!shouldBlinkCursor()) return
      cursorOn = !cursorOn
      invalidate()
      postDelayed(this, CURSOR_BLINK_INTERVAL_MS)
    }
  }

  var onScrollRows: ((Int) -> Unit)? = null
  var onRequestKeyboard: (() -> Unit)? = null
  var onCellMetricsChanged: (() -> Unit)? = null
  var selectionDelegate: TerminalSelectionDelegate? = null

  private val handlePaint = Paint(Paint.ANTI_ALIAS_FLAG)
  private var selectionActive = false
  private var dragSelecting = false
  private var draggingHandle = false
  private var anchorCol = 0
  private var anchorRow = 0
  private var extentCol = 0
  private var extentRow = 0

  // Word-snapped span from the initial long-press; extending anchors to the
  // far word edge so the word never shrinks mid-drag.
  private var wordStartCol = 0
  private var wordStartRow = 0
  private var wordEndCol = 0
  private var wordEndRow = 0
  private var actionMode: ActionMode? = null

  // Actual selection endpoints in viewport cells, derived from the decoded
  // frame (word-snap can extend past the pressed cell). Drive handle
  // placement and hit testing.
  private var selectionEndpointsValid = false
  private var selectionStartCol = 0
  private var selectionStartRow = 0
  private var selectionEndCol = 0
  private var selectionEndRow = 0

  var fontSizeSp: Float = 10f
    set(value) {
      if (field == value) return
      field = value
      updateCellMetrics()
    }

  /** A React Native family name; `monospace` selects the system monospace font. */
  var fontFamily: String = "monospace"
    set(value) {
      if (field == value) return
      field = value
      typefaces = TerminalTypefaces(context, value)
      updateCellMetrics()
    }

  var cellWidthPx: Float = 1f
    private set
  var cellHeightPx: Float = 1f
    private set
  private var baselineOffsetPx: Float = 1f

  // Printable ASCII cells of one style draw as a single run, letter-spaced onto the cell grid.
  // NaN marks a typeface whose ASCII advances are not uniform; those cells draw one by one.
  private val runLetterSpacing = FloatArray(TYPEFACE_FLAGS + 1) { Float.NaN }
  private val runLeadPx = FloatArray(TYPEFACE_FLAGS + 1)
  private var runChars = CharArray(0)
  private var runStart = 0
  private var runLength = 0
  private var runInkLength = 0
  private var runFlags = 0
  private var runColor = 0

  init {
    isClickable = true
    isFocusable = true
    isFocusableInTouchMode = true
    paint.typeface = typefaces.regular
    updateCellMetrics()
  }

  fun setFrame(value: TerminalFrame) {
    frame = value
    cursorOn = true
    updateSelectionEndpoints()
    removeCallbacks(cursorBlink)
    if (shouldBlinkCursor()) postDelayed(cursorBlink, CURSOR_BLINK_INTERVAL_MS)
    invalidate()
  }

  fun resetSelectionState() {
    selectionActive = false
    dragSelecting = false
    draggingHandle = false
    selectionEndpointsValid = false
    actionMode?.finish()
  }

  fun hasActiveSelection(): Boolean = selectionActive

  fun usableWidth(): Float = max(width - contentPadding * 2f, 1f)

  fun usableHeight(): Float = max(height - contentPadding * 2f, 1f)

  @Suppress("NestedBlockDepth", "ComplexCondition")
  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val currentFrame = frame
    if (currentFrame == null) {
      canvas.drawColor(Color.TRANSPARENT)
      return
    }
    canvas.drawColor(currentFrame.background)
    canvas.save()
    canvas.clipRect(
      contentPadding,
      contentPadding,
      width - contentPadding,
      height - contentPadding,
    )

    drawBackgrounds(canvas, currentFrame)
    drawCellText(canvas, currentFrame)

    if (currentFrame.cursorVisible && cursorOn &&
      currentFrame.cursorX in 0 until currentFrame.cols &&
      currentFrame.cursorY in 0 until currentFrame.rows
    ) {
      drawCursor(canvas, currentFrame)
    }
    canvas.restore()
    drawSelectionHandles(canvas)
  }

  private fun fillAt(currentFrame: TerminalFrame, index: Int): Int {
    val background = currentFrame.cellBackgrounds[index]
    return if (currentFrame.cellFlags[index] and FLAG_SELECTED != 0) {
      blend(currentFrame.cursorColor, background, 0.32f)
    } else {
      background
    }
  }

  @Suppress("NestedBlockDepth")
  private fun drawBackgrounds(canvas: Canvas, currentFrame: TerminalFrame) {
    paint.style = Paint.Style.FILL
    for (row in 0 until currentFrame.rows) {
      val top = contentPadding + row * cellHeightPx
      val bottom = top + cellHeightPx
      var runActive = false
      var runStart = 0
      var runColor = 0
      for (column in 0 until currentFrame.cols) {
        val index = row * currentFrame.cols + column
        val fill = fillAt(currentFrame, index)
        val visible = fill != currentFrame.background ||
          currentFrame.cellFlags[index] and FLAG_SELECTED != 0
        if (visible && runActive && fill == runColor) continue
        if (runActive) fillRun(canvas, runStart, column, top, bottom, runColor)
        runActive = visible
        if (visible) {
          runStart = column
          runColor = fill
        }
      }
      if (runActive) fillRun(canvas, runStart, currentFrame.cols, top, bottom, runColor)
    }
  }

  private fun fillRun(canvas: Canvas, start: Int, end: Int, top: Float, bottom: Float, color: Int) {
    paint.color = color
    canvas.drawRect(
      contentPadding + start * cellWidthPx,
      top,
      contentPadding + end * cellWidthPx + 0.5f,
      bottom + 0.5f,
      paint,
    )
  }

  @Suppress("NestedBlockDepth", "ComplexCondition", "LongMethod", "CyclomaticComplexMethod")
  private fun drawCellText(canvas: Canvas, currentFrame: TerminalFrame) {
    if (runChars.size < currentFrame.cols) runChars = CharArray(currentFrame.cols)
    configuredStyle = -1
    for (row in 0 until currentFrame.rows) {
      val top = contentPadding + row * cellHeightPx
      val baseline = top + baselineOffsetPx
      var overlineStart = -1
      var overlineColor = 0
      runLength = 0
      for (column in 0 until currentFrame.cols) {
        val index = row * currentFrame.cols + column
        val text = currentFrame.cellText[index]
        val flags = currentFrame.cellFlags[index]
        val drawable = text.isNotEmpty() && flags and FLAG_INVISIBLE == 0
        val color = if (drawable) currentFrame.cellForegrounds[index] else 0
        val overline = drawable && flags and FLAG_OVERLINE != 0
        if (overlineStart >= 0 && !(overline && color == overlineColor)) {
          flushTextRun(canvas, baseline)
          drawOverlineRun(canvas, overlineStart, column, top, overlineColor)
          configuredStyle = -1
          overlineStart = -1
        }
        val blank = !drawable || (text.length == 1 && text[0] == ' ')
        if (blank && (!drawable || flags and DECORATION_FLAGS == 0)) {
          if (runLength > 0 && runFlags and DECORATION_FLAGS == 0) {
            runChars[runLength++] = ' '
          } else {
            flushTextRun(canvas, baseline)
          }
          continue
        }
        if (overline && overlineStart < 0) {
          overlineStart = column
          overlineColor = color
        }
        val style = flags and TEXT_STYLE_FLAGS
        val character = if (text.length == 1) text[0] else '\u0000'
        if (character in ' '..'~' && !runLetterSpacing[flags and TYPEFACE_FLAGS].isNaN()) {
          if (runLength > 0 && (style != runFlags || color != runColor)) {
            flushTextRun(canvas, baseline)
          }
          if (runLength == 0) {
            runStart = column
            runFlags = style
            runColor = color
          }
          runChars[runLength++] = character
          runInkLength = runLength
          continue
        }
        flushTextRun(canvas, baseline)
        applyTextStyle(style, color)
        canvas.drawText(text, contentPadding + column * cellWidthPx, baseline, paint)
      }
      flushTextRun(canvas, baseline)
      if (overlineStart >= 0) {
        drawOverlineRun(canvas, overlineStart, currentFrame.cols, top, overlineColor)
        configuredStyle = -1
      }
    }
  }

  private var configuredStyle = -1
  private var configuredColor = 0

  private fun applyTextStyle(style: Int, color: Int) {
    if (style == configuredStyle && color == configuredColor) return
    configureTextPaint(style, color)
    configuredStyle = style
    configuredColor = color
  }

  private fun flushTextRun(canvas: Canvas, baseline: Float) {
    val length = runInkLength
    runLength = 0
    runInkLength = 0
    if (length == 0) return
    applyTextStyle(runFlags, runColor)
    val typeface = runFlags and TYPEFACE_FLAGS
    paint.letterSpacing = runLetterSpacing[typeface]
    canvas.drawText(
      runChars,
      0,
      length,
      contentPadding + runStart * cellWidthPx - runLeadPx[typeface],
      baseline,
      paint,
    )
    paint.letterSpacing = 0f
  }

  private fun drawOverlineRun(canvas: Canvas, start: Int, end: Int, top: Float, color: Int) {
    paint.color = color
    paint.style = Paint.Style.FILL
    canvas.drawRect(
      contentPadding + start * cellWidthPx,
      top + 1f,
      contentPadding + end * cellWidthPx,
      top + max(2f, density),
      paint,
    )
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      parent?.requestDisallowInterceptTouchEvent(true)
      // Touch-down always stops momentum, even when the event is consumed by
      // a selection-handle grab and never reaches the gesture detector.
      scroller.forceFinished(true)
      removeCallbacks(flingRunnable)
    } else if (event.actionMasked == MotionEvent.ACTION_UP ||
      event.actionMasked == MotionEvent.ACTION_CANCEL
    ) {
      parent?.requestDisallowInterceptTouchEvent(false)
    }
    return when {
      dragSelecting -> {
        when (event.actionMasked) {
          MotionEvent.ACTION_MOVE -> extendSelectionTo(event.x, event.y)
          MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
            dragSelecting = false
            showSelectionActions()
          }
        }
        true
      }
      event.actionMasked == MotionEvent.ACTION_DOWN && grabHandleAt(event.x, event.y) -> true
      else -> gestureDetector.onTouchEvent(event) || super.onTouchEvent(event)
    }
  }

  private fun isWindowVisibleAndShown(): Boolean =
    isAttachedToWindow && windowVisible && isShown

  private fun shouldBlinkCursor(): Boolean {
    val currentFrame = frame ?: return false
    return currentFrame.cursorBlinking && currentFrame.cursorVisible && isWindowVisibleAndShown()
  }

  private fun syncCursorBlink() {
    removeCallbacks(cursorBlink)
    if (shouldBlinkCursor()) {
      cursorOn = true
      invalidate()
      postDelayed(cursorBlink, CURSOR_BLINK_INTERVAL_MS)
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    windowVisible = windowVisibility == VISIBLE
    syncCursorBlink()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    windowVisible = visibility == VISIBLE
    if (!windowVisible) {
      removeCallbacks(cursorBlink)
      removeCallbacks(flingRunnable)
    } else {
      syncCursorBlink()
    }
  }

  override fun onVisibilityChanged(changedView: View, visibility: Int) {
    super.onVisibilityChanged(changedView, visibility)
    if (!isAttachedToWindow) return
    if (!isShown) removeCallbacks(flingRunnable)
    syncCursorBlink()
  }

  override fun onDetachedFromWindow() {
    windowVisible = false
    removeCallbacks(cursorBlink)
    removeCallbacks(flingRunnable)
    actionMode?.finish()
    super.onDetachedFromWindow()
  }

  private fun updateCellMetrics() {
    paint.textSize = fontSizeSp * scaledDensity
    paint.typeface = typefaces.regular
    cellWidthPx = ceil(paint.measureText("M").toDouble()).toFloat().coerceAtLeast(1f)
    val metrics = paint.fontMetrics
    val glyphHeight = metrics.descent - metrics.ascent
    cellHeightPx = ceil((glyphHeight * 1.12f).toDouble()).toFloat().coerceAtLeast(1f)
    baselineOffsetPx = (cellHeightPx - glyphHeight) / 2f - metrics.ascent
    calibrateTextRuns()
    onCellMetricsChanged?.invoke()
    invalidate()
  }

  private fun calibrateTextRuns() {
    val widths = FloatArray(PRINTABLE_ASCII.size)
    val plain = Rect()
    val spaced = Rect()
    for (style in 0..TYPEFACE_FLAGS) {
      configureTextPaint(style, 0)
      val textSize = paint.textSize
      paint.getTextWidths(PRINTABLE_ASCII, 0, PRINTABLE_ASCII.size, widths)
      val advance = widths[0]
      runLetterSpacing[style] = Float.NaN
      if (widths.any { it != advance }) continue
      // Android splits letter spacing around each glyph; measure the share before the first.
      paint.textSize = CALIBRATION_TEXT_SIZE
      paint.getTextBounds("M", 0, 1, plain)
      paint.letterSpacing = 1f
      paint.getTextBounds("M", 0, 1, spaced)
      val leadRatio = (spaced.left - plain.left) / CALIBRATION_TEXT_SIZE
      paint.textSize = textSize
      val gap = cellWidthPx - advance
      paint.letterSpacing = gap / textSize
      val runWidth = paint.measureText(PRINTABLE_ASCII, 0, PRINTABLE_ASCII.size)
      paint.letterSpacing = 0f
      if (kotlin.math.abs(runWidth - PRINTABLE_ASCII.size * cellWidthPx) > cellWidthPx / 8f) continue
      runLetterSpacing[style] = gap / textSize
      runLeadPx[style] = gap * leadRatio
    }
    paint.typeface = typefaces.regular
  }

  private fun configureTextPaint(flags: Int, color: Int) {
    val bold = flags and FLAG_BOLD != 0
    val italic = flags and FLAG_ITALIC != 0
    paint.typeface = when {
      bold && italic -> typefaces.boldItalic
      bold -> typefaces.bold
      italic -> typefaces.italic
      else -> typefaces.regular
    }
    paint.textSize = fontSizeSp * scaledDensity
    paint.color = color
    paint.style = Paint.Style.FILL
    paint.isUnderlineText = flags and FLAG_UNDERLINE != 0
    paint.isStrikeThruText = flags and FLAG_STRIKETHROUGH != 0
  }

  private fun drawCursor(canvas: Canvas, currentFrame: TerminalFrame) {
    val left = contentPadding + currentFrame.cursorX * cellWidthPx
    val top = contentPadding + currentFrame.cursorY * cellHeightPx
    val right = left + cellWidthPx
    val bottom = top + cellHeightPx
    paint.color = currentFrame.cursorColor
    paint.isUnderlineText = false
    paint.isStrikeThruText = false
    when (currentFrame.cursorStyle) {
      0 -> canvas.drawRect(left, top, left + max(2f * density, 2f), bottom, paint)
      2 -> canvas.drawRect(left, bottom - max(2f * density, 2f), right, bottom, paint)
      3 -> {
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = max(density, 1f)
        canvas.drawRect(left, top, right, bottom, paint)
      }
      else -> {
        paint.style = Paint.Style.FILL
        canvas.drawRect(left, top, right, bottom, paint)
        val index = currentFrame.cursorY * currentFrame.cols + currentFrame.cursorX
        val text = currentFrame.cellText[index]
        val flags = currentFrame.cellFlags[index]
        if (text.isNotEmpty() && flags and FLAG_INVISIBLE == 0) {
          configureTextPaint(flags, currentFrame.background)
          canvas.drawText(text, left, top + baselineOffsetPx, paint)
          drawOverline(canvas, flags, left, top, right)
        }
      }
    }
  }

  private fun drawOverline(canvas: Canvas, flags: Int, left: Float, top: Float, right: Float) {
    if (flags and FLAG_OVERLINE != 0) {
      canvas.drawRect(left, top + 1f, right, top + max(2f, density), paint)
    }
  }

  private fun columnAt(px: Float): Int {
    val cols = frame?.cols ?: return 0
    return ((px - contentPadding) / cellWidthPx).toInt().coerceIn(0, max(cols - 1, 0))
  }

  private fun rowAt(py: Float): Int {
    val rows = frame?.rows ?: return 0
    return ((py - contentPadding) / cellHeightPx).toInt().coerceIn(0, max(rows - 1, 0))
  }

  private fun startWordSelection(px: Float, py: Float) {
    val delegate = selectionDelegate ?: return
    val col = columnAt(px)
    val row = rowAt(py)
    // Set before selectWordAt: the delegate re-renders synchronously and
    // updateSelectionEndpoints only scans while a selection is active.
    selectionActive = true
    if (!delegate.selectWordAt(col, row)) {
      selectionActive = false
      return
    }
    dragSelecting = true
    draggingHandle = false
    if (selectionEndpointsValid) {
      wordStartCol = selectionStartCol
      wordStartRow = selectionStartRow
      wordEndCol = selectionEndCol
      wordEndRow = selectionEndRow
    } else {
      wordStartCol = col
      wordStartRow = row
      wordEndCol = col
      wordEndRow = row
    }
    anchorCol = wordStartCol
    anchorRow = wordStartRow
    extentCol = col
    extentRow = row
    performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
  }

  private fun extendSelectionTo(px: Float, py: Float) {
    if (!selectionActive) return
    val col = columnAt(px)
    val row = rowAt(py)
    if (col == extentCol && row == extentRow) return
    extentCol = col
    extentRow = row
    if (!draggingHandle) {
      val beforeWord = row < wordStartRow || (row == wordStartRow && col < wordStartCol)
      if (beforeWord) {
        anchorCol = wordEndCol
        anchorRow = wordEndRow
      } else {
        anchorCol = wordStartCol
        anchorRow = wordStartRow
      }
    }
    selectionDelegate?.extendSelection(anchorCol, anchorRow, col, row)
  }

  private fun clearSelection() {
    if (!selectionActive) return
    selectionActive = false
    dragSelecting = false
    draggingHandle = false
    selectionEndpointsValid = false
    actionMode?.finish()
    selectionDelegate?.clearSelection()
  }

  private fun copySelection() {
    val text = selectionDelegate?.selectionText() ?: return
    if (text.isEmpty()) return
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
    clipboard?.setPrimaryClip(ClipData.newPlainText("Terminal", text))
  }

  private fun handleCenterX(col: Int, leadingEdge: Boolean): Float =
    contentPadding + (col + if (leadingEdge) 0 else 1) * cellWidthPx

  private fun handleCenterY(row: Int): Float =
    contentPadding + (row + 1) * cellHeightPx + handleRadius()

  private fun handleRadius(): Float = max(cellHeightPx * 0.45f, 12f)

  private fun grabHandleAt(px: Float, py: Float): Boolean {
    if (!selectionActive || !selectionEndpointsValid) return false
    val slop = max(handleRadius() * 2f, 24 * density)

    fun near(cx: Float, cy: Float): Boolean {
      val dx = px - cx
      val dy = py - cy
      return dx * dx + dy * dy <= slop * slop
    }

    val startGrabbed =
      near(handleCenterX(selectionStartCol, true), handleCenterY(selectionStartRow))
    val endGrabbed =
      !startGrabbed && near(handleCenterX(selectionEndCol, false), handleCenterY(selectionEndRow))
    val handleGrabbed = startGrabbed || endGrabbed
    if (handleGrabbed) {
      if (startGrabbed) {
        anchorCol = selectionEndCol
        anchorRow = selectionEndRow
        extentCol = selectionStartCol
        extentRow = selectionStartRow
      } else {
        anchorCol = selectionStartCol
        anchorRow = selectionStartRow
        extentCol = selectionEndCol
        extentRow = selectionEndRow
      }
      dragSelecting = true
      draggingHandle = true
      actionMode?.finish()
    }
    return handleGrabbed
  }

  private fun updateSelectionEndpoints() {
    selectionEndpointsValid = false
    val currentFrame = frame
    if (!selectionActive || currentFrame == null) return
    val totalCells = currentFrame.cols * currentFrame.rows
    var first = -1
    var last = -1
    for (index in 0 until totalCells) {
      if (currentFrame.cellFlags[index] and FLAG_SELECTED != 0) {
        if (first < 0) first = index
        last = index
      }
    }
    if (first >= 0 && currentFrame.cols > 0) {
      selectionStartCol = first % currentFrame.cols
      selectionStartRow = first / currentFrame.cols
      selectionEndCol = last % currentFrame.cols
      selectionEndRow = last / currentFrame.cols
      selectionEndpointsValid = true
    }
  }

  // Anchor the toolbar to the actual word-snapped endpoints when known;
  // gesture cells can lag behind what the terminal selected.
  private fun selectionBounds(): Rect {
    val startCol = if (selectionEndpointsValid) selectionStartCol else min(anchorCol, extentCol)
    val endCol = if (selectionEndpointsValid) selectionEndCol else max(anchorCol, extentCol)
    val startRow = if (selectionEndpointsValid) selectionStartRow else min(anchorRow, extentRow)
    val endRow = if (selectionEndpointsValid) selectionEndRow else max(anchorRow, extentRow)
    val left = contentPadding + min(startCol, endCol) * cellWidthPx
    val right = contentPadding + (max(startCol, endCol) + 1) * cellWidthPx
    val top = contentPadding + startRow * cellHeightPx
    val bottom = contentPadding + (endRow + 1) * cellHeightPx
    return Rect(left.toInt(), top.toInt(), right.toInt(), bottom.toInt())
  }

  private fun showSelectionActions() {
    if (actionMode != null || !selectionActive) return
    actionMode = startActionMode(
      object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
          menu.add(Menu.NONE, MENU_COPY, 0, android.R.string.copy)
          menu.add(Menu.NONE, MENU_SELECT_ALL, 1, android.R.string.selectAll)
          return true
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean = false

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean =
          when (item.itemId) {
            MENU_COPY -> {
              copySelection()
              clearSelection()
              true
            }
            MENU_SELECT_ALL -> {
              val currentFrame = frame
              if (currentFrame != null && selectionDelegate?.selectAll() == true) {
                anchorCol = 0
                anchorRow = 0
                extentCol = max(currentFrame.cols - 1, 0)
                extentRow = max(currentFrame.rows - 1, 0)
              }
              true
            }
            else -> false
          }

        override fun onDestroyActionMode(mode: ActionMode) {
          actionMode = null
          // Dismissing the toolbar (e.g. Back) drops the selection too —
          // except mid-drag, where grabHandleAt finishes the mode on purpose.
          if (selectionActive && !dragSelecting) clearSelection()
        }

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
          outRect.set(selectionBounds())
        }
      },
      ActionMode.TYPE_FLOATING,
    )
  }

  private fun drawSelectionHandles(canvas: Canvas) {
    if (!selectionActive || !selectionEndpointsValid) return
    val radius = handleRadius()
    handlePaint.color = HANDLE_COLOR
    val stemWidth = max(radius / 4f, 2f)

    fun drawHandle(cx: Float, row: Int) {
      val cornerY = contentPadding + (row + 1) * cellHeightPx
      val cy = handleCenterY(row)
      canvas.drawRect(cx - stemWidth / 2f, cornerY, cx + stemWidth / 2f, cy, handlePaint)
      canvas.drawCircle(cx, cy, radius, handlePaint)
    }

    drawHandle(handleCenterX(selectionStartCol, true), selectionStartRow)
    drawHandle(handleCenterX(selectionEndCol, false), selectionEndRow)
  }

  private fun blend(foreground: Int, background: Int, amount: Float): Int {
    val inverseAmount = 1f - amount
    return Color.rgb(
      (Color.red(foreground) * amount + Color.red(background) * inverseAmount).toInt(),
      (Color.green(foreground) * amount + Color.green(background) * inverseAmount).toInt(),
      (Color.blue(foreground) * amount + Color.blue(background) * inverseAmount).toInt(),
    )
  }

  private inner class TerminalGestureListener : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(event: MotionEvent): Boolean {
      scroller.forceFinished(true)
      removeCallbacks(flingRunnable)
      onRequestKeyboard?.invoke()
      return true
    }

    override fun onSingleTapUp(event: MotionEvent): Boolean {
      if (selectionActive) {
        clearSelection()
      } else {
        performClick()
      }
      return true
    }

    override fun onLongPress(event: MotionEvent) {
      startWordSelection(event.x, event.y)
    }

    override fun onScroll(
      first: MotionEvent?,
      current: MotionEvent,
      distanceX: Float,
      distanceY: Float
    ): Boolean {
      scrollRemainder += distanceY / cellHeightPx
      val rows = scrollRemainder.toInt()
      if (rows != 0) {
        scrollRemainder -= rows
        onScrollRows?.invoke(rows)
      }
      return true
    }

    override fun onFling(
      first: MotionEvent?,
      current: MotionEvent,
      velocityX: Float,
      velocityY: Float
    ): Boolean {
      flingLastY = 0
      scroller.fling(0, 0, 0, velocityY.toInt(), 0, 0, Int.MIN_VALUE / 2, Int.MAX_VALUE / 2)
      postOnAnimation(flingRunnable)
      return true
    }
  }
}
