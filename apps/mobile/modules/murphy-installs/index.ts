import { requireOptionalNativeModule } from 'expo';

/**
 * The local native module of Murphy (#509): whether Android lets the app install the APKs it
 * downloads. Absent from the tests and from a build without it: `null`, the app cannot tell.
 */
interface MurphyInstallsModule {
  canRequestPackageInstalls(): boolean;
}

const native = requireOptionalNativeModule<MurphyInstallsModule>('MurphyInstalls');

/** Whether the permission « Installer des applis inconnues » is given; `null` when unknown. */
export function canRequestPackageInstalls(): boolean | null {
  if (native === null) return null;
  try {
    return native.canRequestPackageInstalls();
  } catch {
    return null;
  }
}
