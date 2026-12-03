package expo.modules.t3pdfrenderer

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.LruCache
import android.view.ViewGroup
import android.widget.ImageView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.File
import java.util.concurrent.Executors

private const val CACHE_BYTES = 24 * 1024 * 1024
private const val DEFAULT_PAGE_ASPECT_RATIO = 1.414f

class T3PdfRendererView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  companion object {
    private val worker = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "t3-pdf-renderer").apply { isDaemon = true }
    }
  }

  override val shouldUseAndroidLayout = true

  private val onLoad by EventDispatcher()
  private val onError by EventDispatcher()
  private val onUnsupported by EventDispatcher()

  private val main = Handler(Looper.getMainLooper())
  private val pageAdapter = PageAdapter()
  private val list = RecyclerView(context).apply {
    layoutManager = LinearLayoutManager(context)
    adapter = pageAdapter
    setBackgroundColor(Color.TRANSPARENT)
    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
  }
  private val cache = object : LruCache<Int, Bitmap>(CACHE_BYTES) {
    override fun sizeOf(key: Int, value: Bitmap) = value.byteCount
  }

  private var uri: String? = null
  private var initialPage = 0
  private var appliedInitialPage = false
  @Volatile
  private var renderer: PdfRenderer? = null
  private var descriptor: ParcelFileDescriptor? = null
  @Volatile
  private var generation = 0
  private var renderedWidth = 0
  private var pageCount = 0
  private var pageAspectRatio = DEFAULT_PAGE_ASPECT_RATIO

  init {
    addView(list)
  }

  fun setUri(value: String?) {
    if (value == uri) return
    uri = value
    appliedInitialPage = false
    open()
  }

  fun setInitialPage(value: Int) {
    if (value == initialPage) return
    initialPage = value
    val activeCount = pageCount
    if (renderer != null && activeCount > 0 && !appliedInitialPage) {
      val start = initialPage.coerceIn(0, activeCount - 1)
      if (start > 0) {
        appliedInitialPage = true
        list.scrollToPosition(start)
      }
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    val childWidthSpec = MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY)
    val childHeightSpec = MeasureSpec.makeMeasureSpec(measuredHeight, MeasureSpec.EXACTLY)
    list.measure(childWidthSpec, childHeightSpec)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    list.layout(0, 0, right - left, bottom - top)
  }

  private fun relayoutList() {
    if (width <= 0 || height <= 0) return
    list.measure(
      MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
    )
    list.layout(0, 0, width, height)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w != renderedWidth && renderer != null) {
      renderedWidth = w
      cache.evictAll()
      pageAdapter.notifyDataSetChanged()
      relayoutList()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (uri != null && renderer == null) open()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    close()
  }

  private fun open() {
    close()
    val target = uri ?: return
    val token = ++generation
    worker.execute {
      try {
        val resolvedPath = Uri.parse(target).path?.takeIf { it.isNotEmpty() } ?: target
        val file = File(resolvedPath)
        val pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val opened = try {
          PdfRenderer(pfd)
        } catch (error: Throwable) {
          pfd.close()
          throw error
        }
        val aspectRatio = if (opened.pageCount > 0) {
          opened.openPage(0).use { page ->
            page.height.toFloat() / page.width.coerceAtLeast(1)
          }
        } else {
          DEFAULT_PAGE_ASPECT_RATIO
        }
        main.post {
          if (token != generation) {
            worker.execute { opened.close(); pfd.close() }
            return@post
          }
          descriptor = pfd
          renderer = opened
          pageCount = opened.pageCount
          pageAspectRatio = aspectRatio
          renderedWidth = width
          appliedInitialPage = false
          pageAdapter.notifyDataSetChanged()
          relayoutList()
          val start = initialPage.coerceIn(0, (pageCount - 1).coerceAtLeast(0))
          if (start > 0) {
            appliedInitialPage = true
            list.scrollToPosition(start)
          }
          onLoad(mapOf("pageCount" to pageCount))
        }
      } catch (error: SecurityException) {
        main.post { if (token == generation) onUnsupported(mapOf("reason" to "password")) }
      } catch (error: Throwable) {
        main.post { if (token == generation) onError(mapOf("message" to (error.message ?: ""))) }
      }
    }
  }

  private fun close() {
    generation += 1
    val closing = renderer
    val closingDescriptor = descriptor
    renderer = null
    descriptor = null
    pageCount = 0
    appliedInitialPage = false
    cache.evictAll()
    pageAdapter.notifyDataSetChanged()
    if (closing != null) {
      worker.execute {
        closing.close()
        closingDescriptor?.close()
      }
    }
  }

  private inner class PageHolder(val image: ImageView) : RecyclerView.ViewHolder(image) {
    var boundPage = -1
  }

  private inner class PageAdapter : RecyclerView.Adapter<PageHolder>() {
    override fun getItemCount() = pageCount

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PageHolder {
      val image = ImageView(parent.context).apply {
        adjustViewBounds = false
        scaleType = ImageView.ScaleType.FIT_XY
        setBackgroundColor(Color.WHITE)
        layoutParams = RecyclerView.LayoutParams(
          RecyclerView.LayoutParams.MATCH_PARENT,
          1
        )
      }
      return PageHolder(image)
    }

    private fun setHolderHeight(holder: PageHolder, nextHeight: Int) {
      val params = holder.image.layoutParams
      if (params.height != nextHeight) {
        params.height = nextHeight
        holder.image.layoutParams = params
      }
    }

    override fun onBindViewHolder(holder: PageHolder, position: Int) {
      holder.boundPage = position
      val targetWidth = renderedWidth.takeIf { it > 0 } ?: width
      if (targetWidth <= 0) {
        setHolderHeight(holder, 1)
        holder.image.setImageBitmap(null)
        return
      }
      val cached = cache.get(position)
      if (cached != null) {
        setHolderHeight(holder, cached.height)
        holder.image.setImageBitmap(cached)
        return
      }
      setHolderHeight(holder, (targetWidth * pageAspectRatio).toInt().coerceAtLeast(1))
      holder.image.setImageBitmap(null)
      val token = generation
      val active = renderer ?: return
      worker.execute {
        if (token != generation || active !== renderer) return@execute
        val bitmap = renderPage(active, position, targetWidth) ?: return@execute
        main.post {
          if (token != generation) return@post
          cache.put(position, bitmap)
          if (holder.boundPage == position) {
            setHolderHeight(holder, bitmap.height)
            holder.image.setImageBitmap(bitmap)
            relayoutList()
          }
        }
      }
    }

    override fun onViewRecycled(holder: PageHolder) {
      holder.boundPage = -1
      holder.image.setImageBitmap(null)
    }
  }

  private fun renderPage(active: PdfRenderer, index: Int, targetWidth: Int): Bitmap? {
    return try {
      active.openPage(index).use { page ->
        val scale = targetWidth.toFloat() / page.width.coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(
          targetWidth,
          (page.height * scale).toInt().coerceAtLeast(1),
          Bitmap.Config.ARGB_8888
        )
        bitmap.eraseColor(Color.WHITE)
        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        bitmap
      }
    } catch (error: Throwable) {
      null
    }
  }
}
