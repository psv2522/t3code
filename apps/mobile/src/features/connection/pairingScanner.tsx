import { CameraView, useCameraPermissions } from "expo-camera";
import { useGT } from "gt-react-native";
import { Linking, StyleSheet } from "react-native";

import * as Dialog from "../../components/ui/Dialog";

export function usePairingScanner(_onScan: (data: string) => void) {
  const gt = useGT();
  const [permission, requestPermission] = useCameraPermissions();

  const start = async () => {
    const result = await requestPermission();
    if (result.granted || result.canAskAgain) return;
    Dialog.alert(
      gt`Camera access needed`,
      gt`Camera access was denied for this app. Open Settings to enable it.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  return { cameraReady: permission?.granted === true, start };
}

export function PairingCameraView(props: { readonly onScan: (data: string) => void }) {
  return (
    <CameraView
      active
      barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
      onBarcodeScanned={({ data }) => props.onScan(data)}
      style={StyleSheet.absoluteFill}
    />
  );
}
