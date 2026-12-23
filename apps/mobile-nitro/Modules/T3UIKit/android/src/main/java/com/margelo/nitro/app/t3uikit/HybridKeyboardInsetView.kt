package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ImageView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.recyclerview.widget.RecyclerView
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.EndAnchoredList
import com.margelo.nitro.renderer.HybridListView
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

class HybridKeyboardInsetView
private constructor(
  private val host: KeyboardInsetHostView,
  override val nativeState: ViewState,
) : HybridKeyboardInsetViewSpec(), NativeView, ViewOperations by nativeState {
  override var anchorsToEnd: Boolean
    get() = host.anchorsToEnd
    set(value) {
      host.anchorsToEnd = value
    }

  override var contentRise: Double
    get() = host.contentRise.toDouble()
    set(value) {
      host.contentRise = value.toFloat()
    }

  init {
    nativeState.bind(this)
  }

  companion object : HybridKeyboardInsetViewSpec.Companion {
    override fun constructor(): HybridKeyboardInsetView {
      val host = KeyboardInsetHostView(AndroidHost.context)
      return HybridKeyboardInsetView(host, ViewState(host))
    }
  }
}

internal class KeyboardInsetHostView(context: Context) : NitroViewGroup(context) {
  private val density = context.resources.displayMetrics.density
  private val scrollToEndSizePx = (40 * density).roundToInt()
  private val scrollToEndThresholdPx = (320 * density).roundToInt()
  private val scrollToEndMarginPx = (16 * density).roundToInt()
  private val releaseDragPx = 16 * density
  private val scrollToEndButton = makeScrollToEndButton(context)
  private var scrollToEndShown = false

  private var imeWindowPx = 0
  private var navWindowPx = 0
  // How far the riding children currently lift for the keyboard.
  private var imeBottomPx = 0
  private var boundList: EndAnchoredList? = null
  private var boundShell: HybridListView.ListViewShell? = null
  private var imeAnimations = 0
  // While the keyboard moves, the list keeps this padding and rides by translation instead of
  // laying out again each frame; -1 when it is not held.
  private var heldListBottomPx = -1
  private var appliedListBottomPx = 0
  private var listOverflowPx = 0
  private var ridingList: RecyclerView? = null

