/**
 * Vážené sférické k-means nad normalizovanými embeddingy (kosinová podobnost).
 * Deterministické: inicializace k-means++ se seedovaným generátorem.
 */
export interface ClusterResult {
  centroids: number[][];
  assignment: number[];
}

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

export function normalizeVector(v: number[]): number[] {
  const n = Math.sqrt(dot(v, v));
  return n > 0 ? v.map((x) => x / n) : v;
}

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export function sphericalKMeans(vectors: number[][], weights: number[], k: number, iterations = 25, seed = 42): ClusterResult {
  const n = vectors.length;
  if (n === 0) return { centroids: [], assignment: [] };
  k = Math.max(1, Math.min(k, n));
  const random = rng(seed);
  const dims = vectors[0]!.length;

  // k-means++: další střed s pravděpodobností úměrnou váze × vzdálenosti od nejbližšího středu.
  const centroids: number[][] = [];
  let first = 0;
  let total = weights.reduce((a, b) => a + b, 0);
  let r = random() * total;
  for (let i = 0; i < n; i++) {
    r -= weights[i]!;
    if (r <= 0) {
      first = i;
      break;
    }
  }
  centroids.push(vectors[first]!);
  const best = vectors.map((v) => 1 - dot(v, centroids[0]!));
  while (centroids.length < k) {
    total = best.reduce((acc, d, i) => acc + Math.max(0, d) * weights[i]!, 0);
    if (total <= 0) break;
    r = random() * total;
    let pick = n - 1;
    for (let i = 0; i < n; i++) {
      r -= Math.max(0, best[i]!) * weights[i]!;
      if (r <= 0) {
        pick = i;
        break;
      }
    }
    centroids.push(vectors[pick]!);
    for (let i = 0; i < n; i++) best[i] = Math.min(best[i]!, 1 - dot(vectors[i]!, vectors[pick]!));
  }

  const assignment = new Array<number>(n).fill(0);
  for (let iter = 0; iter < iterations; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let bestC = 0;
      let bestSim = -Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const sim = dot(vectors[i]!, centroids[c]!);
        if (sim > bestSim) {
          bestSim = sim;
          bestC = c;
        }
      }
      if (assignment[i] !== bestC || iter === 0) {
        changed ||= assignment[i] !== bestC;
        assignment[i] = bestC;
      }
    }
    const sums = centroids.map(() => new Array<number>(dims).fill(0));
    for (let i = 0; i < n; i++) {
      const sum = sums[assignment[i]!]!;
      const v = vectors[i]!;
      const w = weights[i]!;
      for (let d = 0; d < dims; d++) sum[d]! += v[d]! * w;
    }
    for (let c = 0; c < centroids.length; c++) {
      if (sums[c]!.some((x) => x !== 0)) centroids[c] = normalizeVector(sums[c]!);
    }
    if (!changed && iter > 0) break;
  }
  return { centroids, assignment };
}
