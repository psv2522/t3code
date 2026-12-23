/* oxlint-disable t3code/no-untranslated-copy -- p2code is the owner's English-only build */
import type { P2codeChangelogSection } from "@t3tools/client-runtime/p2codeUpdate";

import { keyReleaseNoteItems } from "./SidebarUpdateReleaseNotes";

export function SidebarP2codeChangelog({
  sections,
}: {
  readonly sections: ReadonlyArray<P2codeChangelogSection>;
}) {
  return (
    <div className="flex max-h-[calc(var(--available-height)-0.5rem)] min-h-0 w-fit max-w-[min(24rem,calc(100vw-2rem))] flex-col text-left text-pretty">
      <div className="shrink-0 px-1">
        <div className="text-sm leading-5 font-medium">Update available</div>
        <div className="mt-0.5 text-xs leading-4 text-muted-foreground">
          Click to sync, build and install
        </div>
      </div>
      <div className="min-h-0 max-h-[min(28rem,calc(100vh-6rem))] overflow-y-auto px-1 pt-3 pb-1">
        {sections.map((section, index) => (
          <section className={index > 0 ? "mt-4" : undefined} key={section.title}>
            <h3 className="mb-1 text-xs leading-4 font-medium text-muted-foreground">
              {section.title}
            </h3>
            {section.items.length > 0 ? (
              <ul className="space-y-1.5 pl-4 text-xs leading-5 text-popover-foreground/90">
                {keyReleaseNoteItems(section.items).map(({ item, key }) => (
                  <li className="list-disc break-words" key={key}>
                    {item}
                  </li>
                ))}
              </ul>
            ) : null}
            {section.omitted > 0 ? (
              <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                and {section.omitted} more
              </p>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  );
}
