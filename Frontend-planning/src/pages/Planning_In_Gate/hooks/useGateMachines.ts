import { useEffect, useState } from "react";
import { fetchCapacityMachines } from "../../Capacity_Leveling/hooks/api";
import type { CapacityMachine } from "../../Capacity_Leveling/utils/mcNos";

/**
 * Every machine of the leveled gates (planning.machines_classify), read once while the line board is
 * shown. A failure only leaves the closed machines out; the open lines still come from capacity.
 */
export function useGateMachines(enabled: boolean) {
  const [machines, setMachines] = useState<CapacityMachine[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!enabled || loaded) return;
    const controller = new AbortController();
    fetchCapacityMachines(controller.signal)
      .then((list) => { setMachines(list); setLoaded(true); })
      .catch(() => { if (!controller.signal.aborted) setLoaded(true); });
    return () => controller.abort();
  }, [enabled, loaded]);
  return machines;
}
