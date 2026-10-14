// siso: the Servers page (apps/web/src/siso/ServersPage.tsx); this file only mounts it.
import { createFileRoute } from "@tanstack/react-router";

import { SisoServersPage } from "../siso/ServersPage";

export const Route = createFileRoute("/_chat/siso/servers")({ component: SisoServersPage });
