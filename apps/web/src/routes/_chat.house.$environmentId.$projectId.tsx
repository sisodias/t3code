import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { createFileRoute, notFound } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { HouseBoard } from "../components/house/HouseBoard";

const isEnvironmentId = Schema.is(EnvironmentId);
const isProjectId = Schema.is(ProjectId);

export const Route = createFileRoute("/_chat/house/$environmentId/$projectId")({
  beforeLoad: ({ params }) => {
    if (!isEnvironmentId(params.environmentId) || !isProjectId(params.projectId)) {
      throw notFound();
    }
  },
  component: function HouseRoute() {
    const params = Route.useParams();
    return (
      <HouseBoard
        environmentId={EnvironmentId.make(params.environmentId)}
        projectId={ProjectId.make(params.projectId)}
      />
    );
  },
});
