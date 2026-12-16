import type { WorkspaceRegistry } from "../../workspace/registry.ts";
import { pageWorkIds } from "../../workspace/page-identity.ts";
import type { SourceScope } from "../../workspace/source-protocol.ts";

/** Only negative pruning. A positive hint is never a verified directory.
 * Keep page-name aliases: a reindex can change the current native page UUID. */
export function catalogDirectoryCandidate(registry: Pick<WorkspaceRegistry, "hint" | "directories">) {
  return (scope: SourceScope, materialGraph: string): boolean => {
    for (const key of pageWorkIds(scope, localStorage)) {
      const candidate = key === scope.rootUuid ? scope : { ...scope, rootUuid: key };
      if (registry.hint(candidate) || registry.directories.binding(materialGraph, key)?.directory) return true;
    }
    return false;
  };
}
