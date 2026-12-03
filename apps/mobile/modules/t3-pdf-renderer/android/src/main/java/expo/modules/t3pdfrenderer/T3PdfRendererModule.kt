package expo.modules.t3pdfrenderer

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3PdfRendererModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3PdfRenderer")

    View(T3PdfRendererView::class) {
      Events("onLoad", "onError", "onUnsupported")

      Prop("uri") { view: T3PdfRendererView, uri: String? -> view.setUri(uri) }
      Prop("initialPage") { view: T3PdfRendererView, page: Int? -> view.setInitialPage(page ?: 0) }
    }
  }
}
