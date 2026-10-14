// siso: a seat's page (apps/web/src/siso/SeatPage.tsx); this file only mounts it.
import { createFileRoute } from "@tanstack/react-router";

import { SisoSeatPage } from "../siso/SeatPage";

export const Route = createFileRoute("/_chat/siso/seat/$seat")({ component: SeatRoute });

function SeatRoute() {
  const { seat } = Route.useParams();
  return <SisoSeatPage name={seat} />;
}
