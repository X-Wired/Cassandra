import { useCallback, useEffect, useRef, useState } from "react";
import { native } from "../native/commands";
import { isProfile, isWorkflowResponse } from "../native/decode";
import type { JobUpdate } from "../native/types";

export const terminal = (job: JobUpdate) =>
  job.status !== "queued" && job.status !== "running";
export function mergeJob(current: JobUpdate[], next: JobUpdate): JobUpdate[] {
  const previous = current.find((job) => job.jobId === next.jobId);
  if (
    previous &&
    (terminal(previous) ||
      (previous.status === "running" && next.status === "queued"))
  )
    return current;
  const updated = [next, ...current.filter((job) => job.jobId !== next.jobId)];
  return [
    ...updated.filter((job) => !terminal(job)),
    ...updated.filter(terminal).slice(0, 100),
  ];
}
export function resultSession(job: JobUpdate): string | null {
  if (job.kind === "selection_dataset" && isProfile(job.result))
    return job.result.dataset_id;
  if (!isWorkflowResponse(job.result)) return null;
  const payload = job.result.result;
  if (payload?.kind === "profile" || payload?.kind === "pipeline")
    return payload.profile.dataset_id;
  return payload?.kind === "query" ? payload.preview.dataset_id : null;
}
type Owner = { generation: number; accept: (job: JobUpdate) => void };
export function useJobs(onError: (error: unknown) => void) {
  const [jobs, setJobs] = useState<JobUpdate[]>([]);
  const owners = useRef(new Map<string, Owner>()),
    generations = useRef(new Map<string, number>()),
    jobOwners = useRef(new Map<string, string>());
  const completed = useRef(new Set<string>()),
    latest = useRef(new Map<string, JobUpdate>()),
    mounted = useRef(false),
    errors = useRef(onError);
  errors.current = onError;
  const release = useCallback((job: JobUpdate) => {
    const id = resultSession(job);
    return id ? native.close(id) : Promise.resolve();
  }, []);
  const starts = useRef(0);
  const startingByOwner = useRef(new Map<string, number>());
  const prune = useCallback(() => {
    if (starts.current) return;
    const finished = [...latest.current.values()].filter(terminal);
    for (const job of finished.slice(0, Math.max(0, finished.length - 100))) {
      if (!owners.current.has(job.jobId)) {
        latest.current.delete(job.jobId);
        completed.current.delete(job.jobId);
      }
    }
  }, []);
  const consume = useCallback(
    (job: JobUpdate) => {
      if (
        !starts.current &&
        !jobOwners.current.has(job.jobId) &&
        !latest.current.has(job.jobId)
      )
        return;
      const previous = latest.current.get(job.jobId);
      if (
        previous &&
        (terminal(previous) ||
          (previous.status === "running" && job.status === "queued"))
      )
        return;
      latest.current.set(job.jobId, job);
      if (mounted.current) setJobs((current) => mergeJob(current, job));
      prune();
      if (!terminal(job) || completed.current.has(job.jobId)) return;
      const owner = jobOwners.current.get(job.jobId),
        handler = owners.current.get(job.jobId);
      if (!handler) return; // A fast event is reconciled after the start promise.
      completed.current.add(job.jobId);
      owners.current.delete(job.jobId);
      jobOwners.current.delete(job.jobId);
      if (
        mounted.current &&
        owner &&
        generations.current.get(owner) === handler.generation
      )
        handler.accept(job);
      else void release(job).catch((error) => errors.current(error));
    },
    [release, prune],
  );
  const retire = useCallback(
    async (jobId: string) => {
      let job = await native.getJob(jobId);
      if (job && !terminal(job)) {
        try {
          await native.cancel(jobId);
        } catch (error) {
          job = await native.getJob(jobId);
          if (job && !terminal(job)) throw error;
        }
      }
      while (job && !terminal(job)) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        job = await native.getJob(jobId);
      }
      if (job && !completed.current.has(jobId)) {
        completed.current.add(jobId);
        try {
          await release(job);
        } catch (error) {
          completed.current.delete(jobId);
          throw error;
        }
      }
      owners.current.delete(jobId);
      jobOwners.current.delete(jobId);
    },
    [release],
  );
  useEffect(() => {
    mounted.current = true;
    const pending = owners.current;
    let disposed = false;
    let stop: (() => void) | undefined;
    void native
      .subscribe(consume, (error) => errors.current(error))
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch((error) => errors.current(error));
    return () => {
      disposed = true;
      mounted.current = false;
      stop?.();
      for (const id of pending.keys())
        void retire(id).catch((error) => errors.current(error));
    };
  }, [consume, retire]);
  const supersede = useCallback((owner: string) => {
    generations.current.set(owner, (generations.current.get(owner) ?? 0) + 1);
  }, []);
  const run = useCallback(
    async (
      owner: string,
      start: () => Promise<string>,
      accept: (job: JobUpdate) => void,
    ) => {
      const generation = (generations.current.get(owner) ?? 0) + 1;
      generations.current.set(owner, generation);
      starts.current++;
      startingByOwner.current.set(
        owner,
        (startingByOwner.current.get(owner) ?? 0) + 1,
      );
      let id: string;
      try {
        id = await start();
      } finally {
        starts.current--;
        const remaining = (startingByOwner.current.get(owner) ?? 1) - 1;
        if (remaining) startingByOwner.current.set(owner, remaining);
        else startingByOwner.current.delete(owner);
      }
      owners.current.set(id, { generation, accept });
      jobOwners.current.set(id, owner);
      if (!mounted.current) {
        void retire(id).catch((error) => errors.current(error));
        return id;
      }
      const queued: JobUpdate = {
        jobId: id,
        kind: owner,
        title: "Preparing job",
        status: "queued",
        stage: "queued",
      };
      setJobs((current) => mergeJob(current, queued));
      const cached = latest.current.get(id);
      const snapshot = await native.getJob(id);
      // consume must deliver cached terminal events even though latest already holds them.
      if (cached && terminal(cached)) {
        latest.current.delete(id);
        consume(cached);
      } else if (snapshot) consume(snapshot);
      prune();
      return id;
    },
    [consume, retire, prune],
  );
  const cancel = useCallback(async (id: string) => {
    await native.cancel(id);
  }, []);
  const settleAll = useCallback(async () => {
    for (const [owner, generation] of generations.current) {
      generations.current.set(owner, generation + 1);
    }
    while (starts.current) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await Promise.all([...owners.current.keys()].map(retire));
  }, [retire]);
  const settleOwner = useCallback(
    async (owner: string) => {
      supersede(owner);
      while (startingByOwner.current.has(owner)) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await Promise.all(
        [...jobOwners.current]
          .filter(([, jobOwner]) => jobOwner === owner)
          .map(([id]) => retire(id)),
      );
    },
    [retire, supersede],
  );
  return {
    jobs,
    run,
    cancel,
    supersede,
    settleAll,
    settleOwner,
    isActive: (owner: string) =>
      jobs.some(
        (job) => !terminal(job) && jobOwners.current.get(job.jobId) === owner,
      ),
  };
}
