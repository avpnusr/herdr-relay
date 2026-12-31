// The dialogs that live inside `.shell` and open themselves from their own signals: each renders nothing until then. (Its own file keeps Shell.tsx small.)
import { LogoutAll } from "./agents/LogoutAll.tsx";
import { RemoveDialog } from "./RemoveDialog.tsx";
import { SessionIconDialog } from "./SessionIconDialog.tsx";
import { TeamHistory } from "./TeamHistory.tsx";
import { AssignHost } from "./work/AssignHost.tsx";

export function ShellDialogs() {
  return (
    <>
      <RemoveDialog />
      <TeamHistory />
      <AssignHost />
      <SessionIconDialog />
      <LogoutAll />
    </>
  );
}
