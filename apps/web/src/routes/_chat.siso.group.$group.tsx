// siso: a group's page (apps/web/src/siso/GroupPage.tsx); this file only mounts it.
import { createFileRoute } from "@tanstack/react-router";

import { SisoGroupPage } from "../siso/GroupPage";

export const Route = createFileRoute("/_chat/siso/group/$group")({ component: GroupRoute });

function GroupRoute() {
  const { group } = Route.useParams();
  return <SisoGroupPage id={group} />;
}
