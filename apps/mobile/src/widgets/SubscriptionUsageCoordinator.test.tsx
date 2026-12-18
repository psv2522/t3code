import { RegistryContext } from "@effect/atom-react";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  installed: false,
  published: [] as unknown[],
  republishedActivity: 0,
  presenceListeners: new Set<() => void>(),
  foreground: true,
  foregroundListeners: new Set<() => void>(),
  setForeground(next: boolean) {
    this.foreground = next;
    for (const listener of this.foregroundListeners) listener();
  },
  setInstalled(next: boolean) {
    if (next === this.installed) return;
    this.installed = next;
    for (const listener of this.presenceListeners) listener();
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ isFocused: () => true }),
}));

vi.mock("../lib/appState", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useAppForeground: () =>
      useSyncExternalStore(
        (listener) => {
          harness.foregroundListeners.add(listener);
          return () => harness.foregroundListeners.delete(listener);
        },
        () => harness.foreground,
      ),
  };
});

vi.mock("expo-linking", () => ({
  createURL: (path: string) => `t3://${path}`,
}));

const appearance = vi.hoisted(() => ({
  themeMode: "dark",
  themeAppearance: "dark",
  themeVariablesByAppearance: {
    light: {
      "--color-background": "#ffffff",
      "--color-card": "#f8f8f8",
      "--color-foreground": "#111111",
      "--color-muted-foreground": "#666666",
      "--color-border": "#dddddd",
    },
    dark: {
      "--color-background": "#111111",
      "--color-card": "#1a1a1a",
      "--color-foreground": "#f8f8f8",
      "--color-muted-foreground": "#999999",
      "--color-border": "#333333",
    },
  },
  isReady: true,
}));

vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => appearance,
}));

vi.mock("../connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentCatalog: {
      catalogValueAtom: Atom.make({ isReady: true }),
    },
  };
});

vi.mock("../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentPresentations: {
      presentationsWithProvidersAtom: Atom.make(new Map<string, string>()).pipe(Atom.keepAlive),
    },
  };
});

vi.mock("./subscriptionUsageSnapshot", () => ({
  buildSubscriptionUsageSnapshot: (presentations: ReadonlyMap<string, string>) => ({
    providers: [...presentations.values()],
  }),
}));

vi.mock("./publishAgentActivityWidget", () => ({
  republishAgentActivityWidget: async () => {
    harness.republishedActivity += 1;
  },
}));

vi.mock("./publishSubscriptionUsage", () => ({
  publishSubscriptionUsage: async (snapshot: unknown) => {
    harness.published.push(snapshot);
  },
}));

vi.mock("./subscriptionUsageWidgetPresence", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSubscriptionUsageWidgetInstalled: () =>
      useSyncExternalStore(
        (listener) => {
          harness.presenceListeners.add(listener);
          return () => harness.presenceListeners.delete(listener);
        },
        () => harness.installed,
      ),
  };
});

import { environmentPresentations } from "../state/presentation";
import { SubscriptionUsageCoordinator } from "./SubscriptionUsageCoordinator";

describe("SubscriptionUsageCoordinator", () => {
  it("skips publishing while no widget is installed and publishes immediately when presence transitions false -> true", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    harness.installed = false;
    harness.published = [];
    harness.republishedActivity = 0;

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(<SubscriptionUsageCoordinator />);
      });
      await Promise.resolve();
      expect(harness.published).toEqual([]);

      // Newly adding the widget mounts the publisher and immediately publishes a snapshot.
      await act(async () => {
        harness.setInstalled(true);
      });
      await Promise.resolve();
      expect(harness.published).toHaveLength(1);

      // Removing and re-adding the widget publishes immediately again on false -> true.
      await act(async () => {
        harness.setInstalled(false);
      });
      await Promise.resolve();
      expect(harness.published).toHaveLength(1);

      await act(async () => {
        harness.setInstalled(true);
      });
      await Promise.resolve();
      expect(harness.published).toHaveLength(2);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("holds the widget while backgrounded and publishes the latest snapshot on return", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    harness.installed = true;
    harness.foreground = true;
    harness.published = [];
    const registry = AtomRegistry.make();
    const presentations =
      environmentPresentations.presentationsWithProvidersAtom as unknown as Atom.Writable<
        Map<string, string>
      >;
    const root = createRoot(document.createElement("div"));
    const providers = () =>
      harness.published.map((snapshot) => (snapshot as { providers: string[] }).providers);
    try {
      await act(async () => {
        root.render(
          <RegistryContext.Provider value={registry}>
            <SubscriptionUsageCoordinator />
          </RegistryContext.Provider>,
        );
      });
      expect(providers()).toEqual([[]]);

      await act(async () => harness.setForeground(false));
      await act(async () => registry.set(presentations, new Map([["codex", "Codex"]])));
      await act(async () => registry.set(presentations, new Map([["claude", "Claude"]])));
      expect(providers(), "no widget IPC while backgrounded").toEqual([[]]);

      await act(async () => harness.setForeground(true));
      expect(providers()).toEqual([[], ["Claude"]]);
    } finally {
      await act(async () => root.unmount());
      registry.dispose();
    }
  });
});
