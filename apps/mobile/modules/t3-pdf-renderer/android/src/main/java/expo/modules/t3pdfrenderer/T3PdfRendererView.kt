package expo.modules.t3pdfrenderer

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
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
import java.net.URI
import java.util.concurrent.Executors

private const val CACHE_BYTES = 24 * 1024 * 1024

class T3PdfRendererView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onLoad by EventDispatcher()
  private val onError by EventDispatcher()
  private val onUnsupported by EventDispatcher()

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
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
  private var renderer: PdfRenderer? = null
  private var descriptor: ParcelFileDescriptor? = null
  private var generation = 0
  private var renderedWidth = 0
  private var pageCount = 0

  init {
    addView(list)
  }

  fun setUri(value: String?) {
    if (value == uri) return
    uri = value
    open()
  }

  fun setInitialPage(value: Int) {
    initialPage = value
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (w != renderedWidth && renderer != null) {
      renderedWidth = w
      cache.evictAll()
      pageAdapter.notifyDataSetChanged()
    }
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
        val file = File(URI(target))
        val pfd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val opened = try {
          PdfRenderer(pfd)
        } catch (error: Throwable) {
          pfd.close()
          throw error
        }
        main.post {
          if (token != generation) {
            worker.execute { opened.close(); pfd.close() }
            return@post
          }
          descriptor = pfd
          renderer = opened
          pageCount = opened.pageCount
          renderedWidth = width
          pageAdapter.notifyDataSetChanged()
          val start = initialPage.coerceIn(0, (pageCount - 1).coerceAtLeast(0))
          if (start > 0) list.scrollToPosition(start)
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
    var position = -1
  }

  private inner class PageAdapter : RecyclerView.Adapter<PageHolder>() {
    override fun getItemCount() = pageCount

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PageHolder {
      val image = ImageView(parent.context).apply {
        adjustViewBounds = true
        scaleType = ImageView.ScaleType.FIT_XY
        setBackgroundColor(Color.WHITE)
        layoutParams = RecyclerView.LayoutParams(
          RecyclerView.LayoutParams.MATCH_PARENT,
          RecyclerView.LayoutParams.WRAP_CONTENT
        )
      }
      return PageHolder(image)
    }

    override fun onBindViewHolder(holder: PageHolder, position: Int) {
      holder.position = position
      val cached = cache.get(position)
      if (cached != null) {
        holder.image.setImageBitmap(cached)
        return
      }
      holder.image.setImageBitmap(null)
      val token = generation
      val targetWidth = (renderedWidth.takeIf { it > 0 } ?: width).coerceAtLeast(1)
      worker.execute {
        val bitmap = renderPage(position, targetWidth) ?: return@execute
        main.post {
          if (token != generation) return@post
          cache.put(position, bitmap)
          if (holder.position == position) holder.image.setImageBitmap(bitmap)
        }
      }
    }

    override fun onViewRecycled(holder: PageHolder) {
      holder.position = -1
      holder.image.setImageBitmap(null)
    }
  }

  private fun renderPage(index: Int, targetWidth: Int): Bitmap? {
    val active = renderer ?: return null
    return try {
      active.openPage(index).use { page ->
        val scale = targetWidth.toFloat() / page.width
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
