import { requireOptionalNativeModule } from "expo";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";

interface QrScannerModule {
  isAvailable(): boolean;
  scan(): Promise<string | null>;
}

export function usePairingScanner(onScan: (data: string) => void) {
  const gt = useGT();

  const start = async () => {
    const scanner = requireOptionalNativeModule<QrScannerModule>("T3QrScanner");
    if (scanner?.isAvailable() !== true) {
      Dialog.alert(
        gt`Scanner unavailable`,
        gt`This device can't scan QR codes. Enter the address and pairing code below instead.`,
      );
      return;
    }
    try {
      const data = await scanner.scan();
      if (data !== null) onScan(data);
    } catch {
      Dialog.alert(
        gt`Scanner unavailable`,
        gt`The QR scanner could not start. Enter the address and pairing code below instead.`,
      );
    }
  };

  return { cameraReady: false, start };
}

export function PairingCameraView(_props: { readonly onScan: (data: string) => void }) {
  return null;
}
