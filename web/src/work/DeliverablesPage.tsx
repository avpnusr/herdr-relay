// The page of #/s/<s>/deliverables[/<id>]: the library [lc98-f3], or one deliverable in the viewer [lc98-f1w].
import { DeliverableRoute } from "./DeliverableRoute.tsx";
import { LibraryPage } from "./LibraryPage.tsx";

export function DeliverablesPage({ session, id, query }: { session: string; id?: string | undefined; query?: string | undefined }) {
  return id !== undefined ? <DeliverableRoute key={`${session}/${id}`} session={session} id={id} query={query} /> : <LibraryPage key={session} session={session} query={query} />;
}
