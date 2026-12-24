package dev.murphy.installs

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Whether Android lets Murphy install the APKs it downloads (#509): the permission « Installer
 * des applis inconnues », given once in the settings of the phone. Before Android 8, the
 * permission did not exist per app: always true.
 */
class MurphyInstallsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MurphyInstalls")

    Function("canRequestPackageInstalls") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        true
      } else {
        val context = appContext.reactContext ?: return@Function false
        context.packageManager.canRequestPackageInstalls()
      }
    }
  }
}