  var anchorsToEnd: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      boundList?.anchorsToEnd = value
      if (!value) setScrollToEndVisible(false)
      applyInsetsToChildren()
    }

  var contentRise: Float = 0f
    set(value) {
      if (field == value) return
      field = value
      applyInsetsToChildren()
    }

  init {
    addView(scrollToEndButton)
    scrollToEndButton.setOnClickListener {
      boundList?.scrollToEnd(animated = true)
    }

    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      updateIme(insets)
      insets
    }

    ViewCompat.setWindowInsetsAnimationCallback(
      this,
      object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onPrepare(animation: WindowInsetsAnimationCompat) {
          if ((animation.typeMask and WindowInsetsCompat.Type.ime()) != 0) imeAnimations++
        }

        override fun onEnd(animation: WindowInsetsAnimationCompat) {
          if ((animation.typeMask and WindowInsetsCompat.Type.ime()) == 0 || imeAnimations == 0) return
          imeAnimations--
          if (imeAnimations == 0) releaseHeldList()
        }

        override fun onProgress(
          insets: WindowInsetsCompat,
          runningAnimations: MutableList<WindowInsetsAnimationCompat>,
        ): WindowInsetsCompat {
          updateIme(insets)
          return insets
        }
      },
    )
  }

  private fun makeScrollToEndButton(context: Context): ImageButton {
    val isDark =
      (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    val bg = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(if (isDark) 0xFF1F1F23.toInt() else 0xFFFFFFFF.toInt())
      setStroke((1 * density).roundToInt().coerceAtLeast(1), if (isDark) 0xFF3F3F46.toInt() else 0xFFE4E4E7.toInt())
    }
    return ImageButton(context).apply {
      background = bg
      scaleType = ImageView.ScaleType.CENTER_INSIDE
      elevation = 6f * density
      alpha = 0f
      visibility = View.GONE
      contentDescription = "Scroll to bottom"
      val iconRes = context.resources.getIdentifier("ic_t3_arrow_down", "drawable", context.packageName)
      if (iconRes != 0) {
        val drawable = context.resources.getDrawable(iconRes, context.theme)?.mutate()
        drawable?.setTint(if (isDark) 0xFFFAFAFA.toInt() else 0xFF18181B.toInt())
        setImageDrawable(drawable)
      }
    }
  }

  private fun setScrollToEndVisible(show: Boolean) {
    if (scrollToEndShown == show) return
    scrollToEndShown = show
    scrollToEndButton.animate().cancel()
    if (show) {
      scrollToEndButton.visibility = View.VISIBLE
      scrollToEndButton.animate().alpha(1f).setDuration(150).start()
    } else {
      scrollToEndButton.animate().alpha(0f).setDuration(120).withEndAction {
        if (!scrollToEndShown) scrollToEndButton.visibility = View.GONE
      }.start()
    }
  }

  private fun updateIme(insets: WindowInsetsCompat) {
    val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
    if (imeWindowPx == ime && navWindowPx == nav) return
    imeWindowPx = ime
    navWindowPx = nav
    applyInsetsToChildren()
  }

  private fun isRiding(child: View): Boolean {
    if (child === scrollToEndButton || child is HybridListView.ListViewShell) return false
    val childHeight = child.height.takeIf { it > 0 } ?: child.measuredHeight
    return height > 0 && childHeight > 0 && childHeight < height - (48 * density).roundToInt()
  }

  // The riding children lift together just far enough to keep the lowest 8 dp above the keyboard.
  // Resting at the navigation inset plus 8 dp that is the keyboard's overlap past the navigation
  // bar; a composer resting lower, beside an expanded split's sidebar tab bar, travels further.
  private fun keyboardLiftPx(): Int {
    if (imeWindowPx <= navWindowPx) return 0
    var lowestGap = -1
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (!isRiding(child)) continue
      val gap = height - child.bottom
      if (lowestGap < 0 || gap < lowestGap) lowestGap = gap
    }
    if (lowestGap < 0) return imeWindowPx - navWindowPx
    val location = IntArray(2)
    getLocationInWindow(location)
    val belowView = (rootView.height - location[1] - height).coerceAtLeast(0)
    return (imeWindowPx - belowView - lowestGap + (8 * density).roundToInt()).coerceAtLeast(0)
  }

  private fun findListShell(root: ViewGroup): HybridListView.ListViewShell? {
    for (i in 0 until root.childCount) {
      val child = root.getChildAt(i)
      if (child === scrollToEndButton) continue
      if (child is HybridListView.ListViewShell) return child
      if (child is ViewGroup) {
        val found = findListShell(child)
        if (found != null) return found
      }
    }
    return null
  }

  private fun findRecyclerView(view: View): RecyclerView? {
    if (view is RecyclerView) return view
    if (view !is ViewGroup) return null
    for (i in 0 until view.childCount) {
      val found = findRecyclerView(view.getChildAt(i))
      if (found != null) return found
    }
    return null
  }

  private fun syncBoundList() {
    val shell = findListShell(this)
    val found = shell?.endAnchoredList
    if (found !== boundList) {
      boundList?.setOnScrollDistanceFromEndChanged(null)
      dropHeldList()
      boundList = found
      boundShell = shell
      appliedListBottomPx = -1
      if (found != null) {
        found.anchorsToEnd = anchorsToEnd
        found.setOnScrollDistanceFromEndChanged { distPx ->
          setScrollToEndVisible(anchorsToEnd && distPx > scrollToEndThresholdPx)
        }
      }
    }
  }

  /** A page that only scrolls, unlike a chat or a screen whose composer rides on the keyboard. */
  private val isPage: Boolean
    get() = !anchorsToEnd && (0 until childCount).none { isRiding(getChildAt(it)) }

  fun releaseKeyboard() {
    val focus = rootView.findFocus()?.takeIf { it.onCheckIsTextEditor() } ?: return
    focus.clearFocus()
    ContextCompat.getSystemService(context, InputMethodManager::class.java)
      ?.hideSoftInputFromWindow(windowToken, 0)
  }

  private var touchX = 0f
  private var touchY = 0f
  private var mayRelease = false

  // Watched here rather than intercepted, so rows, the list and a sheet still get every touch.
  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        touchX = event.x
        touchY = event.y
        mayRelease = imeWindowPx > navWindowPx && isPage && !scrollsText(touchX, touchY)
      }
      MotionEvent.ACTION_MOVE -> {
        val dragged = abs(event.y - touchY)
        if (mayRelease && dragged > releaseDragPx && dragged > abs(event.x - touchX)) {
          mayRelease = false
          releaseKeyboard()
        }
      }
      MotionEvent.ACTION_UP -> {
        val slop = ViewConfiguration.get(context).scaledTouchSlop
        if (mayRelease && hypot(event.x - touchX, event.y - touchY) <= slop && isEmptyAt(touchX, touchY)) {
          releaseKeyboard()
        }
        mayRelease = false
      }
      MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> mayRelease = false
    }
    return super.dispatchTouchEvent(event)
  }

  private fun scrollsText(x: Float, y: Float): Boolean =
    viewsAt(x, y).any { it is EditText && (it.canScrollVertically(1) || it.canScrollVertically(-1)) }

  private fun isEmptyAt(x: Float, y: Float): Boolean =
    viewsAt(x, y).none { it.isClickable || it is EditText }

  /** The views under a point, outermost first. */
  private fun viewsAt(x: Float, y: Float): List<View> {
    val found = ArrayList<View>()
    var group: ViewGroup? = this
    var localX = x
    var localY = y
    while (group != null) {
      val parent = group
      group = null
      for (index in parent.childCount - 1 downTo 0) {
        val child = parent.getChildAt(index)
        val childX = localX + parent.scrollX - child.x
        val childY = localY + parent.scrollY - child.y
        if (child.visibility != View.VISIBLE || childX < 0 || childY < 0 || childX >= child.width || childY >= child.height) {
          continue
        }
        found += child
        localX = childX
        localY = childY
        group = child as? ViewGroup
        break
      }
    }
    return found
  }

  private fun applyInsetsToChildren() {
    syncBoundList()
    imeBottomPx = keyboardLiftPx()
    val translation = -imeBottomPx.toFloat()

    var coveredPx = 0
    var bottomChromePx = 0
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (isRiding(child)) {
        child.translationY = translation
        // A child floating nearer the top rides the keyboard too, but covers none of the list's end.
        if (height - child.bottom < child.top) {
          coveredPx = max(coveredPx, height - child.top + imeBottomPx)
        }
        if (child.bottom >= height / 2) bottomChromePx = max(bottomChromePx, height - child.top + imeBottomPx)
      }
    }
    // Content placed part-way down keeps that place in the space the composer and keyboard leave.
    val rise = -coveredPx * contentRise
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (child === scrollToEndButton || child is HybridListView.ListViewShell) continue
      val childHeight = child.height.takeIf { it > 0 } ?: child.measuredHeight
      if (height > 0 && childHeight >= height - (48 * density).roundToInt()) {
        child.translationY = rise
      }
    }

    // From the composer's top to the bottom edge, so the gap below it is covered too. Chrome
    // floating near the top, like the browser preview, is not in the list's way at its end.
    val listBottom = max(bottomChromePx, imeBottomPx)
    applyListBottom(listBottom)

    positionScrollToEndButton(max(coveredPx, imeBottomPx))
  }

  private fun setListBottom(pixels: Int) {
    appliedListBottomPx = pixels
    boundList?.setExtraBottomPaddingPx(pixels)
  }

  private fun applyListBottom(listBottom: Int) {
    val list = boundList ?: return
    val recycler = boundShell?.let(::findRecyclerView)
    if (imeAnimations == 0 || recycler == null || appliedListBottomPx < 0) {
      setListBottom(listBottom)
      return
    }
    if (heldListBottomPx < 0) {
      heldListBottomPx = appliedListBottomPx
      listOverflowPx = measureListOverflowPx(list, recycler)
      ridingList = recycler
    }
    // Padding only shrinks while held, so the list never rides down and opens a gap at its top.
    if (listBottom < heldListBottomPx) {
      heldListBottomPx = listBottom
      setListBottom(listBottom)
    }
    val rise = max(0, listOverflowPx + listBottom) - max(0, listOverflowPx + heldListBottomPx)
    recycler.translationY = -rise.toFloat()
  }

  // Where a pinned list's content ends past its padded end without the extra padding: once the
  // padding outgrows it, each pixel more scrolls the content one pixel further.
  private fun measureListOverflowPx(list: EndAnchoredList, recycler: RecyclerView): Int {
    if (!list.isPinnedToEnd || recycler.childCount == 0) return Int.MIN_VALUE / 2
    var contentEnd = 0
    for (i in 0 until recycler.childCount) contentEnd = max(contentEnd, recycler.getChildAt(i).bottom)
    return recycler.computeVerticalScrollOffset() + contentEnd - recycler.height +
      recycler.paddingBottom - appliedListBottomPx
  }

  private fun releaseHeldList() {
    if (heldListBottomPx < 0) return
    heldListBottomPx = -1
    applyInsetsToChildren()
    // The list scrolls to its new end in a message after this layout; ride until it has.
    val recycler = ridingList ?: return
    recycler.post { if (heldListBottomPx < 0) recycler.translationY = 0f }
  }

  private fun dropHeldList() {
    heldListBottomPx = -1
    ridingList?.translationY = 0f
    ridingList = null
  }

  private fun positionScrollToEndButton(listBottom: Int) {
    if (width <= 0 || height <= 0) return
    val left = width - scrollToEndSizePx - scrollToEndMarginPx
    val bottomClearance = listBottom + (12 * density).roundToInt()
    val top = (height - bottomClearance - scrollToEndSizePx).coerceAtLeast(0)
    scrollToEndButton.measure(
      MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
    )
    scrollToEndButton.layout(left, top, left + scrollToEndSizePx, top + scrollToEndSizePx)
    if (indexOfChild(scrollToEndButton) != childCount - 1) {
      scrollToEndButton.bringToFront()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    ViewCompat.requestApplyInsets(this)
    post { applyInsetsToChildren() }
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    imeAnimations = 0
    dropHeldList()
  }

  override fun onViewAdded(child: View?) {
    super.onViewAdded(child)
    if (child !== scrollToEndButton) {
      post { applyInsetsToChildren() }
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val state = tag as? ViewState
    val desiredWidth = state?.layoutFrame?.width ?: 0.0
    val desiredHeight = state?.layoutFrame?.height ?: 0.0
    val w =
      if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED)
        (desiredWidth * density).roundToInt()
      else MeasureSpec.getSize(widthMeasureSpec)
    val h =
      if (MeasureSpec.getMode(heightMeasureSpec) == MeasureSpec.UNSPECIFIED)
        (desiredHeight * density).roundToInt()
      else MeasureSpec.getSize(heightMeasureSpec)
    setMeasuredDimension(w, h)
    for (index in 0 until childCount) {
      val child = getChildAt(index)
      if (child === scrollToEndButton) {
        child.measure(
          MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
          MeasureSpec.makeMeasureSpec(scrollToEndSizePx, MeasureSpec.EXACTLY),
        )
        continue
      }
      val childState = child.tag as? ViewState ?: continue
      val pixelWidth = (childState.layoutFrame.width * childState.density).roundToInt().coerceAtLeast(0)
      val pixelHeight = (childState.layoutFrame.height * childState.density).roundToInt().coerceAtLeast(0)
      child.measure(
        MeasureSpec.makeMeasureSpec(pixelWidth, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(pixelHeight, MeasureSpec.EXACTLY),
      )
    }
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    for (index in 0 until childCount) {
      val child = getChildAt(index)
      if (child === scrollToEndButton) continue
      val childState = child.tag as? ViewState ?: continue
      val x = (childState.layoutFrame.x * childState.density).roundToInt()
      val y = (childState.layoutFrame.y * childState.density).roundToInt()
      child.layout(x, y, x + child.measuredWidth, y + child.measuredHeight)
    }
    applyInsetsToChildren()
  }

  companion object {
    /** The page a view is on, or null on a screen with a composer. */
    fun pageAround(view: View): KeyboardInsetHostView? =
      generateSequence(view.parent) { it.parent }
        .filterIsInstance<KeyboardInsetHostView>()
        .firstOrNull()
        ?.takeIf { it.isPage }
  }
}
