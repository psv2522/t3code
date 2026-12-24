const MAX_FORMATTED_LENGTH = 50_000;
const MAX_CACHED_SCRIPTS = 64;

const cache = new Map<string, Promise<string>>();

async function format(code: string): Promise<string> {
  try {
    const [prettier, acorn, estree] = await Promise.all([
      import("prettier/standalone"),
      import("prettier/plugins/acorn"),
      import("prettier/plugins/estree"),
    ]);
    const formatted = await prettier.format(code, {
      parser: "acorn",
      plugins: [acorn, estree],
      embeddedLanguageFormatting: "off",
    });
    return formatted.trimEnd();
  } catch {
    return code;
  }
}

/** Lays out an agent's JavaScript for reading; code that does not parse comes back unchanged.
 * Repeat calls return the same promise, so a component can `use` it. */
export function formatScript(code: string): Promise<string> {
  const cached = cache.get(code);
  if (cached) return cached;
  const result = code.length > MAX_FORMATTED_LENGTH ? Promise.resolve(code) : format(code);
  cache.set(code, result);
  if (cache.size > MAX_CACHED_SCRIPTS) cache.delete(cache.keys().next().value!);
  return result;
}
