import { useEffect, useState } from "react";
import { native } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";

export function useQualityContracts(root: string) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<
    | { root: string; revision: number; status: "ready"; paths: string[] }
    | { root: string; revision: number; status: "error"; message: string }
  >({ root: "", revision: 0, status: "ready", paths: [] });
  useEffect(() => {
    if (!root) return;
    let active = true;
    void native.discoverQualityContracts(root).then(
      (paths) => {
        if (active) setState({ root, revision, status: "ready", paths });
      },
      (error: unknown) => {
        if (active)
          setState({
            root,
            revision,
            status: "error",
            message: errorMessage(error),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [root, revision]);
  const current = state.root === root && state.revision === revision;
  return {
    paths: current && state.status === "ready" ? state.paths : [],
    loading: !!root && !current,
    error: current && state.status === "error" ? state.message : null,
    refresh: () => setRevision((value) => value + 1),
  };
}
