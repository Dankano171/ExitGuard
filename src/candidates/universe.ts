import { z } from "zod";
import { validateSolanaAddress } from "../store/snapshot-store.js";

export const MAX_ADDITIONAL_MINTS = 16;
export const MIN_TRACKING_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const CANDIDATE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const trackedMintSchema = z.object({
  mintAddress: z.string().min(1),
  source: z.enum(["watchlist", "megafilter"]),
  trackingSince: z.string().datetime({ offset: true }),
});

const trackedUniverseSchema = z.object({
  updatedAt: z.string().datetime({ offset: true }),
  trackedMints: z.array(trackedMintSchema),
});

const candidateScreenCacheSchema = z.object({
  generatedAt: z.string().datetime({ offset: true }),
  candidates: z.array(z.object({
    mintAddress: z.string().min(1),
  }).passthrough()).max(MAX_ADDITIONAL_MINTS),
}).passthrough();

export type TrackedMint = z.infer<typeof trackedMintSchema>;
export type TrackedUniverse = z.infer<typeof trackedUniverseSchema>;
export type CandidateScreenCache = z.infer<typeof candidateScreenCacheSchema>;

export function parseTrackedUniverse(value: unknown): TrackedUniverse {
  const parsed = trackedUniverseSchema.parse(value);
  const seen = new Set<string>();
  let additionalCount = 0;
  for (const mint of parsed.trackedMints) {
    validateSolanaAddress(mint.mintAddress);
    if (mint.source === "megafilter") additionalCount += 1;
    if (seen.has(mint.mintAddress)) {
      throw new Error("Tracked universe contains a duplicate mint");
    }
    seen.add(mint.mintAddress);
  }
  if (additionalCount > MAX_ADDITIONAL_MINTS) {
    throw new Error(`Tracked universe exceeds ${MAX_ADDITIONAL_MINTS} additional mints`);
  }
  return parsed;
}

export function parseCandidateScreenCache(value: unknown): CandidateScreenCache {
  const parsed = candidateScreenCacheSchema.parse(value);
  const seen = new Set<string>();
  for (const candidate of parsed.candidates) {
    validateSolanaAddress(candidate.mintAddress);
    if (seen.has(candidate.mintAddress)) {
      throw new Error("Candidate screen cache contains a duplicate mint");
    }
    seen.add(candidate.mintAddress);
  }
  return parsed;
}

export function candidateCacheIsFresh(
  cache: CandidateScreenCache,
  now: number,
): boolean {
  const age = now - Date.parse(cache.generatedAt);
  return Number.isFinite(age) && age >= 0 && age < CANDIDATE_CACHE_MAX_AGE_MS;
}

export function buildTrackedUniverse(options: {
  watchlist: string[];
  candidates: string[];
  previous: TrackedUniverse | null;
  now: number;
  pinnedTrackingSince?: Record<string, string>;
}): TrackedUniverse {
  const { watchlist, candidates, previous, now } = options;
  if (!Number.isFinite(now)) throw new Error("Tracked universe timestamp is invalid");
  const nowIso = new Date(now).toISOString();
  const previousByMint = new Map(
    (previous?.trackedMints ?? []).map((entry) => [entry.mintAddress, entry]),
  );
  const pinnedAddresses = [...new Set(watchlist)];
  pinnedAddresses.forEach(validateSolanaAddress);
  const pinnedSet = new Set(pinnedAddresses);
  const pinnedTrackingSince = options.pinnedTrackingSince ?? {};
  const pinned = pinnedAddresses.map((mintAddress): TrackedMint => {
    const old = previousByMint.get(mintAddress);
    const inferred = pinnedTrackingSince[mintAddress];
    const trackingSince = old?.trackingSince ?? inferred ?? nowIso;
    if (!Number.isFinite(Date.parse(trackingSince))) {
      throw new Error(`Tracking start time is invalid for ${mintAddress}`);
    }
    return { mintAddress, source: "watchlist", trackingSince };
  });

  const candidateAddresses = [...new Set(candidates)];
  candidateAddresses.forEach(validateSolanaAddress);
  const qualified = new Set(candidateAddresses.filter((mint) => !pinnedSet.has(mint)));
  const priorCandidates = (previous?.trackedMints ?? []).filter((entry) =>
    entry.source === "megafilter" && !pinnedSet.has(entry.mintAddress)
  );
  const retained = priorCandidates.filter((entry) => {
    if (qualified.has(entry.mintAddress)) return false;
    const age = now - Date.parse(entry.trackingSince);
    return age >= 0 && age <= MIN_TRACKING_RETENTION_MS;
  });
  const additional: TrackedMint[] = retained.slice(0, MAX_ADDITIONAL_MINTS);
  const selected = new Set(additional.map((entry) => entry.mintAddress));
  for (const mintAddress of candidateAddresses) {
    if (pinnedSet.has(mintAddress) || selected.has(mintAddress)) continue;
    if (additional.length >= MAX_ADDITIONAL_MINTS) break;
    const old = previousByMint.get(mintAddress);
    additional.push({
      mintAddress,
      source: "megafilter",
      trackingSince: old?.trackingSince ?? nowIso,
    });
    selected.add(mintAddress);
  }

  return parseTrackedUniverse({
    updatedAt: nowIso,
    trackedMints: [...pinned, ...additional],
  });
}
