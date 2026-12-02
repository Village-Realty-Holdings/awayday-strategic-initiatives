import { Button } from "@/components/ui/button";
import { NEW_SI, matchArea, type DeckCharter, type DeckMapping, type StoredArea } from "@/lib/deck-charters";
import { setMappingAction } from "../actions";

/** Which initiative each charter slide updates, with a picker while the review is open. */
export function MappingSection({
  id,
  charters,
  mapping,
  areas,
  sis,
  editable,
}: {
  id: string;
  charters: DeckCharter[];
  mapping: DeckMapping;
  areas: StoredArea[];
  sis: { code: string; name: string; retired: boolean; areaCode: string | null }[];
  editable: boolean;
}) {
  return (
    <section id="mapping" className="scroll-mt-24 rounded-xl border border-border bg-surface p-5" aria-labelledby="mapping-title">
      <h2 id="mapping-title" className="text-sm font-semibold text-ink">
        Which initiative each charter updates
      </h2>
      <p className="mt-1 mb-3 text-note text-ink-muted">Suggested by name within each pillar. Change any of them; the values are compared again.</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[40rem] text-left text-xs">
          <thead className="text-ink-faint">
            <tr>
              <th className="py-1 pr-2 font-medium">Slide</th>
              <th className="py-1 pr-2 font-medium">Charter in the deck</th>
              <th className="py-1 pr-2 font-medium">Pillar</th>
              <th className="py-1 font-medium">Updates</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {charters.map((c) => {
              const area = matchArea(c.section, areas);
              const choice = mapping[c.slide] ?? NEW_SI;
              const options = [...sis].sort((a, b) => Number(b.areaCode === area?.code) - Number(a.areaCode === area?.code));
              return (
                <tr key={c.slide}>
                  <td className="py-1.5 pr-2 text-ink-muted">{c.slide}</td>
                  <td className="py-1.5 pr-2 text-ink">{c.name}</td>
                  <td className="py-1.5 pr-2 text-ink-muted">{area?.name ?? `? (${c.section})`}</td>
                  <td className="py-1.5">
                    {editable ? (
                      <form action={setMappingAction} className="flex items-center gap-2">
                        <input type="hidden" name="id" value={id} />
                        <input type="hidden" name="slide" value={`${c.slide}|${choice}`} />
                        <select name="code" defaultValue={choice} aria-label={`Initiative for slide ${c.slide}`} className="max-w-72 rounded-md border border-border bg-surface px-2 py-1 text-xs text-ink">
                          <option value={NEW_SI}>New initiative</option>
                          {options.map((si) => (
                            <option key={si.code} value={si.code}>
                              {si.code} {si.name}
                              {si.retired ? " (retired)" : ""}
                            </option>
                          ))}
                        </select>
                        <Button type="submit" size="xs" variant="outline">
                          Save
                        </Button>
                      </form>
                    ) : (
                      <span className="text-ink">{choice === NEW_SI ? "New initiative" : choice}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
