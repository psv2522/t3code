import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  module: vi.fn<() => unknown>(),
  alert: vi.fn(),
}));

vi.mock("expo", () => ({ requireOptionalNativeModule: mocks.module }));
vi.mock("gt-react-native", () => ({
  useGT: () => (strings: TemplateStringsArray) => strings.join(""),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));

import { usePairingScanner } from "./pairingScanner.android";

describe("usePairingScanner on Android", () => {
  beforeEach(() => {
    mocks.module.mockReset();
    mocks.alert.mockReset();
  });

  it("reports scanned data", async () => {
    mocks.module.mockReturnValue({ isAvailable: () => true, scan: async () => "t3://pair" });
    const onScan = vi.fn();
    await usePairingScanner(onScan).start();
    expect(onScan).toHaveBeenCalledWith("t3://pair");
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it("ignores a cancelled scan", async () => {
    mocks.module.mockReturnValue({ isAvailable: () => true, scan: async () => null });
    const onScan = vi.fn();
    await usePairingScanner(onScan).start();
    expect(onScan).not.toHaveBeenCalled();
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it("points at manual entry without Play Services", async () => {
    mocks.module.mockReturnValue({ isAvailable: () => false, scan: vi.fn() });
    const onScan = vi.fn();
    await usePairingScanner(onScan).start();
    expect(onScan).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledOnce();
  });

  it("points at manual entry when the scanner fails", async () => {
    mocks.module.mockReturnValue({
      isAvailable: () => true,
      scan: async () => {
        throw new Error("boom");
      },
    });
    await usePairingScanner(vi.fn()).start();
    expect(mocks.alert).toHaveBeenCalledOnce();
  });
});
