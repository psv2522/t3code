package expo.modules.t3nativecontrols

import android.content.Context
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.LineHeightSpan
import android.util.TypedValue
import android.widget.TextView
import com.facebook.react.common.assets.ReactFontManager
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import kotlin.math.ceil
import kotlin.math.floor

class T3CodeTextModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3CodeText")

    View(T3CodeTextView::class) {
      Prop("text") { view: T3CodeTextView, value: String -> view.text = value }
      Prop("runs") { view: T3CodeTextView, value: IntArray -> view.runs = value }
      Prop("textColor") { view: T3CodeTextView, value: Int -> view.textColor = value }
      Prop("selectionColor") { view: T3CodeTextView, value: Int -> view.selectionColor = value }
      Prop("fontFamily") { view: T3CodeTextView, value: String -> view.fontFamily = value }
      Prop("fontSize") { view: T3CodeTextView, value: Float -> view.fontSize = value }
      Prop("lineHeight") { view: T3CodeTextView, value: Float -> view.lineHeight = value }
      Prop("wrap") { view: T3CodeTextView, value: Boolean -> view.wrap = value }
      Prop("selectable") { view: T3CodeTextView, value: Boolean -> view.selectable = value }
      OnViewDidUpdateProps { view: T3CodeTextView -> view.applyProps() }
    }
  }
}

/**
 * Highlighted code as one Spannable. Runs are flat (start, end, color) triples. Yoga cannot
 * measure this view, so it sizes itself through its shadow node after each text or width change.
 */
class T3CodeTextView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var text = ""
    set(value) {
      if (field != value) textChanged = true
      field = value
    }
  var runs = IntArray(0)
    set(value) {
      if (!field.contentEquals(value)) textChanged = true
      field = value
    }
  var textColor = Color.BLACK
    set(value) {
      if (field != value) styleChanged = true
      field = value
    }
  var selectionColor = Color.TRANSPARENT
    set(value) {
      if (field != value) styleChanged = true
      field = value
    }
  var fontFamily = "monospace"
    set(value) {
      if (field != value) styleChanged = true
      field = value
    }
  var fontSize = 12f
    set(value) {
      if (field != value) styleChanged = true
      field = value
    }
  var lineHeight = 16f
    set(value) {
      if (field != value) styleChanged = true
      field = value
    }
  var wrap = false
    set(value) {
      if (field != value) styleChanged = true
      field = value
    }
  var selectable = false
    set(value) {
      if (field != value) styleChanged = true
      field = value
    }

  private val textView = TextView(context).apply {
    includeFontPadding = false
    setPadding(0, 0, 0, 0)
    breakStrategy = Layout.BREAK_STRATEGY_SIMPLE
    hyphenationFrequency = Layout.HYPHENATION_FREQUENCY_NONE
  }
  private var textChanged = true
  private var styleChanged = true
  private var reportedWidth = -1
  private var reportedHeight = -1

  init {
    addView(textView, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
  }

  fun applyProps() {
    if (styleChanged) {
      styleChanged = false
      textChanged = true
      textView.typeface =
        ReactFontManager.getInstance().getTypeface(fontFamily, Typeface.NORMAL, context.assets)
      textView.setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSize)
      textView.setTextColor(textColor)
      textView.highlightColor = selectionColor
      if (textView.isTextSelectable != selectable) textView.setTextIsSelectable(selectable)
      reportedWidth = -1
      reportedHeight = -1
    }
    if (textChanged) {
      textChanged = false
      textView.setText(
        spannedText(),
        if (selectable) TextView.BufferType.SPANNABLE else TextView.BufferType.NORMAL
      )
    }
    measureText()
  }

  private fun spannedText(): Spanned {
    val spanned = SpannableString(text)
    val length = text.length
    var index = 0
    while (index + 2 < runs.size) {
      val start = runs[index].coerceIn(0, length)
      val end = runs[index + 1].coerceIn(start, length)
      if (end > start) {
        spanned.setSpan(ForegroundColorSpan(runs[index + 2]), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      index += 3
    }
    val height = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, lineHeight, resources.displayMetrics)
    spanned.setSpan(ExactLineHeightSpan(height.toInt()), 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
    return spanned
  }

  private fun measureText() {
    val widthSpec = if (wrap) {
      if (width <= 0) return
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY)
    } else {
      MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
    }
    textView.measure(widthSpec, MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
    val measuredWidth = textView.measuredWidth
    val measuredHeight = textView.measuredHeight
    textView.layout(0, 0, measuredWidth, measuredHeight)
    val widthChanged = !wrap && measuredWidth != reportedWidth
    if (!widthChanged && measuredHeight == reportedHeight) return
    reportedWidth = if (wrap) -1 else measuredWidth
    reportedHeight = measuredHeight
    val density = resources.displayMetrics.density.toDouble()
    shadowNodeProxy.setStyleSize(
      if (wrap) null else measuredWidth / density,
      measuredHeight / density
    )
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(
      MeasureSpec.getSize(widthMeasureSpec),
      MeasureSpec.getSize(heightMeasureSpec)
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    if (changed && wrap) measureText()
  }
}

/** Every line exactly [height] px with the glyphs centered, as React Native's line height does. */
private class ExactLineHeightSpan(private val height: Int) : LineHeightSpan {
  override fun chooseHeight(
    text: CharSequence,
    start: Int,
    end: Int,
    spanstartv: Int,
    lineHeight: Int,
    fm: Paint.FontMetricsInt
  ) {
    val leading = height - (fm.descent - fm.ascent)
    fm.ascent -= ceil(leading / 2f).toInt()
    fm.descent += floor(leading / 2f).toInt()
    fm.top = fm.ascent
    fm.bottom = fm.descent
  }
}
