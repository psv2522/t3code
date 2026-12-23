const droppers = new Set<() => void>();

/** Runs `drop` each time the system asks the app to free memory. Caches rebuild on demand. */
export function onMemoryPressure(drop: () => void): void {
  droppers.add(drop);
}

export function releaseMemory(): void {
  for (const drop of droppers) drop();
}
