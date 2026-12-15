import { RepoRow, TemplateRow } from "@talktalk/protocol";

import type { projection as transportProjection } from "../transport/snapshot.ts";
import { REPO, TEMPLATE } from "./records.ts";

export const projection: Parameters<typeof transportProjection>[0] = {
  row({ kind, id, version, asOf, fields }) {
    if (kind !== REPO && kind !== TEMPLATE) return [];
    const confirmed = fields["confirmed"];
    const changes = fields["changes"];
    const decoded =
      kind === REPO
        ? RepoRow.decode({
            entity: "repo",
            id,
            version,
            asOf,
            path: fields["path"],
            label: fields["label"],
            defaultChecks: confirmed === null ? fields["detected"] : confirmed,
            checksConfirmed: confirmed !== null,
            ...(changes === null ? {} : { changes }),
          })
        : TemplateRow.decode({ ...fields, entity: "template", id, asOf, version: fields["templateVersion"] });
    if (decoded.ok) return [decoded.value];
    console.warn("Invalid onboarding record", kind, id);
    return [];
  },
  deleted(kind, id, version) {
    if (kind !== REPO && kind !== TEMPLATE) return [];
    return [{ entity: kind === REPO ? "repo" : "template", id, row: null, rowVersion: version, op: "delete" }];
  },
};
