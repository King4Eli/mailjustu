import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi, type Setting } from "../api";
import { ErrorText, Panel } from "../components";
import { PageHeading } from "./Overview";

// Server-wide settings stored in the database (they used to be .env
// variables). Changes apply within a few seconds, no restart.
export function SettingsPage() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["settings"], queryFn: adminApi.settings });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (query.data) setDraft(Object.fromEntries(query.data.settings.map((s) => [s.name, s.value])));
  }, [query.data]);

  const changed = useMemo(
    () => Object.fromEntries((query.data?.settings ?? []).filter((s) => draft[s.name] !== s.value).map((s) => [s.name, draft[s.name]])),
    [draft, query.data],
  );
  const dirty = Object.keys(changed).length > 0;

  const save = useMutation({
    mutationFn: () => adminApi.saveSettings(changed),
    onSuccess: (data) => {
      qc.setQueryData(["settings"], data);
      void qc.invalidateQueries({ queryKey: ["domains"] });
      void qc.invalidateQueries({ queryKey: ["mailboxes"] });
      setSaved(true);
    },
  });

  const groups = useMemo(() => {
    const map = new Map<string, Setting[]>();
    for (const s of query.data?.settings ?? []) map.set(s.group, [...(map.get(s.group) ?? []), s]);
    return [...map.entries()];
  }, [query.data]);

  return (
    <>
      <PageHeading title="Settings" subtitle="Server-wide defaults and limits. Changes apply within seconds; per-domain limits override them." />
      <ErrorText error={query.error} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(false);
          save.mutate();
        }}
      >
        {groups.map(([group, settings]) => (
          <Panel key={group} title={group}>
            <div className="settings-grid">
              {settings.map((s) => (
                <label key={s.name} className="setting-row">
                  <div>
                    <strong>{s.label}</strong>
                    <span>
                      {s.description}
                      {s.zeroIsUnlimited && " 0 = unlimited."}
                    </span>
                  </div>
                  <div className="setting-input">
                    <input
                      type={s.type === "int" ? "number" : "text"}
                      inputMode={s.type === "int" ? "numeric" : "decimal"}
                      min={s.min}
                      max={s.max}
                      step={1}
                      placeholder={s.type === "ip" ? "e.g. 203.0.113.10" : s.default}
                      value={draft[s.name] ?? ""}
                      onChange={(e) => {
                        setSaved(false);
                        setDraft((d) => ({ ...d, [s.name]: e.target.value }));
                      }}
                    />
                    <small>{s.unit ?? ""}</small>
                  </div>
                </label>
              ))}
            </div>
          </Panel>
        ))}
        {query.data && (
          <div className="settings-actions">
            <ErrorText error={save.error} />
            {saved && !dirty && <span className="token-hint">Saved.</span>}
            <button type="button" className="modal-cancel" disabled={!dirty || save.isPending}
              onClick={() => setDraft(Object.fromEntries(query.data.settings.map((s) => [s.name, s.value])))}>
              Discard
            </button>
            <button type="submit" className="refresh" disabled={!dirty || save.isPending}>
              {save.isPending ? "Saving…" : "Save changes"}
            </button>
          </div>
        )}
      </form>
    </>
  );
}
