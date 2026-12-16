import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { changePassword, type Me } from "../../shared/http";
import { ErrorText, Panel, PasswordInput } from "../components";
import { PageHeading } from "./Overview";

export function AccountPage({ me }: { me: Me }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [done, setDone] = useState(false);
  const save = useMutation({
    mutationFn: () => changePassword(current, next),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      setDone(true);
    },
  });
  return (
    <>
      <PageHeading title="My account" subtitle={me.email} />
      <Panel title="Change password" subtitle="Also used by mail apps (IMAP/SMTP). Other sessions are signed out.">
        <form
          className="mailbox-form"
          onSubmit={(e) => {
            e.preventDefault();
            setDone(false);
            save.mutate();
          }}
        >
          <PasswordInput value={current} onChange={setCurrent} placeholder="Current password" />
          <PasswordInput value={next} onChange={setNext} placeholder="New password (10+ characters)" generator />
          <button type="submit" className="refresh" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Change password"}
          </button>
        </form>
        <ErrorText error={save.error} />
        {done && <p className="token-hint">Password changed.</p>}
      </Panel>
    </>
  );
}
