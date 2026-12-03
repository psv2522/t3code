package expo.modules.t3qrscanner

import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3QrScannerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3QrScanner")

    Function("isAvailable") {
      val context = appContext.reactContext ?: return@Function false
      GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) ==
        ConnectionResult.SUCCESS
    }

    AsyncFunction("scan") { promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject(
        "ERR_NO_ACTIVITY",
        "The app is not active.",
        null
      )
      val options = GmsBarcodeScannerOptions.Builder()
        .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
        .build()
      activity.runOnUiThread {
        try {
          GmsBarcodeScanning.getClient(activity, options).startScan()
            .addOnSuccessListener { promise.resolve(it.rawValue) }
            .addOnCanceledListener { promise.resolve(null) }
            .addOnFailureListener {
              promise.reject("ERR_SCAN_FAILED", it.message ?: "Scan failed.", it)
            }
        } catch (error: Throwable) {
          promise.reject("ERR_SCAN_FAILED", error.message ?: "Scan failed.", error)
        }
      }
    }
  }
}
