import { Suspense, use, type ComponentType } from "react";

export interface LazyScreen<Props> {
  (props: Props): React.JSX.Element;
  readonly preload: () => Promise<unknown>;
}

const preloads: Array<() => Promise<unknown>> = [];

/**
 * A screen whose module evaluates on first use, keeping it out of the launch path. Once loaded
 * it renders synchronously, so only a cold navigation before `preloadLazyScreens` waits a tick.
 */
export function lazyScreen<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): LazyScreen<Props> {
  let component: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;
  const preload = () =>
    (pending ??= load().then((loaded) => {
      component = loaded;
      return loaded;
    }));
  function Loaded(props: Props) {
    const Screen = component ?? use(preload());
    return <Screen {...props} />;
  }
  function Lazy(props: Props) {
    return (
      <Suspense fallback={null}>
        <Loaded {...props} />
      </Suspense>
    );
  }
  preloads.push(preload);
  return Object.assign(Lazy, { preload });
}

let preloading = false;

/** Loads every lazy screen one per task after launch, so each evaluation is a short main-thread slice. */
export function preloadLazyScreens(delayMs = 1500): void {
  if (preloading) return;
  preloading = true;
  let index = 0;
  const next = () => {
    const preload = preloads[index++];
    if (preload === undefined) return;
    void preload().finally(() => setTimeout(next, 0));
  };
  setTimeout(next, delayMs);
}
